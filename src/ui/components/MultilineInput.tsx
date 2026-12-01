import { useCallback, useRef, useState } from 'react'
import { Box, Text, useInput, usePaste } from 'ink'
import type { SlashCommand } from '../../commands/types.ts'

/** 带有常用子命令或参数的命令，Tab 补全后自动追加空格 */
const COMMANDS_WITH_ARGS = new Set(['/model', '/session', '/compact', '/memory'])

type EditorState = {
  chars: string[]
  cursor: number
}

type LineSlice = {
  start: number
  end: number
  chars: string[]
}

function splitLines(chars: string[]): LineSlice[] {
  const lines: LineSlice[] = []
  let lineStart = 0
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '\n') {
      lines.push({ start: lineStart, end: i, chars: chars.slice(lineStart, i) })
      lineStart = i + 1
    }
  }
  lines.push({ start: lineStart, end: chars.length, chars: chars.slice(lineStart) })
  return lines
}

function findLinePosition(lines: LineSlice[], cursor: number): { row: number; col: number } {
  for (let row = 0; row < lines.length; row++) {
    const line = lines[row]
    if (cursor >= line.start && cursor <= line.end) {
      return { row, col: cursor - line.start }
    }
  }
  const lastRow = lines.length - 1
  return { row: lastRow, col: lines[lastRow].chars.length }
}

function getSlashMatches(text: string, commands: readonly SlashCommand[]): SlashCommand[] {
  if (text.includes('\n') || !text.startsWith('/') || text.includes(' ')) {
    return []
  }
  const lower = text.toLowerCase()
  return commands.filter((cmd) => cmd.name.startsWith(lower))
}

type MultilineInputProps = {
  commands: readonly SlashCommand[]
  disabled?: boolean
  onSubmit: (value: string) => void
  onExit: () => void
}

/**
 * 底部固定多行输入框：
 * - 支持 Enter 发送、Shift+Enter / Option+Enter / Ctrl+J / 行尾 `\` 换行与括号粘贴（usePaste）；
 * - 支持 UTF-8 安全光标移动；
 * - 输入 `/` 时在输入框**上方**弹出命令补全列表，避免在全屏底部被终端底边截断。
 */
