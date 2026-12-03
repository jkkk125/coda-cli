import { useCallback, useEffect, useState } from 'react'
import { Box, Text, useInput, type TextProps } from 'ink'
import { removeMcpServer, setMcpServerDisabled } from '../../mcp/config.ts'
import type { McpManager } from '../../mcp/manager.ts'
import type { McpServerSnapshot } from '../../mcp/types.ts'

export type McpPanelProps = {
  mcpManager: McpManager
  onRuntimeChanged: () => Promise<void>
  onClose: () => void
}

function getStatusBadge(status: McpServerSnapshot['status']): {
  icon: string
  label: string
  color: TextProps['color']
} {
  switch (status) {
    case 'connected':
      return { icon: '●', label: '已连接', color: 'greenBright' }
    case 'connecting':
      return { icon: '◌', label: '连接中', color: 'yellowBright' }
    case 'error':
      return { icon: '✗', label: '失败', color: 'redBright' }
    case 'disabled':
      return { icon: '○', label: '已禁用', color: 'gray' }
    case 'disconnected':
      return { icon: '○', label: '未连接', color: 'gray' }
  }
}

function formatTarget(server: McpServerSnapshot): string {
  return server.config.type === 'stdio'
    ? [server.config.command, ...(server.config.args ?? [])].join(' ')
    : server.config.url
}

/**
 * `/mcp` 交互管理面板（两层视图：Server 列表 + 单 Server 详情/工具/日志）。
 * 新增配置直接编辑 `.agents/mcp.json` 或 `~/.coda/mcp.json` 后按 `R` 重载生效。
 */
