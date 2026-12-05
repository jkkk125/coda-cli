import { useEffect, useMemo, useState } from 'react'
import { Box, Text, useInput, useWindowSize, type TextProps } from 'ink'
import type { DetailItemKind } from '../../commands/types.ts'
import { wrapTextLines } from '../textWrap.ts'
import type { DetailItem } from '../types.ts'

export type DetailOverlayProps = {
  items: DetailItem[]
  onClose: () => void
  onPrintToHistory: (item: DetailItem, resolvedContent: string) => void
}

type FilterTab = 'all' | DetailItemKind

const FILTER_TABS: readonly { key: FilterTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'memory', label: '记忆' },
  { key: 'tool', label: '工具' },
  { key: 'reasoning', label: '思考' },
]

function getKindBadge(kind: DetailItemKind): { label: string; color: TextProps['color'] } {
  switch (kind) {
    case 'memory':
      return { label: '记忆', color: 'cyanBright' }
    case 'tool':
      return { label: '工具', color: 'magentaBright' }
    case 'reasoning':
      return { label: '思考', color: 'blueBright' }
  }
}

/**
 * 全局详情覆层（Ctrl+O）：
 * - 对标 Claude Code `Ctrl+O` / Codex CLI `Ctrl+T`，在不破坏主屏幕 `<Static>` 原生滚动与划词复制的前提下，
 *   集中提供长期记忆检索结果、完整工具输出与已折叠思考过程的展开阅读与翻页滚动；
 * - 支持两层视图（列表总览 ↔ 全文阅读器），在全文视图内可按 `[` / `]` 切换条目、按 `p` 一键输出到历史流方便鼠标复制。
 */
