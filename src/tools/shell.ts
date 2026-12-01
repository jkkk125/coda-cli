import pfs from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { defineFunctionTool } from './types.ts'
import { WORKSPACE_ROOT } from './workspace.ts'

const IS_WINDOWS = process.platform === 'win32'
const DEFAULT_SHELL_TIMEOUT_MS = 60_000
const MAX_SHELL_TIMEOUT_MS = 300_000
const MAX_SHELL_OUTPUT_CHARS = 20_000
const SHELL_KILL_GRACE_MS = 2_000

/**
 * Windows PowerShell 5.1 默认按系统 OEM 代码页（中文 Windows 为 GBK）输出，
 * 提前把控制台与管道编码统一为无 BOM 的 UTF-8，避免中文文件名或报错信息乱码。
 */
const WINDOWS_UTF8_PREFIX =
  'try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding } catch {}'

type ShellResult = {
  cwd: string
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
  timeoutMs: number
}

/** 相对 cwd 必须落在项目目录内；绝对路径视为用户显式指定，允许指向项目外的其他目录 */
function resolveShellCwd(cwd?: string): string {
  const raw = cwd?.trim()
  if (!raw) return WORKSPACE_ROOT
  if (isAbsolute(raw)) return resolve(raw)
  const target = resolve(WORKSPACE_ROOT, raw)
  const rel = relative(WORKSPACE_ROOT, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(
      `相对工作目录不能指向项目目录之外（${WORKSPACE_ROOT}），如需操作其他目录请传绝对路径，收到：${raw}`,
    )
  }
  return target
}

/** 按运行平台组装 shell 启动参数：Windows 用 powershell.exe，Unix 用 sh -c */
function buildShellSpawnSpec(command: string): { file: string; args: string[] } {
  if (IS_WINDOWS) {
    return {
      file: 'powershell.exe',
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `${WINDOWS_UTF8_PREFIX}\n${command}`,
      ],
    }
  }
  return {
    file: 'sh',
    args: ['-c', command],
  }
}

/** 杀掉以 child 为根的整个子进程树；只 kill 壳进程会留下 build/watch 之类的孙进程 */
function killChildTree(child: ChildProcess) {
  if (child.pid === undefined) return
  if (IS_WINDOWS) {
    // Windows 没有 POSIX 负 PID 进程组语义，用 taskkill /T 递归终止整棵子进程树
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.on('error', () => {
      child.kill()
    })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      child.kill('SIGKILL')
    }
  }
}

async function runShellCommand(
  command: string,
  options: { cwd?: string, timeoutMs?: number } = {},
): Promise<ShellResult> {
  const cwd = resolveShellCwd(options.cwd)
  const cwdStat = await pfs.stat(cwd).catch(() => null)
  if (!cwdStat?.isDirectory()) {
    throw new Error(`工作目录不存在或不是目录：${cwd}`)
  }
  const timeoutMs = Math.min(
    Math.max(Math.trunc(options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS), 1_000),
    MAX_SHELL_TIMEOUT_MS,
  )
  const spec = buildShellSpawnSpec(command)

  return await new Promise<ShellResult>((resolvePromise, rejectPromise) => {
    const child = spawn(spec.file, spec.args, {
      cwd,
      detached: !IS_WINDOWS, // Unix 下自成进程组以便整组杀掉；Windows 保持 false 避免弹出黑框
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], // stdin 置空，交互式命令会直接失败而不是挂住
    })

    let stdout = ''
    let stderr = ''
    let captured = 0
    let truncated = false
    let timedOut = false
    let settled = false
    let timer: NodeJS.Timeout | undefined
    let killTimer: NodeJS.Timeout | undefined

    // stdout/stderr 共享一个字符预算，避免 cat 大文件把上下文撑爆
    const append = (target: 'stdout' | 'stderr', chunk: string) => {
      if (captured >= MAX_SHELL_OUTPUT_CHARS) {
        truncated = true
        return
      }
      const remain = MAX_SHELL_OUTPUT_CHARS - captured
      const text = chunk.length > remain ? chunk.slice(0, remain) : chunk
      if (target === 'stdout') {
        stdout += text
      } else {
        stderr += text
      }
      captured += text.length
      if (text.length < chunk.length) truncated = true
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => append('stdout', chunk))
    child.stderr?.on('data', (chunk: string) => append('stderr', chunk))

    const settle = (exitCode: number | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolvePromise({ cwd, stdout, stderr, exitCode, timedOut, truncated, timeoutMs })
    }

    timer = setTimeout(() => {
      timedOut = true
      killChildTree(child)
      // 万一有孙进程脱离了进程组、close 一直不来，兜底收尾
      killTimer = setTimeout(() => settle(null), SHELL_KILL_GRACE_MS)
    }, timeoutMs)

    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      rejectPromise(error)
    })

    child.on('close', (code) => settle(code))
  })
}

