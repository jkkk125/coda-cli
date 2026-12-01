import { Fragment, useCallback, useMemo, useRef, useState } from 'react'
import { Box, Text, useInput, usePaste, useWindowSize, type TextProps } from 'ink'
import type {
  ConfirmOptions,
  PromptOptions,
  SelectOption,
  SelectOptions,
} from '../../commands/types.ts'
import type { PendingInteraction } from '../types.ts'

type FieldState = {
  chars: string[]
  cursor: number
}

function getBadgeColor(badge: string): TextProps['color'] {
  if (badge === '当前') return 'greenBright'
  if (badge === '已配置' || badge === '已添加') return 'cyan'
  if (badge.includes('环境变量')) return 'green'
  if (badge === '推荐') return 'magentaBright'
  if (badge === '在线') return 'blueBright'
  return 'yellow'
}

function filterSelectOptions(
  items: SelectOption<string>[],
  query: string,
): SelectOption<string>[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return items

  return items.filter((opt) => {
    const haystack = [
      opt.label,
      opt.value,
      opt.hint ?? '',
      opt.badge ?? '',
      opt.group ?? '',
      opt.keywords ?? '',
    ]
      .join(' ')
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // 同步更新 ref + state，避免同一 tick 内连续按键（如 "deepseek\r" 连发）读到旧闭包状态
  const updateField = useCallback((updater: (prev: FieldState) => FieldState) => {
    const next = updater(fieldRef.current)
    fieldRef.current = next
    setField(next)
    setErrorMsg(null)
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
        setErrorMsg('该项不能为空，请输入内容（按 Esc 取消）')
        return
      }
      if (options.validate) {
        const err = options.validate(value)
        if (err) {
          setErrorMsg(err)
          return
        }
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
  if (options.defaultValue) hintParts.push(`直接回车使用默认: ${options.defaultValue}`)
  if (options.required) hintParts.push('必填 · Enter 确认 · Esc 取消')
  else hintParts.push('Enter 确认 · Esc 取消')

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={errorMsg ? 'red' : 'yellow'} paddingX={1}>
      {options.subtitle ? <Text dimColor>{options.subtitle}</Text> : null}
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
      {errorMsg ? <Text color="redBright">! {errorMsg}</Text> : null}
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
  const { rows } = useWindowSize()
  const items = options.options
  const searchable = options.searchable ?? items.length > 7

  const initialIdx = useMemo(() => {
    if (!options.initialValue) return 0
    const found = items.findIndex((opt) => opt.value === options.initialValue)
    return found >= 0 ? found : 0
  }, [items, options.initialValue])

  const queryRef = useRef('')
  const [query, setQuery] = useState('')
  const indexRef = useRef(initialIdx)
  const [selectedIndex, setSelectedIndex] = useState(initialIdx)

  const filtered = useMemo(() => filterSelectOptions(items, query), [items, query])
  const filteredRef = useRef(filtered)
  filteredRef.current = filtered

  // 预留标题、搜索框、分组标题、状态栏和边框高度，避免小窗口溢出
  const maxVisible = Math.max(4, Math.min(options.maxVisible ?? 10, Math.max(4, rows - 12)))

  const updateQuery = useCallback((nextQuery: string) => {
    queryRef.current = nextQuery
    setQuery(nextQuery)
    const nextFiltered = filterSelectOptions(items, nextQuery)
    filteredRef.current = nextFiltered
    indexRef.current = 0
    setSelectedIndex(0)
  }, [items])

  usePaste((pasted) => {
    if (!searchable) return
    const singleLine = pasted.replace(/[\r\n]+/g, '')
    if (!singleLine) return
    updateQuery(queryRef.current + singleLine)
  })

  useInput((input, key) => {
    if (key.eventType === 'release') return

    if (key.ctrl && input === 'c') {
      resolve(null)
      return
    }

    if (key.escape) {
      if (searchable && queryRef.current.length > 0) {
        updateQuery('')
        return
      }
      resolve(null)
      return
    }

    const currentItems = filteredRef.current

    if (key.upArrow) {
      if (currentItems.length === 0) return
      const next = (indexRef.current - 1 + currentItems.length) % currentItems.length
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.downArrow) {
      if (currentItems.length === 0) return
      const next = (indexRef.current + 1) % currentItems.length
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.pageUp) {
      if (currentItems.length === 0) return
      const next = Math.max(0, indexRef.current - maxVisible)
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.pageDown) {
      if (currentItems.length === 0) return
      const next = Math.min(currentItems.length - 1, indexRef.current + maxVisible)
      indexRef.current = next
      setSelectedIndex(next)
      return
    }
    if (key.return) {
      if (currentItems.length === 0) return
      const picked = currentItems[Math.min(indexRef.current, currentItems.length - 1)]
      if (picked) resolve(picked.value)
      return
    }

    if (!searchable) return

    if (key.ctrl && input === 'u') {
      if (queryRef.current.length > 0) updateQuery('')
      return
    }
    if (key.backspace) {
      const chars = Array.from(queryRef.current)
      if (chars.length === 0) return
      chars.pop()
      updateQuery(chars.join(''))
      return
    }
    if (key.ctrl || key.meta || key.tab || key.leftArrow || key.rightArrow || key.delete) return

    if (input) {
      const cleaned = input.replace(/[\r\n]+/g, '')
      if (cleaned) updateQuery(queryRef.current + cleaned)
    }
  })

  const safeSelectedIndex = filtered.length === 0
    ? 0
    : Math.min(selectedIndex, filtered.length - 1)

  const windowStart = filtered.length <= maxVisible
    ? 0
    : Math.max(
        0,
        Math.min(
          safeSelectedIndex - Math.floor(maxVisible / 2),
          filtered.length - maxVisible,
        ),
      )
  const windowEnd = Math.min(filtered.length, windowStart + maxVisible)
  const visibleItems = filtered.slice(windowStart, windowEnd)
  const hiddenAbove = windowStart
  const hiddenBelow = filtered.length - windowEnd

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      {options.subtitle ? <Text dimColor>{options.subtitle}</Text> : null}
      <Text color="yellowBright" bold>
        ? {options.label}
      </Text>

      {searchable ? (
        <Box marginBottom={0}>
          <Text color="cyanBright">⌕ </Text>
          {query ? (
            <Text>
              {query}
              <Text inverse> </Text>
              <Text dimColor> ({filtered.length}/{items.length})</Text>
            </Text>
          ) : (
            <Text dimColor>
              {options.searchPlaceholder ?? `输入关键字过滤（共 ${items.length} 项）...`}
            </Text>
          )}
        </Box>
      ) : null}

      {hiddenAbove > 0 ? <Text dimColor>  ↑ 还有 {hiddenAbove} 项</Text> : null}

      {visibleItems.length === 0 ? (
        <Text color="yellow">  {options.emptyText ?? '没有匹配项，按 Backspace 或 Esc 清空过滤'}</Text>
      ) : (
        visibleItems.map((opt, idx) => {
          const actualIdx = windowStart + idx
          const active = actualIdx === safeSelectedIndex
          const prevGroup = idx > 0 ? visibleItems[idx - 1].group : undefined
          const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup)

          return (
            <Fragment key={opt.value}>
              {showGroupHeader ? (
                <Text dimColor>{`── ${opt.group} ──`}</Text>
              ) : null}
              <Box gap={1} flexWrap="nowrap" overflow="hidden">
                <Text color={active ? 'cyanBright' : undefined} bold={active} wrap="truncate-end">
                  {active ? '❯' : ' '} {opt.label}
                </Text>
                {opt.badge ? (
                  <Text color={getBadgeColor(opt.badge)} bold={opt.badge === '当前'}>
                    [{opt.badge}]
                  </Text>
                ) : null}
                {opt.hint ? <Text dimColor wrap="truncate-end">{opt.hint}</Text> : null}
              </Box>
            </Fragment>
          )
        })
      )}

      {hiddenBelow > 0 ? <Text dimColor>  ↓ 还有 {hiddenBelow} 项</Text> : null}

      <Text dimColor>
        {searchable
          ? `键入过滤 · ↑↓ 选择 · Enter 确认 · Esc ${query ? '清空搜索' : '取消'}`
          : '↑↓ 选择 · Enter 确认 · Esc 取消'}
      </Text>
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
      {options.subtitle ? <Text dimColor>{options.subtitle}</Text> : null}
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