export function DetailOverlay({ items, onClose, onPrintToHistory }: DetailOverlayProps) {
  const { columns, rows } = useWindowSize()

  const [filterTab, setFilterTab] = useState<FilterTab>('all')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [scrollOffset, setScrollOffset] = useState(0)
  const [contentCache, setContentCache] = useState<Record<string, string>>({})
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const counts = useMemo(() => {
    const result: Record<FilterTab, number> = {
      all: items.length,
      memory: 0,
      tool: 0,
      reasoning: 0,
    }
    for (const item of items) {
      result[item.kind] += 1
    }
    return result
  }, [items])

  const filteredItems = useMemo(
    () => (filterTab === 'all' ? items : items.filter((item) => item.kind === filterTab)),
    [filterTab, items],
  )

  const safeSelectedIndex = filteredItems.length === 0
    ? 0
    : Math.min(selectedIndex, filteredItems.length - 1)

  const activeIndex = activeId
    ? filteredItems.findIndex((item) => item.id === activeId)
    : -1
  const activeItem = activeIndex >= 0 ? filteredItems[activeIndex] : null

  // 详情视图惰性加载磁盘内容（如长期记忆 Markdown 原文），并缓存到当前覆层会话中
  useEffect(() => {
    if (!activeItem) {
      setLoadingId(null)
      setLoadError(null)
      return
    }
    if (activeItem.content !== undefined || contentCache[activeItem.id] !== undefined) {
      setLoadingId(null)
      setLoadError(null)
      return
    }
    if (!activeItem.loadContent) {
      setLoadingId(null)
      setLoadError('该条目未提供可展开的正文内容')
      return
    }

    let cancelled = false
    setLoadingId(activeItem.id)
    setLoadError(null)
    void activeItem
      .loadContent()
      .then((text) => {
        if (cancelled) return
        setContentCache((prev) => ({ ...prev, [activeItem.id]: text }))
        setLoadingId(null)
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError(`加载失败：${(err as Error).message}`)
        setLoadingId(null)
      })

    return () => {
      cancelled = true
    }
  }, [activeItem, contentCache])

  const resolvedContent = activeItem
    ? activeItem.content ?? contentCache[activeItem.id] ?? null
    : null

  // 严格限制动态区高度，避免主屏幕模式下超过终端 rows 导致清屏与 scrollback 重影
  const contentWidth = Math.max(24, columns - 6)
  const detailViewportLines = Math.max(4, rows - 10)
  const listMaxVisible = Math.max(4, Math.min(12, rows - 12))

  const wrappedLines = useMemo(() => {
    if (resolvedContent === null) return []
    const text = resolvedContent.length === 0 ? '（空内容）' : resolvedContent
    return wrapTextLines(text, contentWidth)
  }, [contentWidth, resolvedContent])

  const maxScroll = Math.max(0, wrappedLines.length - detailViewportLines)
  const safeScroll = Math.min(scrollOffset, maxScroll)

  useInput((input, key) => {
    if (key.eventType === 'release') return

    // 全局关闭快捷键（Ctrl+O / Ctrl+C / q）
    if ((key.ctrl && (input.toLowerCase() === 'o' || input === 'c')) || input === 'q') {
      onClose()
      return
    }

    // ── 全文阅读视图 ──
    if (activeItem) {
      if (key.escape || key.backspace || key.leftArrow) {
        setActiveId(null)
        setScrollOffset(0)
        setNotice(null)
        return
      }
      if (key.upArrow || input === 'k') {
        setScrollOffset((prev) => Math.max(0, Math.min(prev, maxScroll) - 1))
        return
      }
      if (key.downArrow || input === 'j') {
        setScrollOffset((prev) => Math.min(maxScroll, prev + 1))
        return
      }
      const pageStep = Math.max(1, detailViewportLines - 2)
      if (key.pageUp || input === 'u' || (key.ctrl && input === 'u')) {
        setScrollOffset((prev) => Math.max(0, Math.min(prev, maxScroll) - pageStep))
        return
      }
      if (key.pageDown || input === 'd' || (key.ctrl && input === 'd') || input === ' ') {
        setScrollOffset((prev) => Math.min(maxScroll, prev + pageStep))
        return
      }
      if (key.home || input === 'g') {
        setScrollOffset(0)
        return
      }
      if (key.end || input === 'G') {
        setScrollOffset(maxScroll)
        return
      }
      if (input === '[' && filteredItems.length > 1) {
        const prevIdx = (activeIndex - 1 + filteredItems.length) % filteredItems.length
        setSelectedIndex(prevIdx)
        setActiveId(filteredItems[prevIdx].id)
        setScrollOffset(0)
        setNotice(null)
        return
      }
      if (input === ']' && filteredItems.length > 1) {
        const nextIdx = (activeIndex + 1) % filteredItems.length
        setSelectedIndex(nextIdx)
        setActiveId(filteredItems[nextIdx].id)
        setScrollOffset(0)
        setNotice(null)
        return
      }
      if (input === 'p' && resolvedContent !== null) {
        onPrintToHistory(activeItem, resolvedContent)
        setNotice('已写入历史流，关闭覆层后可原生滚动与鼠标划词复制')
        return
      }
      return
    }

    // ── 列表总览视图 ──
    if (key.escape) {
      onClose()
      return
    }
    if (key.tab) {
      const idx = FILTER_TABS.findIndex((t) => t.key === filterTab)
      const nextTab = FILTER_TABS[(idx + 1) % FILTER_TABS.length].key
      setFilterTab(nextTab)
      setSelectedIndex(0)
      return
    }
    if (filteredItems.length === 0) return

    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length)
      return
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (prev + 1) % filteredItems.length)
      return
    }
    if (key.pageUp) {
      setSelectedIndex((prev) => Math.max(0, prev - listMaxVisible))
      return
    }
    if (key.pageDown) {
      setSelectedIndex((prev) => Math.min(filteredItems.length - 1, prev + listMaxVisible))
      return
    }
    if (key.return || input === ' ' || key.rightArrow) {
      const target = filteredItems[safeSelectedIndex]
      if (target) {
        setActiveId(target.id)
        setScrollOffset(0)
        setNotice(null)
      }
    }
  })

  // ── 渲染：全文阅读视图 ──
  if (activeItem) {
    const badge = getKindBadge(activeItem.kind)
    const visibleLines = wrappedLines.slice(safeScroll, safeScroll + detailViewportLines)
    const rangeStart = wrappedLines.length === 0 ? 0 : safeScroll + 1
    const rangeEnd = Math.min(wrappedLines.length, safeScroll + detailViewportLines)
    const progressText = wrappedLines.length > 0
      ? `行 ${rangeStart}-${rangeEnd} / ${wrappedLines.length} · 条目 ${activeIndex + 1}/${filteredItems.length}`
      : `条目 ${activeIndex + 1}/${filteredItems.length}`

    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
        <Box justifyContent="space-between" gap={2} overflow="hidden">
          <Box flexShrink={1} overflow="hidden">
            <Text bold wrap="truncate-end">
              <Text color={badge.color}>[{badge.label}] </Text>
              <Text color="cyanBright">{activeItem.title}</Text>
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text dimColor>{progressText}</Text>
          </Box>
        </Box>

        {activeItem.subtitle || activeItem.meta ? (
          <Text dimColor wrap="truncate-end">
            {[activeItem.subtitle, activeItem.meta].filter(Boolean).join(' · ')}
          </Text>
        ) : null}

        <Box flexDirection="column" height={detailViewportLines} overflow="hidden" marginTop={0}>
          {loadingId === activeItem.id ? (
            <Text color="yellowBright">正在读取完整内容…</Text>
          ) : loadError ? (
            <Text color="redBright">{loadError}</Text>
          ) : (
            visibleLines.map((line, i) => (
              <Text key={`${safeScroll + i}`}>{line || ' '}</Text>
            ))
          )}
        </Box>

        {notice ? <Text color="greenBright">✓ {notice}</Text> : null}

        <Text dimColor wrap="truncate-end">
          ↑↓/jk 滚动 · Space/PgDn 翻页 · g/G 首尾 · [/] 切条目 · p 输出到历史流 · Esc 返回列表 · Ctrl+O/q 关闭
        </Text>
      </Box>
    )
  }

  // ── 渲染：列表总览视图 ──
  const windowStart = filteredItems.length <= listMaxVisible
    ? 0
    : Math.max(
        0,
        Math.min(
          safeSelectedIndex - Math.floor(listMaxVisible / 2),
          filteredItems.length - listMaxVisible,
        ),
      )
  const windowEnd = Math.min(filteredItems.length, windowStart + listMaxVisible)
  const visibleItems = filteredItems.slice(windowStart, windowEnd)
  const hiddenAbove = windowStart
  const hiddenBelow = filteredItems.length - windowEnd
  const highlighted = filteredItems[safeSelectedIndex] ?? null

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Box justifyContent="space-between" gap={2}>
        <Text color="cyanBright" bold>详情视图 (Ctrl+O)</Text>
        <Box gap={2}>
          {FILTER_TABS.map((tab) => {
            const active = tab.key === filterTab
            return (
              <Text
                key={tab.key}
                color={active ? 'cyanBright' : undefined}
                dimColor={!active}
                bold={active}
                underline={active}
              >
                {tab.label}({counts[tab.key]})
              </Text>
            )
          })}
        </Box>
      </Box>

      {hiddenAbove > 0 ? <Text dimColor>  ↑ 还有 {hiddenAbove} 条</Text> : null}

      {visibleItems.length === 0 ? (
        <Text dimColor>  当前分类暂无可展开的详情记录（按 Tab 切换分类）</Text>
      ) : (
        visibleItems.map((item, idx) => {
          const actualIdx = windowStart + idx
          const active = actualIdx === safeSelectedIndex
          const badge = getKindBadge(item.kind)
          return (
            <Box key={item.id} gap={1} flexWrap="nowrap" overflow="hidden">
              <Text color={active ? 'cyanBright' : undefined} bold={active}>
                {active ? '❯' : ' '}
              </Text>
              <Text color={badge.color}>[{badge.label}]</Text>
              <Text color={active ? 'cyanBright' : undefined} bold={active} wrap="truncate-end">
                {item.title}
              </Text>
              {item.subtitle ? (
                <Text dimColor wrap="truncate-end">· {item.subtitle}</Text>
              ) : null}
            </Box>
          )
        })
      )}

      {hiddenBelow > 0 ? <Text dimColor>  ↓ 还有 {hiddenBelow} 条</Text> : null}

      {highlighted?.meta ? (
        <Text dimColor wrap="truncate-end">  摘要：{highlighted.meta}</Text>
      ) : null}

      <Text dimColor wrap="truncate-end">
        ↑↓/jk 选择 · Enter/Space 展开全文 · Tab 切分类 · Esc/Ctrl+O/q 关闭
      </Text>
    </Box>
  )
}
