import { getSessionInfo, listSessions, loadHistory, type SessionSummary } from '../session.ts'
import type { CommandContext, SelectOption, SlashCommand } from './types.ts'

/** 会话选择器里的“打印完整列表”动作项；真实会话 id 都是 uuid，不会与之撞值 */
const ACTION_PRINT_LIST = '__action:print_session_list__'
const DEFAULT_LIST_LIMIT = 20

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 会话时间的紧凑展示：今天 / 昨天只留时分，跨年才补年份，避免列表里塞满 ISO 时间 */
function formatSessionTime(date: Date): string {
  const now = new Date()
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  if (date.toDateString() === now.toDateString()) return `今天 ${time}`

  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`

  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  return date.getFullYear() === now.getFullYear() ? `${monthDay} ${time}` : `${date.getFullYear()}-${monthDay}`
}

function formatSessionName(session: SessionSummary): string {
  return session.name?.trim() || '（未命名会话）'
}

/** 先校验并加载，成功后才替换 sessionId；失败时当前会话原样保留 */
async function switchSession(targetId: string, ctx: CommandContext): Promise<void> {
  if (targetId === ctx.getSessionId()) {
    ctx.ui.info(`当前已是该会话 sessionId: ${targetId}`)
    return
  }

  try {
    const [sessionInfo, sessionHistory] = await Promise.all([
      getSessionInfo(targetId),
      loadHistory(targetId),
    ])
    ctx.setSessionId(targetId, sessionInfo.name ?? undefined)
    // 先切 sessionId，再让 TUI 用同一份 history 回放对话区（清屏重绘）；不支持时退化为只提示
    ctx.replaySessionHistory?.(targetId, sessionInfo.name ?? null, sessionHistory)
    ctx.ui.info(
      `已切换到会话 sessionId: ${targetId} name: ${sessionInfo.name}，共 ${sessionHistory.length} 条消息`,
    )
  } catch (e) {
    ctx.ui.error(`切换会话失败：${(e as Error).message}`)
  }
}

/** 把带完整 id 的列表打印到对话区（保留在终端 scrollback 里，可用鼠标选中复制） */
async function printSessionList(ctx: CommandContext, limit: number): Promise<void> {
  const { ui } = ctx
  const { sessions, total } = await listSessions({ limit })
  if (sessions.length === 0) {
    ui.info('暂无历史会话，直接提问即可创建新会话。')
    return
  }

  const currentId = ctx.getSessionId()
  const lines: string[] = [
    `历史会话：共 ${total} 个，按最近更新倒序显示 ${sessions.length} 个`,
  ]
  sessions.forEach((session, idx) => {
    const marker = session.id === currentId ? '  ← 当前' : ''
    lines.push(
      `  ${idx + 1}. ${formatSessionName(session)}${marker}`,
      `     id: ${session.id} · 更新于 ${formatSessionTime(session.updated_at)} · ${session.messageCount} 条消息`,
    )
  })
  lines.push('提示：复制上面的 id 后执行 /session <id> 切换，或直接输入 /session 打开选择器。')
  ui.info(lines.join('\n'))
}

/** 无参 /session：交互式会话列表，↑↓ 选择、Enter 直接切换、Esc 取消 */
async function pickSession(ctx: CommandContext): Promise<void> {
  const { ui } = ctx
  const { sessions, total } = await listSessions({ limit: DEFAULT_LIST_LIMIT })
  if (sessions.length === 0) {
    ui.info('暂无历史会话，直接提问即可创建新会话。')
    return
  }

  const currentId = ctx.getSessionId()
  const options: SelectOption<string>[] = sessions.map((session) => ({
    label: formatSessionName(session),
    value: session.id,
    badge: session.id === currentId ? '当前' : undefined,
    hint: `${session.id.slice(0, 8)} · ${formatSessionTime(session.updated_at)} · ${session.messageCount} 条消息`,
    group: '历史会话（最近更新在前）',
    keywords: `${session.id} ${session.name ?? ''}`,
  }))

  options.push({
    label: '≡ 打印完整会话列表（含完整 id，便于复制）',
    value: ACTION_PRINT_LIST,
    hint: '在对话区输出全部 id，可鼠标选中复制后再 /session <id> 切换',
    group: '其他',
    keywords: 'list ls print 列表 打印 复制 id',
  })

  const picked = await ui.select({
    subtitle: `当前会话：${currentId ?? '（尚未创建）'} · 共 ${total} 个会话（显示最近 ${sessions.length} 个）`,
    label: '选择要切换的会话',
    initialValue: currentId,
    searchable: true,
    searchPlaceholder: '输入会话名或 id 关键字过滤...',
    maxVisible: 12,
    options,
  })

  if (!picked) {
    ui.info('已取消切换')
    return
  }

  if (picked === ACTION_PRINT_LIST) {
    await printSessionList(ctx, DEFAULT_LIST_LIMIT)
    return
  }

  await switchSession(picked, ctx)
}

export const sessionCommand: SlashCommand = {
  name: '/session',
  description: '查看会话列表并切换（无参弹出选择器：Enter 切换，/session ls 打印可复制 id）',
  execute: async ({ args }, ctx) => {
    const [sub, countArg] = args

    if (!sub) {
      await pickSession(ctx)
      return
    }

    if (sub === 'ls' || sub === 'list') {
      const limit = countArg ? Number.parseInt(countArg, 10) : DEFAULT_LIST_LIMIT
      if (!Number.isFinite(limit) || limit <= 0) {
        ctx.ui.warn('用法：/session ls [显示条数，默认 20]')
        return
      }
      await printSessionList(ctx, limit)
      return
    }

    await switchSession(sub, ctx)
  },
}
