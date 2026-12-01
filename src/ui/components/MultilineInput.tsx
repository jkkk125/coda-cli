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
  inputHistory?: readonly string[]
  disabled?: boolean
  onSubmit: (value: string) => void
  onExit: () => void
}

/**
 * 底部固定多行输入框：
 * - 支持 Enter 发送、Shift+Enter / Option+Enter / Ctrl+J / 行尾 `\` 换行与括号粘贴（usePaste）；
 * - 支持 UTF-8 安全光标移动；
 * - 支持 ↑↓ 在历史输入间切换（多行内先移动行光标，到首/末行边界时切历史，并自动保留未发送草稿）；
 * - 输入 `/` 时在输入框**上方**弹出命令补全列表，避免在全屏底部被终端底边截断。
 */
export function MultilineInput({
  commands,
  inputHistory = [],
  disabled = false,
  onSubmit,
  onExit,
}: MultilineInputProps) {
  const editorRef = useRef<EditorState>({ chars: [], cursor: 0 })
  const [editor, setEditor] = useState<EditorState>(editorRef.current)
  const selectedIdxRef = useRef(0)
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0)

  // 历史导航态：null 表示处于自由编辑态；数字表示当前召回的是 inputHistory[idx]
  const historyRef = useRef(inputHistory)
  historyRef.current = inputHistory
  const historyIdxRef = useRef<number | null>(null)
  const [historyIdx, setHistoryIdx] = useState<number | null>(null)
  // 首次按 ↑ 离开编辑态前暂存未发送草稿，按 ↓ 回到最新项之后或按 Esc 时原样恢复
  const draftRef = useRef<EditorState | null>(null)

  const setHistoryCursor = useCallback((nextIdx: number | null) => {
    historyIdxRef.current = nextIdx
    setHistoryIdx(nextIdx)
    if (nextIdx === null) {
      draftRef.current = null
    }
  }, [])

  // 同步更新 ref + state，避免同一 tick 内连续按键读到旧闭包状态
  const updateEditor = useCallback(
    (updater: (prev: EditorState) => EditorState, options?: { keepHistory?: boolean }) => {
      if (!options?.keepHistory && historyIdxRef.current !== null) {
        setHistoryCursor(null)
      }
      const next = updater(editorRef.current)
      editorRef.current = next
      setEditor(next)
    },
    [setHistoryCursor],
  )

  const updateSelectedIdx = useCallback((next: number) => {
    selectedIdxRef.current = next
    setSelectedCmdIdx(next)
  }, [])

  const resetInput = useCallback(() => {
    setHistoryCursor(null)
    updateEditor(() => ({ chars: [], cursor: 0 }), { keepHistory: true })
    updateSelectedIdx(0)
  }, [setHistoryCursor, updateEditor, updateSelectedIdx])

  const text = editor.chars.join('')
  const matchedCommands = disabled ? [] : getSlashMatches(text, commands)
  // 处于历史翻阅态时不弹出 `/` 补全菜单，避免召回 `/model` 后再次按 ↑↓ 被菜单劫持
  const showSlashMenu = historyIdx === null && matchedCommands.length > 0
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

    // 基于最新 ref 实时判断斜杠命令补全菜单状态（历史翻阅态下跳过，防止召回 /命令 后劫持 ↑↓）
    const liveMatches = historyIdxRef.current === null
      ? getSlashMatches(cur.chars.join(''), commands)
      : []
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

    // 历史翻阅态按 Esc：取消召回并恢复进入前的未发送草稿
    if (key.escape && historyIdxRef.current !== null) {
      const draft = draftRef.current ?? { chars: [], cursor: 0 }
      setHistoryCursor(null)
      updateEditor(() => draft, { keepHistory: true })
      return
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
      updateEditor((prev) => ({ ...prev, cursor: Math.max(0, prev.cursor - 1) }), { keepHistory: true })
      return
    }
    if (key.rightArrow) {
      updateEditor(
        (prev) => ({ ...prev, cursor: Math.min(prev.chars.length, prev.cursor + 1) }),
        { keepHistory: true },
      )
      return
    }
    if (key.upArrow) {
      const lines = splitLines(cur.chars)
      const { row, col } = findLinePosition(lines, cur.cursor)
      // 多行文本且不在首行时，优先在文本内上移光标
      if (lines.length > 1 && row > 0) {
        const targetLine = lines[row - 1]
        updateEditor(
          (prev) => ({ ...prev, cursor: targetLine.start + Math.min(col, targetLine.chars.length) }),
          { keepHistory: true },
        )
        return
      }

      const history = historyRef.current
      if (history.length === 0) return

      let targetIdx: number
      if (historyIdxRef.current === null) {
        draftRef.current = { chars: [...cur.chars], cursor: cur.cursor }
        targetIdx = history.length - 1
      } else if (historyIdxRef.current > 0) {
        targetIdx = historyIdxRef.current - 1
      } else {
        return
      }

      const nextChars = Array.from(history[targetIdx])
      // 向上翻历史时把光标放在首行末尾：单行在文末，多行仍在第 0 行便于连续按 ↑ 快速翻阅
      const firstNewline = nextChars.indexOf('\n')
      const nextCursor = firstNewline === -1 ? nextChars.length : firstNewline
      setHistoryCursor(targetIdx)
      updateEditor(() => ({ chars: nextChars, cursor: nextCursor }), { keepHistory: true })
      return
    }
    if (key.downArrow) {
      const lines = splitLines(cur.chars)
      const { row, col } = findLinePosition(lines, cur.cursor)
      // 多行文本且不在末行时，优先在文本内下移光标
      if (lines.length > 1 && row < lines.length - 1) {
        const targetLine = lines[row + 1]
        updateEditor(
          (prev) => ({ ...prev, cursor: targetLine.start + Math.min(col, targetLine.chars.length) }),
          { keepHistory: true },
        )
        return
      }

      if (historyIdxRef.current === null) return

      const history = historyRef.current
      if (historyIdxRef.current < history.length - 1) {
        const targetIdx = historyIdxRef.current + 1
        const nextChars = Array.from(history[targetIdx])
        setHistoryCursor(targetIdx)
        updateEditor(() => ({ chars: nextChars, cursor: nextChars.length }), { keepHistory: true })
      } else {
        const draft = draftRef.current ?? { chars: [], cursor: 0 }
        setHistoryCursor(null)
        updateEditor(() => draft, { keepHistory: true })
      }
      return
    }
    if (key.home || (key.ctrl && input === 'a')) {
      updateEditor((prev) => {
        const lines = splitLines(prev.chars)
        const { row } = findLinePosition(lines, prev.cursor)
        return { ...prev, cursor: lines[row].start }
      }, { keepHistory: true })
      return
    }
    if (key.end || (key.ctrl && input === 'e')) {
      updateEditor((prev) => {
        const lines = splitLines(prev.chars)
        const { row } = findLinePosition(lines, prev.cursor)
        return { ...prev, cursor: lines[row].end }
      }, { keepHistory: true })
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
