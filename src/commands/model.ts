import {
  createModel,
  createProvider,
  deleteModel,
  deleteProvider,
  getActiveModelConfig,
  getProviderByName,
  listProviders,
  listProvidersWithModels,
  maskApiKey,
  setActiveModel,
  updateProvider,
} from '../config.ts'
import type { CommandContext, CommandUI, SlashCommand } from './types.ts'

const NEW_PROVIDER_VALUE = '__new_provider__'

function printUsage(ui: CommandUI) {
  ui.info([
    '用法：',
    '  /model                        查看所有供应商与模型（含当前激活项）',
    '  /model use <别名>             切换当前激活模型并立即生效',
    '  /model add                    交互式添加模型（可同时新建供应商）',
    '  /model rm <别名>              删除指定模型',
    '  /model provider               查看所有供应商',
    '  /model provider add           交互式添加供应商',
    '  /model provider edit <名称>   修改供应商的 Base URL 或 API Key',
    '  /model provider rm <名称>     删除供应商及其旗下模型',
  ].join('\n'))
}

function printModelList(ui: CommandUI) {
  const groups = listProvidersWithModels()
  if (groups.length === 0) {
    ui.warn('当前还没有任何供应商和模型配置，请运行 /model add 添加。')
    return
  }

  const lines: string[] = []
  for (const group of groups) {
    lines.push(`${group.name}  (${group.base_url}, key: ${maskApiKey(group.api_key)})`)
    if (group.models.length === 0) {
      lines.push('  （暂无模型）')
      continue
    }
    for (const model of group.models) {
      const marker = model.is_active ? '*' : '-'
      const suffix = model.is_active ? '  [当前]' : ''
      const idPart = model.name === model.model_id ? '' : ` (${model.model_id})`
      lines.push(`  ${marker} ${model.name}${idPart}${suffix}`)
    }
  }

  ui.info(lines.join('\n'))
}

function printProviderList(ui: CommandUI) {
  const groups = listProvidersWithModels()
  if (groups.length === 0) {
    ui.warn('当前还没有任何供应商配置，请运行 /model provider add 或 /model add 添加。')
    return
  }

  const lines = groups.map(
    (g) => `- ${g.name}  (${g.base_url}, key: ${maskApiKey(g.api_key)}, 模型数: ${g.models.length})`,
  )
  ui.info(lines.join('\n'))
}

async function promptNewProvider(
  ui: CommandUI,
): Promise<{ name: string; baseUrl: string; apiKey: string } | null> {
  const name = await ui.prompt({
    label: '供应商名称（如 deepseek / openai）',
    required: true,
  })
  if (!name) {
    ui.warn('已取消操作')
    return null
  }

  const baseUrl = await ui.prompt({
    label: 'Base URL（如 https://api.deepseek.com）',
    required: true,
  })
  if (!baseUrl) {
    ui.warn('已取消操作')
    return null
  }

  const apiKey = await ui.prompt({
    label: 'API Key',
    mask: true,
    required: true,
  })
  if (!apiKey) {
    ui.warn('已取消操作')
    return null
  }

  return { name, baseUrl, apiKey }
}

async function handleAddProvider(ui: CommandUI) {
  const draft = await promptNewProvider(ui)
  if (!draft) return

  const created = createProvider(draft)
  ui.success(`已添加供应商：${created.name} (${created.base_url}, key: ${maskApiKey(created.api_key)})`)
}

async function handleEditProvider(name: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  if (!name) {
    ui.warn('用法：/model provider edit <名称>')
    return
  }

  const existing = getProviderByName(name)
  if (!existing) {
    ui.error(`未找到供应商 "${name}"`)
    return
  }

  ui.info(`正在修改供应商 ${existing.name}（留空直接回车保持原值，按 Esc 取消）：`)
  const baseUrl = await ui.prompt({
    label: 'Base URL',
    defaultValue: existing.base_url,
  })
  if (baseUrl === null) {
    ui.warn('已取消修改')
    return
  }

  const apiKey = await ui.prompt({
    label: `API Key（当前 ${maskApiKey(existing.api_key)}）`,
    mask: true,
  })
  if (apiKey === null) {
    ui.warn('已取消修改')
    return
  }

  if (!baseUrl && !apiKey) {
    ui.warn('未做任何修改')
    return
  }

  const updated = updateProvider(name, {
    baseUrl: baseUrl || undefined,
    apiKey: apiKey || undefined,
  })
  ui.success(`已更新供应商：${updated.name} (${updated.base_url}, key: ${maskApiKey(updated.api_key)})`)

  // 若当前激活模型正好属于该供应商，立即热刷新客户端和工具里的 API Key
  const active = getActiveModelConfig()
  if (active?.providerName === updated.name) {
    await ctx.reloadRuntime()
    ui.info(`当前激活模型 ${active.alias} 已同步应用最新供应商配置`)
  }
}

async function handleRemoveProvider(name: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  if (!name) {
    ui.warn('用法：/model provider rm <名称>')
    return
  }

  const group = listProvidersWithModels().find((g) => g.name === name)
  if (!group) {
    ui.error(`未找到供应商 "${name}"`)
    return
  }

  const confirmed = await ui.confirm({
    label: `确认删除供应商 "${name}" 及其旗下的 ${group.models.length} 个模型？`,
    defaultValue: false,
  })

  if (!confirmed) {
    ui.warn('已取消删除')
    return
  }

  const { hadActiveModel } = deleteProvider(name)
  ui.success(`已删除供应商 "${name}"`)
  if (hadActiveModel) {
    await ctx.reloadRuntime()
    ui.warn('当前激活模型已随供应商一并删除，请使用 /model use <别名> 或 /model add 重新激活模型')
  }
}