export function McpPanel({ mcpManager, onRuntimeChanged, onClose }: McpPanelProps) {
  const [snapshots, setSnapshots] = useState(() => mcpManager.getSnapshots())
  const [issues, setIssues] = useState(() => [...mcpManager.getConfigIssues()])
  const [summary, setSummary] = useState(() => mcpManager.getSummary())
  const paths = mcpManager.getConfigPaths()

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [detailName, setDetailName] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<'tools' | 'logs'>('tools')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busyText, setBusyText] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const sync = useCallback(() => {
    setSnapshots(mcpManager.getSnapshots())
    setIssues([...mcpManager.getConfigIssues()])
    setSummary(mcpManager.getSummary())
  }, [mcpManager])

  useEffect(() => {
    sync()
    return mcpManager.subscribe(sync)
  }, [mcpManager, sync])

  const safeIndex = snapshots.length === 0 ? 0 : Math.min(selectedIndex, snapshots.length - 1)
  const current = detailName
    ? snapshots.find((s) => s.name === detailName)
    : snapshots[safeIndex]

  const runAction = useCallback(
    async (label: string, fn: () => Promise<string>) => {
      if (busyText) return
      setBusyText(label)
      setConfirmDelete(false)
      try {
        setNotice(await fn())
      } catch (err) {
        setNotice(`操作失败：${(err as Error).message}`)
      } finally {
        setBusyText(null)
      }
    },
    [busyText],
  )

  const toggleEnabled = useCallback(
    (server: McpServerSnapshot) => {
      const nextDisabled = !server.config.disabled
      void runAction(nextDisabled ? `正在禁用 ${server.name}...` : `正在连接 ${server.name}...`, async () => {
        setMcpServerDisabled(server.scope, server.name, nextDisabled)
        await mcpManager.reloadConfig()
        await onRuntimeChanged()
        const updated = mcpManager.getSnapshot(server.name)
        if (nextDisabled) return `已禁用 ${server.name}`
        return updated?.status === 'connected'
          ? `已启用并连接 ${server.name}（${updated.tools.length} tools）`
          : `已启用 ${server.name}，但连接失败：${updated?.error ?? '未知错误'}`
      })
    },
    [mcpManager, onRuntimeChanged, runAction],
  )

  const reconnect = useCallback(
    (server: McpServerSnapshot) => {
      if (server.config.disabled) {
        setNotice(`${server.name} 已禁用，请先按 Space 启用`)
        return
      }
      void runAction(`正在重连 ${server.name}...`, async () => {
        const snap = await mcpManager.connectServer(server.name)
        await onRuntimeChanged()
        return snap.status === 'connected'
          ? `重连成功：${snap.name}（${snap.tools.length} tools）`
          : `重连失败：${snap.error ?? '未知错误'}`
      })
    },
    [mcpManager, onRuntimeChanged, runAction],
  )

  useInput((input, key) => {
    if (key.eventType === 'release' || busyText) return

    if (confirmDelete && current) {
      if (input.toLowerCase() === 'y' || key.return) {
        void runAction(`正在删除 ${current.name}...`, async () => {
          removeMcpServer(current.scope, current.name)
          setDetailName(null)
          await mcpManager.reloadConfig()
          await onRuntimeChanged()
          return `已删除 ${current.name}`
        })
      } else {
        setConfirmDelete(false)
      }
      return
    }

    if (detailName) {
      if (key.escape || key.backspace || input === 'q' || (key.ctrl && input === 'c')) {
        setDetailName(null)
        return
      }
      if (key.tab || key.leftArrow || key.rightArrow) {
        setDetailTab((prev) => (prev === 'tools' ? 'logs' : 'tools'))
        return
      }
      if (input === ' ' && current) toggleEnabled(current)
      if (input === 'r' && current) reconnect(current)
      if (input === 'd' && current) setConfirmDelete(true)
      return
    }

    if (key.escape || input === 'q' || (key.ctrl && input === 'c')) {
      onClose()
      return
    }
    if (key.upArrow && snapshots.length > 0) {
      setSelectedIndex((prev) => (prev - 1 + snapshots.length) % snapshots.length)
      return
    }
    if (key.downArrow && snapshots.length > 0) {
      setSelectedIndex((prev) => (prev + 1) % snapshots.length)
      return
    }
    if (key.return && current) {
      setDetailName(current.name)
      setDetailTab('tools')
      return
    }
    if (input === ' ' && current) toggleEnabled(current)
    if (input === 'r' && current) reconnect(current)
    if (input === 'd' && current) setConfirmDelete(true)
    if (input === 'R') {
      void runAction('正在重载 mcp.json...', async () => {
        await mcpManager.reloadConfig()
        await onRuntimeChanged()
        const s = mcpManager.getSummary()
        return `已重载配置：已连接 ${s.connected}/${s.enabled}，共 ${s.toolCount} tools`
      })
    }
  })

  // 详情视图（工具列表 / stderr 日志）
  if (detailName && current) {
    const badge = getStatusBadge(current.status)
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold>
            <Text color={badge.color}>{badge.icon} </Text>
            <Text color="cyanBright">{current.name}</Text>
            <Text dimColor> [{current.scope === 'project' ? '项目' : '全局'}·{current.config.type}]</Text>
          </Text>
          <Text color={badge.color}>
            {badge.label}{current.connectMs !== undefined ? ` (${current.connectMs}ms)` : ''}
          </Text>
        </Box>

        <Text dimColor wrap="truncate-end">目标: {formatTarget(current)}</Text>
        {current.error ? <Text color="redBright">错误: {current.error}</Text> : null}

        <Box gap={2}>
          <Text color={detailTab === 'tools' ? 'cyanBright' : undefined} bold={detailTab === 'tools'} underline={detailTab === 'tools'}>
            工具 ({current.tools.length})
          </Text>
          <Text color={detailTab === 'logs' ? 'cyanBright' : undefined} bold={detailTab === 'logs'} underline={detailTab === 'logs'}>
            日志 / stderr ({current.logs.length})
          </Text>
        </Box>

        {detailTab === 'tools' ? (
          current.tools.length === 0 ? (
            <Text dimColor>  （暂无可用工具）</Text>
          ) : (
            current.tools.slice(0, 10).map((t) => (
              <Text key={t.name} wrap="truncate-end">
                <Text color="greenBright">  • {t.name}</Text>
                {t.description ? <Text dimColor> — {t.description.replace(/\s+/g, ' ')}</Text> : null}
              </Text>
            ))
          )
        ) : current.logs.length === 0 ? (
          <Text dimColor>  （暂无日志）</Text>
        ) : (
          current.logs.slice(-10).map((line, i) => (
            <Text key={`${i}-${line.slice(0, 16)}`} dimColor wrap="truncate-end">
              {'  '}{line}
            </Text>
          ))
        )}

        {confirmDelete ? (
          <Text color="redBright">确认从 {current.configPath} 删除 {current.name}？按 Y 确认 / 任意键取消</Text>
        ) : busyText ? (
          <Text color="yellowBright">{busyText}</Text>
        ) : notice ? (
          <Text color="cyanBright">{notice}</Text>
        ) : null}

        <Text dimColor>Tab 切工具/日志 · Space 启停 · r 重连 · d 删除 · Esc 返回列表</Text>
      </Box>
    )
  }

  // 主列表视图
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Box justifyContent="space-between">
        <Text color="cyanBright" bold>MCP 管理面板</Text>
        <Text dimColor>
          已连接 {summary.connected}/{summary.enabled} · {summary.toolCount} tools
        </Text>
      </Box>

      <Text dimColor wrap="truncate-end">
        项目: {paths.project} · 全局: {paths.global}
      </Text>

      {issues.length > 0 ? (
        <Text color="yellowBright" wrap="truncate-end">
          ! 配置告警：{issues[0].serverName ? `[${issues[0].serverName}] ` : ''}{issues[0].message}
        </Text>
      ) : null}

      {snapshots.length === 0 ? (
        <Text dimColor>  暂无配置。请编辑 .agents/mcp.json 或 ~/.coda/mcp.json 后按 R 重载。</Text>
      ) : (
        snapshots.map((server, idx) => {
          const active = idx === safeIndex
          const badge = getStatusBadge(server.status)
          const hint =
            server.status === 'connected'
              ? `${server.tools.length} tools`
              : server.status === 'error'
                ? server.error ?? '连接失败'
                : badge.label
          return (
            <Box key={server.name} gap={1} overflow="hidden">
              <Text color={active ? 'cyanBright' : undefined} bold={active}>
                {active ? '❯' : ' '}
              </Text>
              <Text color={badge.color}>{badge.icon}</Text>
              <Text color={active ? 'cyanBright' : undefined} bold={active}>{server.name}</Text>
              <Text dimColor>[{server.scope === 'project' ? '项目' : '全局'}·{server.config.type}]</Text>
              <Text color={server.status === 'error' ? 'redBright' : undefined} dimColor={server.status !== 'error'} wrap="truncate-end">
                {hint}
              </Text>
            </Box>
          )
        })
      )}

      {confirmDelete && current ? (
        <Text color="redBright">确认从 {current.configPath} 删除 {current.name}？按 Y 确认 / 任意键取消</Text>
      ) : busyText ? (
        <Text color="yellowBright">{busyText}</Text>
      ) : notice ? (
        <Text color="cyanBright">{notice}</Text>
      ) : null}

      <Text dimColor>↑↓ 选择 · Enter 详情/日志 · Space 启停 · r 重连 · d 删除 · R 重载 · Esc 关闭</Text>
    </Box>
  )
}
