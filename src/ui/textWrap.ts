/**
 * 终端等宽显示宽度估算与折行工具（零外部依赖）。
 * 在主屏幕（Primary Screen）下，详情覆层必须按“视觉行”而非“逻辑行”分页滚动，
 * 否则一条超长中文/代码行自动折成多行后会把动态区撑破终端高度，导致清屏与 scrollback 重影。
 */

/** 判断单个 Unicode 码点在终端中是否占 2 列宽度（东亚全角、CJK、常用 Emoji 等） */
function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 && (
      cp <= 0x115f
      || cp === 0x2329
      || cp === 0x232a
      || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f)
      || (cp >= 0xac00 && cp <= 0xd7a3)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe10 && cp <= 0xfe19)
      || (cp >= 0xfe30 && cp <= 0xfe6f)
      || (cp >= 0xff00 && cp <= 0xff60)
      || (cp >= 0xffe0 && cp <= 0xffe6)
      || (cp >= 0x1f300 && cp <= 0x1faff)
      || (cp >= 0x20000 && cp <= 0x3fffd)
    )
  )
}

/** 粗略判断零宽组合字符（combining marks / ZWJ / 变体选择符） */
function isZeroWidthCodePoint(cp: number): boolean {
  return (
    cp === 0x200d
    || (cp >= 0x0300 && cp <= 0x036f)
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || (cp >= 0xe0100 && cp <= 0xe01ef)
  )
}

export function charDisplayWidth(ch: string): number {
  const cp = ch.codePointAt(0)
  if (cp === undefined || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return 0
  if (isZeroWidthCodePoint(cp)) return 0
  return isWideCodePoint(cp) ? 2 : 1
}

export function stringDisplayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += charDisplayWidth(ch)
  }
  return width
}

/** 将单行文本按最大终端列宽切成若干视觉行 */
export function wrapSingleLine(line: string, maxWidth: number): string[] {
  const limit = Math.max(8, Math.floor(maxWidth))
  const expanded = line.replace(/\t/g, '  ')
  if (expanded.length === 0) return ['']

  const result: string[] = []
  let current = ''
  let currentWidth = 0

  for (const ch of expanded) {
    const w = charDisplayWidth(ch)
    if (currentWidth + w > limit && current.length > 0) {
      result.push(current)
      current = ch
      currentWidth = w
    } else {
      current += ch
      currentWidth += w
    }
  }
  if (current.length > 0 || result.length === 0) {
    result.push(current)
  }
  return result
}

/** 将多行文本按终端列宽切分为可直接切片渲染的视觉行数组 */
export function wrapTextLines(text: string, maxWidth: number): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const logicalLines = normalized.split('\n')
  const visualLines: string[] = []
  for (const line of logicalLines) {
    visualLines.push(...wrapSingleLine(line, maxWidth))
  }
  return visualLines
}
