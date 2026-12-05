import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { ToolCallBlock, TurnBlock, UsageSnapshot } from '../types.ts'
import { Spinner } from './Spinner.tsx'

/** 实时思考流最多显示的尾部行数，避免超长思考把动态区撑破终端高度引起重绘抖动 */
const LIVE_REASONING_MAX_LINES = 6
/** 工具参数单行摘要的最大长度 */
const TOOL_ARGS_SUMMARY_CHARS = 100

function summarizeArgs(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  return compact.length > TOOL_ARGS_SUMMARY_CHARS
    ? `${compact.slice(0, TOOL_ARGS_SUMMARY_CHARS)}…`
    : compact
}

function tailLines(text: string, maxLines: number): { lines: string; truncated: boolean } {
  const all = text.replace(/\r\n/g, '\n').split('\n')
  if (all.length <= maxLines) {
    return { lines: all.join('\n'), truncated: false }
  }
  return {
    lines: all.slice(-maxLines).join('\n'),
    truncated: true,
  }
}

export function formatUsageInline(usage: UsageSnapshot): string {
  const hitRate = usage.inputTokens > 0
    ? ((usage.cachedTokens / usage.inputTokens) * 100).toFixed(1)
    : '0.0'
  return `in ${usage.inputTokens.toLocaleString()} (cache ${hitRate}%) · out ${usage.outputTokens.toLocaleString()}`
}

function ToolCallCard({ block, isLive }: { block: ToolCallBlock; isLive: boolean }) {
  const argsSummary = summarizeArgs(block.args)

  let badge: ReactNode
  if (block.status === 'running' && isLive) {
    badge = <Spinner color="magenta" label={`执行 ${block.name}`} />
  } else if (block.status === 'streaming' && isLive) {
    badge = <Spinner color="magenta" label={`准备调用 ${block.name}`} />
  } else if (block.status === 'error') {
    badge = <Text color="red">✖ {block.name}</Text>
  } else {
    const sizeText = block.outputChars !== undefined ? ` (${block.outputChars} 字符)` : ''
    badge = (
      <Text color="green">
        ✔ <Text color="magenta">{block.name}</Text>
        <Text dimColor>{sizeText}</Text>
      </Text>
    )
  }

  return (
    <Box flexDirection="column" marginLeft={2} marginY={0}>
      <Box>
        {badge}
        {argsSummary ? <Text dimColor> {argsSummary}</Text> : null}
      </Box>
      {(block.status === 'done' || block.status === 'error') && block.outputPreview ? (
        <Box marginLeft={2} flexDirection="column">
          <Text color={block.status === 'error' ? 'red' : undefined} dimColor={block.status !== 'error'}>
            {block.outputPreview}
          </Text>
          {!isLive && block.outputTruncated ? (
            <Text dimColor>  (已截断 · 按 Ctrl+O 查看完整输出)</Text>
          ) : null}
        </Box>
      ) : null}
    </Box>
  )
}

type TurnViewProps = {
  blocks: TurnBlock[]
  isLive: boolean
  usage?: UsageSnapshot | null
}

/**
 * 渲染单个助手回合（思考块、工具调用卡片、正文与异常提示）。
 * - isLive=true（动态区）：思考过程实时展示尾部 6 行，工具执行显示动画；
 * - isLive=false（已落入 <Static>）：思考过程折叠为单行字数摘要，保持历史清爽。
 */
export function TurnView({ blocks, isLive, usage }: TurnViewProps) {
  if (blocks.length === 0 && !isLive) {
    return null
  }

  return (
    <Box flexDirection="column" marginBottom={isLive ? 0 : 1}>
      {blocks.map((block) => {
        switch (block.kind) {
          case 'reasoning': {
            const trimmed = block.text.trim()
            const charCount = trimmed.length
            const shouldExpand = isLive && !block.done && charCount > 0

            if (!shouldExpand) {
              return (
                <Box key={block.id} marginLeft={2}>
                  <Text color="cyan" dimColor>
                    💭 已思考
                    {charCount > 0
                      ? `（${charCount} 字${!isLive ? ' · Ctrl+O 查看全文' : ''}）`
                      : ''}
                  </Text>
                </Box>
              )
            }

            const { lines, truncated } = tailLines(trimmed, LIVE_REASONING_MAX_LINES)
            return (
              <Box key={block.id} flexDirection="column" marginLeft={2}>
                <Text color="cyan" dimColor>
                  💭 思考中（{charCount} 字）{truncated ? ' …' : ''}
                </Text>
                <Box marginLeft={2}>
                  <Text color="cyan" dimColor>
                    {lines}
                  </Text>
                </Box>
              </Box>
            )
          }

          case 'tool_call':
            return <ToolCallCard key={block.id} block={block} isLive={isLive} />

          case 'text': {
            const content = block.text.replace(/^\n+/, '')
            if (!content && !isLive) return null
            return (
              <Box key={block.id} flexDirection="column" marginTop={1}>
                <Text>
                  <Text color="cyanBright" bold>◆ </Text>
                  {content}
                </Text>
              </Box>
            )
          }

          case 'notice':
            return (
              <Box key={block.id} marginLeft={2} marginTop={1}>
                <Text color={block.level === 'error' ? 'redBright' : 'yellowBright'}>
                  {block.level === 'error' ? '✖ ' : '⚠ '}
                  {block.text}
                </Text>
              </Box>
            )
        }
      })}

      {!isLive && usage ? (
        <Box marginLeft={2} marginTop={0}>
          <Text dimColor>↳ {formatUsageInline(usage)}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