async function handleAddModel(ctx: CommandContext) {
  const { ui } = ctx
  const existingProviders = listProviders()

  let selectedProviderId: string | null = null
  let newProviderDraft: { name: string; baseUrl: string; apiKey: string } | null = null

  if (existingProviders.length === 0) {
    ui.info('当前还没有供应商，先填写供应商信息：')
    newProviderDraft = await promptNewProvider(ui)
    if (!newProviderDraft) return
  } else {
    const choice = await ui.select({
      label: '选择所属供应商',
      options: [
        ...existingProviders.map((p) => ({
          label: p.name,
          value: p.id,
          hint: p.base_url,
        })),
        {
          label: '+ 新建供应商',
          value: NEW_PROVIDER_VALUE,
          hint: '手动输入供应商名称、Base URL 与 API Key',
        },
      ],
    })
    if (!choice) {
      ui.warn('已取消操作')
      return
    }
    if (choice === NEW_PROVIDER_VALUE) {
      newProviderDraft = await promptNewProvider(ui)
      if (!newProviderDraft) return
    } else {
      selectedProviderId = choice
    }
  }

  const modelId = await ui.prompt({
    label: 'Model ID（传给 API 的真实模型名，如 deepseek-pro）',
    required: true,
  })
  if (!modelId) {
    ui.warn('已取消操作')
    return
  }

  const aliasInput = await ui.prompt({
    label: '模型别名（用于 /model use 切换）',
    defaultValue: modelId,
  })
  if (aliasInput === null) {
    ui.warn('已取消操作')
    return
  }
  const alias = aliasInput || modelId

  const hasActive = !!getActiveModelConfig()
  let activate = true
  if (hasActive) {
    const confirmed = await ui.confirm({
      label: '是否立即设为当前激活模型？',
      defaultValue: true,
    })
    if (confirmed === null) {
      ui.warn('已取消操作')
      return
    }
    activate = confirmed
  }

  // 所有字段收集完再统一落库，避免中途取消留下空的供应商记录
  const providerId = selectedProviderId ?? createProvider(newProviderDraft!).id
  const created = createModel({
    providerId,
    name: alias,
    modelId,
    activate,
  })

  if (created.is_active) {
    await ctx.reloadRuntime()
    ui.success(`已添加并激活模型：${created.name} (${created.model_id})`)
  } else {
    ui.success(`已添加模型：${created.name} (${created.model_id})`)
  }
}

async function handleUseModel(alias: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  if (!alias) {
    // 无参数时直接弹出模型选择器，方便在 TUI 中一键切换
    const groups = listProvidersWithModels()
    const options = groups.flatMap((group) =>
      group.models.map((m) => ({
        label: m.is_active ? `${m.name} [当前]` : m.name,
        value: m.name,
        hint: `${m.model_id} @ ${group.name}`,
      })),
    )
    if (options.length === 0) {
      ui.warn('当前还没有可切换的模型，请先运行 /model add 添加。')
      return
    }
    const picked = await ui.select({
      label: '选择要激活的模型',
      options,
    })
    if (!picked) {
      ui.warn('已取消切换')
      return
    }
    alias = picked
  }

  const active = setActiveModel(alias)
  await ctx.reloadRuntime()
  ui.success(`已切换当前模型：${active.alias} (${active.modelId} @ ${active.providerName})`)
}

async function handleRemoveModel(alias: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  if (!alias) {
    ui.warn('用法：/model rm <别名>')
    return
  }

  const { deleted, wasActive } = deleteModel(alias)
  ui.success(`已删除模型：${deleted.name} (${deleted.model_id})`)
  if (wasActive) {
    await ctx.reloadRuntime()
    ui.warn('被删除的是当前激活模型，请使用 /model use <别名> 或 /model add 激活其他模型')
  }
}

export const modelCommand: SlashCommand = {
  name: '/model',
  description: '管理供应商与模型配置（add / use / rm / provider）',
  execute: async ({ args }, ctx) => {
    const [sub, arg1, arg2] = args

    try {
      if (!sub) {
        printModelList(ctx.ui)
        return
      }

      switch (sub) {
        case 'list':
        case 'ls':
          printModelList(ctx.ui)
          return

        case 'add':
          await handleAddModel(ctx)
          return

        case 'use':
          await handleUseModel(arg1, ctx)
          return

        case 'rm':
        case 'remove':
          await handleRemoveModel(arg1, ctx)
          return

        case 'provider':
          if (!arg1 || arg1 === 'list' || arg1 === 'ls') {
            printProviderList(ctx.ui)
          } else if (arg1 === 'add') {
            await handleAddProvider(ctx.ui)
          } else if (arg1 === 'edit') {
            await handleEditProvider(arg2, ctx)
          } else if (arg1 === 'rm' || arg1 === 'remove') {
            await handleRemoveProvider(arg2, ctx)
          } else {
            printUsage(ctx.ui)
          }
          return

        case 'help':
        case '-h':
        case '--help':
          printUsage(ctx.ui)
          return

        default:
          ctx.ui.warn(`未知子命令：/model ${sub}`)
          printUsage(ctx.ui)
      }
    } catch (e) {
      ctx.ui.error(`操作失败：${(e as Error).message}`)
    }
  },
}