export function MultilineInput({
  commands,
  disabled = false,
  onSubmit,
  onExit,
}: MultilineInputProps) {
  const editorRef = useRef<EditorState>({ chars: [], cursor: 0 })
  const [editor, setEditor] = useState<EditorState>(editorRef.current)
  const selectedIdxRef = useRef(0)
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0)

  // 同步更新 ref + state，避免同一 tick 内连续按键读到旧闭包状态
  const updateEditor = useCallback((updater: (prev: EditorState) => EditorState) => {
    const next = updater(editorRef.current)
    editorRef.current = next
    setEditor(next)
  }, [])

  const updateSelectedIdx = useCallback((next: number) => {
    selectedIdxRef.current = next
    setSelectedCmdIdx(next)
  }, [])

  const resetInput = useCallback(() => {
    updateEditor(() => ({ chars: [], cursor: 0 }))
    updateSelectedIdx(0)
  }, [updateEditor, updateSelectedIdx])

  const text = editor.chars.join('')
  const matchedCommands = disabled ? [] : getSlashMatches(text, commands)
  const showSlashMenu = matchedCommands.length > 0
  const activeCmdIdx = matchedCommands.length > 0
    ? Math.min(selectedCmdIdx, matchedCommands.length - 1)
    : 0

  usePaste((pasted) => {
    const normalized = pasted.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const inserted = Array.from(normalized)
    if (inserted.length === 0) return
    updateEditor((prev) => ({
      chars: [
        ...prev.chars.slice(0, prev.cursor),
        ...inserted,
        ...prev.chars.slice(prev.cursor),
      ],
      cursor: prev.cursor + inserted.length,
    }))
  }, { isActive: !disabled })

  useInput((input, key) => {
    if (key.eventType === 'release') return

    // PageUp / PageDown 与 Shift+↑↓ 交由全屏视口滚动处理
    if (key.pageUp || key.pageDown || (key.shift && (key.upArrow || key.downArrow))) {
      return
    }

    const cur = editorRef.current

    // Ctrl+C：有未发送内容时先清空，输入框为空时优雅退出
    if (key.ctrl && input === 'c') {
      if (cur.chars.length > 0) {
        resetInput()
      } else {
        onExit()
      }
      return
    }

    // Ctrl+D：空输入时优雅退出
    if (key.ctrl && input === 'd' && cur.chars.length === 0) {
      onExit()
      return
    }

    // Ctrl+U：快速清空当前输入
    if (key.ctrl && input === 'u') {
      resetInput()
      return
    }

    // 基于最新 ref 实时判断斜杠命令补全菜单状态
    const liveMatches = getSlashMatches(cur.chars.join(''), commands)
    if (liveMatches.length > 0) {
      const liveIdx = Math.min(selectedIdxRef.current, liveMatches.length - 1)
      if (key.upArrow) {
        updateSelectedIdx((liveIdx - 1 + liveMatches.length) % liveMatches.length)
        return
      }
      if (key.downArrow) {
        updateSelectedIdx((liveIdx + 1) % liveMatches.length)
        return
      }
      if (key.tab) {
        const picked = liveMatches[liveIdx]
        const filled = COMMANDS_WITH_ARGS.has(picked.name) ? `${picked.name} ` : picked.name
        const nextChars = Array.from(filled)
        updateEditor(() => ({ chars: nextChars, cursor: nextChars.length }))
        updateSelectedIdx(0)
        return
      }
      if (key.escape) {
        resetInput()
        return
      }
      if (key.return && !key.shift && !key.meta) {
        const picked = liveMatches[liveIdx]
        resetInput()
        onSubmit(picked.name)
        return
      }
    }

    // 换行：Shift+Enter（Kitty 协议）/ Option+Enter / Ctrl+J / 原始 LF
    if (
      (key.return && (key.shift || key.meta))
      || (key.ctrl && input === 'j')
      || input === '\n'
    ) {
      updateEditor((prev) => ({
        chars: [
          ...prev.chars.slice(0, prev.cursor),
          '\n',
          ...prev.chars.slice(prev.cursor),
        ],
        cursor: prev.cursor + 1,
      }))
      return
    }

    // 普通 Enter：反斜杠续行或直接提交
    if (key.return) {
      if (cur.cursor > 0 && cur.chars[cur.cursor - 1] === '\\') {
        updateEditor((prev) => ({
          chars: [
            ...prev.chars.slice(0, prev.cursor - 1),
            '\n',
            ...prev.chars.slice(prev.cursor),
          ],
          cursor: prev.cursor,
        }))
        return
      }

      const trimmed = cur.chars.join('').trim()
      if (!trimmed) return
      resetInput()
      onSubmit(trimmed)
      return
    }

    // 光标移动
    if (key.leftArrow) {
      updateEditor((prev) => ({ ...prev, cursor: Math.max(0, prev.cursor - 1) }))
      return
    }
    if (key.rightArrow) {
      updateEditor((prev) => ({ ...prev, cursor: Math.min(prev.chars.length, prev.cursor + 1) }))
      return
    }
    if (key.upArrow || key.downArrow) {
      updateEditor((prev) => {
        const lines = splitLines(prev.chars)
        if (lines.length <= 1) return prev
        const { row, col } = findLinePosition(lines, prev.cursor)
        const targetRow = key.upArrow
          ? Math.max(0, row - 1)
          : Math.min(lines.length - 1, row + 1)
        const targetLine = lines[targetRow]
        const nextCursor = targetLine.start + Math.min(col, targetLine.chars.length)
        return { ...prev, cursor: nextCursor }
      })
      return
    }
    if (key.home || (key.ctrl && input === 'a')) {
      updateEditor((prev) => {
        const lines = splitLines(prev.chars)
        const { row } = findLinePosition(lines, prev.cursor)
        return { ...prev, cursor: lines[row].start }
      })
      return
    }
    if (key.end || (key.ctrl && input === 'e')) {
      updateEditor((prev) => {
        const lines = splitLines(prev.chars)
        const { row } = findLinePosition(lines, prev.cursor)
        return { ...prev, cursor: lines[row].end }
      })
      return
    }

    // 删除
    if (key.backspace) {
      updateEditor((prev) => {
        if (prev.cursor === 0) return prev
        return {
          chars: [
            ...prev.chars.slice(0, prev.cursor - 1),
            ...prev.chars.slice(prev.cursor),
          ],
          cursor: prev.cursor - 1,
        }
      })
      return
    }
    if (key.delete) {
      updateEditor((prev) => {
        if (prev.cursor >= prev.chars.length) return prev
        return {
          chars: [
            ...prev.chars.slice(0, prev.cursor),
            ...prev.chars.slice(prev.cursor + 1),
          ],
          cursor: prev.cursor,
        }
      })
      return
    }

    if (key.ctrl || key.meta || key.escape || key.tab) return

    if (input) {
      const inserted = Array.from(input)
      updateEditor((prev) => ({
        chars: [
          ...prev.chars.slice(0, prev.cursor),
          ...inserted,
          ...prev.chars.slice(prev.cursor),
        ],
        cursor: prev.cursor + inserted.length,
      }))
    }
  }, { isActive: !disabled })

  const lines = splitLines(editor.chars)
  const { row: cursorRow, col: cursorCol } = findLinePosition(lines, editor.cursor)

  return (
    <Box flexDirection="column">
      {showSlashMenu ? (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="blue"
          paddingX={1}
          marginBottom={0}
        >
          {matchedCommands.map((cmd, idx) => {
            const active = idx === activeCmdIdx
            return (
              <Box key={cmd.name} gap={2}>
                <Text color={active ? 'cyanBright' : undefined} bold={active}>
                  {active ? '❯ ' : '  '}
                  {cmd.name.padEnd(10)}
                </Text>
                <Text dimColor={!active} color={active ? 'white' : undefined}>
                  {cmd.description}
                </Text>
              </Box>
            )
          })}
          <Text dimColor>↑↓ 选择 · Tab 补全参数 · Enter 直接执行 · Esc 清除</Text>
        </Box>
      ) : null}

      <Box
        borderStyle="single"
        borderTop
        borderBottom
        borderLeft={false}
        borderRight={false}
        borderColor={disabled ? 'gray' : 'cyan'}
        paddingX={1}
        flexDirection="column"
      >
        {disabled ? (
          <Text dimColor>› 等待当前任务完成…</Text>
        ) : editor.chars.length === 0 ? (
          <Text>
            <Text color="cyanBright" bold>› </Text>
            <Text inverse> </Text>
            <Text dimColor>输入问题或 / 命令（Enter 发送 · Shift+Enter / Ctrl+J 换行）</Text>
          </Text>
        ) : (
          lines.map((line, rowIdx) => {
            const prefix = rowIdx === 0 ? '› ' : '  '
            if (rowIdx !== cursorRow) {
              return (
                <Text key={rowIdx}>
                  <Text color="cyanBright" bold>{prefix}</Text>
                  {line.chars.join('')}
                </Text>
              )
            }
            const before = line.chars.slice(0, cursorCol).join('')
            const atCursor = line.chars[cursorCol] ?? ' '
            const after = line.chars.slice(cursorCol + 1).join('')
            return (
              <Text key={rowIdx}>
                <Text color="cyanBright" bold>{prefix}</Text>
                {before}
                <Text inverse>{atCursor}</Text>
                {after}
              </Text>
            )
          })
        )}
      </Box>
    </Box>
  )
}
