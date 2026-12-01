import { useCallback, useRef, useState } from 'react'
import { Box, Text, useInput, usePaste } from 'ink'
import type { ConfirmOptions, PromptOptions, SelectOptions } from '../../commands/types.ts'
import type { PendingInteraction } from '../types.ts'

type FieldState = {
  chars: string[]
  cursor: number
}

function TextPromptView({
  options,
  resolve,
}: {
  options: PromptOptions
  resolve: (value: string | null) => void
}) {
  const fieldRef = useRef<FieldState>({ chars: [], cursor: 0 })
  const [field, setField] = useState<FieldState>(fieldRef.current)

  // 同步更新 ref + state，避免同一 tick 内连续按键（如 "deepseek\r" 连发）读到旧闭包状态
  const updateField = useCallback((updater: (prev: FieldState) => FieldState) => {
    const next = updater(fieldRef.current)
    fieldRef.current = next
    setField(next)
  }, [])

  usePaste((pasted) => {
    const singleLine = pasted.replace(/[\r\n]+/g, '')
    const inserted = Array.from(singleLine)
    if (inserted.length === 0) return
    updateField((prev) => ({
      chars: [
        ...prev.chars.slice(0, prev.cursor),
        ...inserted,
        ...prev.chars.slice(prev.cursor),
      ],
      cursor: prev.cursor + inserted.length,
    }))
  })

  useInput((input, key) => {
    if (key.eventType === 'release') return

    if (key.escape || (key.ctrl && input === 'c')) {
      resolve(null)
      return
    }

    if (key.return) {
      const value = fieldRef.current.chars.join('').trim()
      if (options.required && !value) {
        resolve(null)
        return
      }
      resolve(value)
      return
    }

    if (key.leftArrow) {
      updateField((prev) => ({ ...prev, cursor: Math.max(0, prev.cursor - 1) }))
      return
    }
    if (key.rightArrow) {
      updateField((prev) => ({ ...prev, cursor: Math.min(prev.chars.length, prev.cursor + 1) }))
      return
    }
    if (key.home || (key.ctrl && input === 'a')) {
      updateField((prev) => ({ ...prev, cursor: 0 }))
      return
    }
    if (key.end || (key.ctrl && input === 'e')) {
      updateField((prev) => ({ ...prev, cursor: prev.chars.length }))
      return
    }
    if (key.ctrl && input === 'u') {
      updateField(() => ({ chars: [], cursor: 0 }))
      return
    }
    if (key.backspace) {
      updateField((prev) => {
        if (prev.cursor === 0) return prev
        return {
          chars: [...prev.chars.slice(0, prev.cursor - 1), ...prev.chars.slice(prev.cursor)],
          cursor: prev.cursor - 1,
        }
      })
      return
    }
    if (key.delete) {
      updateField((prev) => {
        if (prev.cursor >= prev.chars.length) return prev
        return {
          chars: [...prev.chars.slice(0, prev.cursor), ...prev.chars.slice(prev.cursor + 1)],
          cursor: prev.cursor,
        }
      })
      return
    }
    if (key.ctrl || key.meta || key.tab) return

    if (input) {
      const inserted = Array.from(input.replace(/[\r\n]+/g, ''))
      if (inserted.length === 0) return
      updateField((prev) => ({
        chars: [
          ...prev.chars.slice(0, prev.cursor),
          ...inserted,
          ...prev.chars.slice(prev.cursor),
        ],
        cursor: prev.cursor + inserted.length,
      }))
    }
  })

  const displayChars = options.mask ? field.chars.map(() => '*') : field.chars
  const before = displayChars.slice(0, field.cursor).join('')
  const atCursor = displayChars[field.cursor] ?? ' '
  const after = displayChars.slice(field.cursor + 1).join('')
  const hintParts: string[] = []
  if (options.defaultValue) hintParts.push(`默认: ${options.defaultValue}`)
  if (options.required) hintParts.push('必填，留空回车或 Esc 取消')
  else hintParts.push('Enter 确认 · Esc 取消')

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text color="yellowBright" bold>
        ? {options.label}
      </Text>
      <Box marginTop={0}>
        <Text color="cyanBright" bold>› </Text>
        {displayChars.length === 0 && options.placeholder ? (
          <Text>
            <Text inverse> </Text>
            <Text dimColor>{options.placeholder}</Text>
          </Text>
        ) : (
          <Text>
            {before}
            <Text inverse>{atCursor}</Text>
            {after}
          </Text>
        )}
      </Box>
      <Text dimColor>{hintParts.join(' · ')}</Text>
    </Box>
  )
}

function SelectPromptView({
  options,
  resolve,
}: {
  options: SelectOptions<string>
  resolve: (value: string | null) => void
}) {
  const indexRef = useRef(0)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const items = options.options

  useInput((input, key) => {
    if (key.eventType === 'release') return

    if (key.escape || (key.ctrl && input === 'c')) {
      resolve(null)
      return
    }

    if (items.length === 0) return

    if (key.upArrow) {
      const next = (indexRef.current - 1 + items.length) % items.length
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.downArrow) {
      const next = (indexRef.current + 1) % items.length
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.return) {
      resolve(items[indexRef.current].value)
    }
  })

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text color="yellowBright" bold>
        ? {options.label}
      </Text>
      {items.map((opt, idx) => {
        const active = idx === selectedIndex
        return (
          <Box key={opt.value} gap={1}>
            <Text color={active ? 'cyanBright' : undefined} bold={active}>
              {active ? '❯' : ' '} {opt.label}
            </Text>
            {opt.hint ? <Text dimColor>({opt.hint})</Text> : null}
          </Box>
        )
      })}
      <Text dimColor>↑↓ 选择 · Enter 确认 · Esc 取消</Text>
    </Box>
  )
}

function ConfirmPromptView({
  options,
  resolve,
}: {
  options: ConfirmOptions
  resolve: (value: boolean | null) => void
}) {
  const defaultYes = options.defaultValue ?? true

  useInput((input, key) => {
    if (key.eventType === 'release') return

    if (key.escape || (key.ctrl && input === 'c')) {
      resolve(null)
      return
    }
    if (key.return) {
      resolve(defaultYes)
      return
    }
    const lower = input.toLowerCase()
    if (lower === 'y') {
      resolve(true)
    } else if (lower === 'n') {
      resolve(false)
    }
  })

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text color="yellowBright" bold>
        ? {options.label} <Text color="white">{defaultYes ? '(Y/n)' : '(y/N)'}</Text>
      </Text>
      <Text dimColor>按 Y / N 选择 · Enter 使用默认值 · Esc 取消</Text>
    </Box>
  )
}

/**
 * 承接 CommandUI 挂起的异步交互请求（prompt / select / confirm）。
 * 每次交互使用独立 key 挂载，确保连续调用多次 prompt 时状态完全隔离。
 */
export function PromptOverlay({ interaction }: { interaction: PendingInteraction }) {
  switch (interaction.kind) {
    case 'prompt':
      return (
        <TextPromptView
          key={interaction.id}
          options={interaction.options}
          resolve={interaction.resolve}
        />
      )
    case 'select':
      return (
        <SelectPromptView
          key={interaction.id}
          options={interaction.options}
          resolve={interaction.resolve}
        />
      )
    case 'confirm':
      return (
        <ConfirmPromptView
          key={interaction.id}
          options={interaction.options}
          resolve={interaction.resolve}
        />
      )
  }
}