function formatShellResult(result: ShellResult): string {
  const lines: string[] = []
  if (result.timedOut) {
    lines.push(`outcome: 超时（超过 ${result.timeoutMs}ms），命令已连同子进程被强制终止`)
  } else {
    lines.push(`exit_code: ${result.exitCode}`)
  }
  lines.push(`cwd: ${result.cwd}`)
  lines.push('stdout:')
  lines.push(result.stdout.trim() === '' ? '(空)' : result.stdout.trimEnd())
  lines.push('stderr:')
  lines.push(result.stderr.trim() === '' ? '(空)' : result.stderr.trimEnd())
  if (result.truncated) {
    lines.push(`[输出超过 ${MAX_SHELL_OUTPUT_CHARS} 字符，已截断]`)
  }
  return lines.join('\n')
}

const SHELL_TOOL_DESCRIPTION = IS_WINDOWS
  ? [
      '在用户的本地 Windows 项目里执行一条 PowerShell 命令（powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass，UTF-8 输出），返回 stdout、stderr 和退出码。',
      '限制与约定：',
      '- 每条命令都在全新进程里执行，`cd` 不会保留到下一次调用；请用 cwd 参数，或使用绝对路径；注意 Windows PowerShell 5.1 不支持 `&&`，串联命令请用 `;` 或 `if ($?) { ... }`。',
      '- 默认在当前项目目录下执行；要操作项目外的目录，cwd 或命令里请直接写绝对路径。',
      '- 不要执行交互式命令（不带 -m 的 git commit、等待 Read-Host / stdin 的程序），它们会立即失败。',
      '- 读取文件内容优先用 read_file（会校验路径并给出更明确的错误），修改文件用 apply_patch，不要用 shell 重写整份文件。',
      '- 输出上限 20000 字符，超出会被截断；看大文件请配合 Get-Content -TotalCount / -Tail 或 Select-String。',
    ].join('\n')
  : [
      '在用户的本地项目里执行一条 shell 命令（sh -c，非交互），返回 stdout、stderr 和退出码。',
      '限制与约定：',
      '- 每条命令都在全新进程里执行，`cd` 不会保留到下一次调用；请用 cwd 参数，或用绝对路径 / `&&` 串联。',
      '- 默认在当前项目目录下执行；要操作项目外的目录，cwd 或命令里请直接写绝对路径。',
      '- 不要执行交互式命令（vim、less、top、不带 -m 的 git commit、等待 stdin 的程序），它们会立即失败。',
      '- 读取文件内容优先用 read_file（会校验路径并给出更明确的错误），修改文件用 apply_patch，不要用 shell 重写整份文件。',
      '- 输出上限 20000 字符，超出会被截断；看大文件请配合 head / tail / grep。',
    ].join('\n')

const COMMAND_PARAM_DESCRIPTION = IS_WINDOWS
  ? '要执行的完整 PowerShell 命令，例如 `git status --short` 或 `Get-ChildItem src`'
  : '要执行的完整命令，例如 `git status --short` 或 `ls -la src`'

export const runShellTool = defineFunctionTool({
  name: 'run_shell',
  description: SHELL_TOOL_DESCRIPTION,
  parameters: z.object({
    command: z.string().describe(COMMAND_PARAM_DESCRIPTION),
    cwd: z.string().nullable().describe('工作目录。默认用 null（项目根）；相对路径以项目根为基准且不能跳出项目，当前目录写作字符串 "."（带引号），不要写裸的 .；绝对路径可指向项目外'),
    timeout_ms: z.number().nullable().describe('超时毫秒数，默认 60000，最大 300000'),
  }),
  execute: async (args) => {
    const command = args?.command?.trim()
    if (!command) {
      return '请提供要执行的命令'
    }
    try {
      const result = await runShellCommand(command, {
        cwd: args.cwd ?? undefined,
        timeoutMs: args.timeout_ms ?? undefined,
      })
      return formatShellResult(result)
    } catch (error) {
      return `run_shell 执行失败：${(error as Error).message}`
    }
  },
})
