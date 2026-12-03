import { Box, Text } from 'ink'
import type { McpManagerSummary } from '../../mcp/manager.ts'
import type { UsageSnapshot } from '../types.ts'
import { formatUsageInline } from './TurnView.tsx'
import { Spinner } from './Spinner.tsx'

type StatusBarProps = {
  modelLabel: string | null
  sessionName: string | null
  latestUsage: UsageSnapshot | null
  busyLabel: string | null
  scrollOffsetFromBottom?: number
  mcpSummary?: McpManagerSummary
}

function renderMcpBadge(summary: McpManagerSummary) {
  if (summary.total === 0) return null
  if (summary.connecting > 0) {
    return (
      <Text color="yellowBright">
        MCP: 连接中 ({summary.connected}/{summary.enabled})
      </Text>
    )
  }
  if (summary.error > 0) {
    return (
      <Text color="yellow">
        MCP: {summary.connected}/{summary.enabled} ({summary.error} 失败)
      </Text>
    )
  }
  if (summary.connected > 0) {
    return (
      <Text color="cyan">
        MCP: {summary.connected}/{summary.enabled} ({summary.toolCount} tools)
      </Text>
    )
  }
  return <Text dimColor>MCP: 0/{summary.total}</Text>
}

/** 底部固定单行状态栏：展示运行状态、当前模型、会话名、MCP 概览、滚屏偏移与最近一轮 token / cache 命中率 */
export function StatusBar({
  modelLabel,
  sessionName,
  latestUsage,
  busyLabel,
  scrollOffsetFromBottom = 0,
  mcpSummary,
}: StatusBarProps) {
  return (
    <Box
      paddingX={1}
      justifyContent="space-between"
      flexWrap="nowrap"
      overflow="hidden"
    >
      <Box gap={2} flexShrink={1} overflow="hidden">
        {busyLabel ? (
          <Spinner color="cyanBright" label={busyLabel} />
        ) : (
          <Text color="green">● 就绪</Text>
        )}
        <Text color={modelLabel ? 'blueBright' : 'yellowBright'} wrap="truncate-end">
          {modelLabel ?? '未配置模型 (/model)'}
        </Text>
        <Text dimColor wrap="truncate-end">
          会话: {sessionName ?? '新会话'}
        </Text>
        {mcpSummary ? renderMcpBadge(mcpSummary) : null}
      </Box>

      <Box gap={2} flexShrink={0}>
        {scrollOffsetFromBottom > 0 ? (
          <Text color="yellowBright">
            ↑ 距底部 {scrollOffsetFromBottom} 行 (PgDn)
          </Text>
        ) : latestUsage ? (
          <Text dimColor>{formatUsageInline(latestUsage)}</Text>
        ) : (
          <Text dimColor>/help · PgUp/PgDn 滚动</Text>
        )}
      </Box>
    </Box>
  )
}
