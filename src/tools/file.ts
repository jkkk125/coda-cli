import pfs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { defineFunctionTool } from './types.ts'
import { resolveWorkspacePath, WORKSPACE_ROOT } from './workspace.ts'

/** 遍历代码库时默认跳过的构建产物与依赖目录 */
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'coverage', '.turbo'])
const MAX_LIST_ENTRIES = 200
const MAX_GREP_MATCHES = 50
const MAX_GREP_FILE_BYTES = 512 * 1024
const MAX_GREP_LINE_CHARS = 200

function toDisplayPath(absPath: string): string {
  const rel = path.relative(WORKSPACE_ROOT, absPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return absPath
  }
  return rel.split(path.sep).join('/')
}

export const readFileTool = defineFunctionTool({
  name: 'read_file',
  description: '读取文件内容。相对路径以项目根目录为基准，也可以传绝对路径读取其他目录的文件',
  concurrencySafe: true,
  parameters: z.object({
    path: z.string().describe('文件路径，相对路径以项目根目录为基准；绝对路径可指向项目外的目录'),
  }),
  execute: async (args) => {
    if (!args.path) {
      return '请提供文件路径'
    }
    const targetPath = resolveWorkspacePath(args.path)
    const stat = await pfs.stat(targetPath).catch(() => null)
    if (!stat) {
      return `${targetPath} 文件不存在`
    }
    if (!stat.isFile()) {
      return `${targetPath} 不是文件，read_file 只能读取文件`
    }
    return pfs.readFile(targetPath, 'utf-8')
  },
})

export const listFilesTool = defineFunctionTool({
  name: 'list_files',
  description: '递归列出指定目录下的文件与子目录（自动跳过 .git、node_modules、dist），用于快速摸清代码结构',
  concurrencySafe: true,
  parameters: z.object({
    path: z.string().nullable().describe('目标目录路径，传 null 表示当前工作区根目录'),
    maxDepth: z.number().nullable().describe('最大递归深度，默认 3，最大 6；传 null 使用默认值'),
  }),
  execute: async (args) => {
    const targetDir = args.path?.trim() ? resolveWorkspacePath(args.path) : WORKSPACE_ROOT
    const stat = await pfs.stat(targetDir).catch(() => null)
    if (!stat) {
      return `目录不存在：${targetDir}`
    }
    if (!stat.isDirectory()) {
      return `${targetDir} 不是目录`
    }

    const maxDepth = Math.min(Math.max(Math.trunc(args.maxDepth ?? 3), 1), 6)
    const lines: string[] = []
    let truncated = false

    const walk = async (dir: string, depth: number) => {
      if (truncated) return
      const entries = await pfs.readdir(dir, { withFileTypes: true }).catch(() => [])
      entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        return a.name.localeCompare(b.name)
      })

      for (const entry of entries) {
        if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue
        const fullPath = path.join(dir, entry.name)
        const display = toDisplayPath(fullPath)

        if (lines.length >= MAX_LIST_ENTRIES) {
          truncated = true
          return
        }

        if (entry.isDirectory()) {
          lines.push(`${display}/`)
          if (depth < maxDepth) {
            await walk(fullPath, depth + 1)
          }
        } else {
          lines.push(display)
        }
      }
    }

    await walk(targetDir, 1)

    if (lines.length === 0) {
      return `${toDisplayPath(targetDir)} 下没有可列出的文件`
    }
    if (truncated) {
      lines.push(`…（已截断，最多展示 ${MAX_LIST_ENTRIES} 项，请传入更具体的子目录）`)
    }
    return lines.join('\n')
  },
})

export const grepFilesTool = defineFunctionTool({
  name: 'grep_files',
  description: '在指定目录或单个文件中按关键词或正则搜索匹配行（自动跳过 .git、node_modules、dist 与二进制文件），返回 `路径:行号: 内容`',
  concurrencySafe: true,
  parameters: z.object({
    pattern: z.string().describe('要搜索的关键词或正则表达式（非空）'),
    path: z.string().nullable().describe('搜索范围（目录或单文件路径），传 null 表示整个工作区根目录'),
    isRegex: z.boolean().nullable().describe('是否按正则表达式解析 pattern，默认 false（忽略大小写的普通子串匹配）'),
  }),
  execute: async (args) => {
    const pattern = args.pattern?.trim() ?? ''
    if (!pattern) {
      return '请提供非空的搜索 pattern'
    }

    let regex: RegExp | null = null
    if (args.isRegex) {
      try {
        regex = new RegExp(pattern, 'i')
      } catch (error) {
        return `正则表达式语法错误：${(error as Error).message}`
      }
    }
    const lowerPattern = pattern.toLowerCase()

    const targetPath = args.path?.trim() ? resolveWorkspacePath(args.path) : WORKSPACE_ROOT
    const stat = await pfs.stat(targetPath).catch(() => null)
    if (!stat) {
      return `路径不存在：${targetPath}`
    }

    const matches: string[] = []
    let truncated = false

    const scanFile = async (filePath: string) => {
      if (truncated) return
      const fstat = await pfs.stat(filePath).catch(() => null)
      if (!fstat || !fstat.isFile() || fstat.size > MAX_GREP_FILE_BYTES) return

      const buf = await pfs.readFile(filePath).catch(() => null)
      if (!buf || buf.includes(0)) return

      const display = toDisplayPath(filePath)
      const text = buf.toString('utf8')
      const lines = text.split(/\r?\n/)

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        const hit = regex ? regex.test(line) : line.toLowerCase().includes(lowerPattern)
        if (!hit) continue

        const trimmed = line.trim()
        const clipped = trimmed.length > MAX_GREP_LINE_CHARS
          ? `${trimmed.slice(0, MAX_GREP_LINE_CHARS)}…`
          : trimmed
        matches.push(`${display}:${i + 1}: ${clipped}`)

        if (matches.length >= MAX_GREP_MATCHES) {
          truncated = true
          return
        }
      }
    }

    const walk = async (dir: string) => {
      if (truncated) return
      const entries = await pfs.readdir(dir, { withFileTypes: true }).catch(() => [])
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (truncated) return
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue
          await walk(path.join(dir, entry.name))
        } else if (entry.isFile()) {
          await scanFile(path.join(dir, entry.name))
        }
      }
    }

    if (stat.isFile()) {
      await scanFile(targetPath)
    } else if (stat.isDirectory()) {
      await walk(targetPath)
    } else {
      return `${targetPath} 不是文件或目录`
    }

    if (matches.length === 0) {
      return `未在 ${toDisplayPath(targetPath)} 中找到匹配 "${pattern}" 的内容`
    }
    if (truncated) {
      matches.push(`…（已截断，仅展示前 ${MAX_GREP_MATCHES} 条命中，请缩小目录或关键词范围）`)
    }
    return matches.join('\n')
  },
})
