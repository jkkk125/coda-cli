import {
  createModel,
  createProvider,
  deleteModel,
  deleteProvider,
  getActiveModelConfig,
  getModelByName,
  getProviderByName,
  listProviders,
  listProvidersWithModels,
  maskApiKey,
  setActiveModel,
  suggestUniqueModelAlias,
  updateProvider,
  type ProviderWithModels,
} from '../config.ts'
import {
  PROVIDER_PRESETS,
  detectEnvApiKey,
  fetchRemoteModels,
  findProviderPreset,
  getProviderPresetById,
  type ProviderPreset,
} from '../presets.ts'
import type { CommandContext, CommandUI, SelectOption, SlashCommand } from './types.ts'

const ACTION_ADD = '__action:add__'
const ACTION_PROVIDERS = '__action:providers__'
const ACTION_RM_MODEL = '__action:rm_model__'
const ACTION_TEST = '__action:test__'
const ACTION_LIST = '__action:list__'

const PROVIDER_CUSTOM = '__provider:custom__'
const MODEL_FETCH_REMOTE = '__model:fetch_remote__'
const MODEL_MANUAL = '__model:manual__'
const API_KEY_USE_ENV = '__apikey:env__'
const API_KEY_MANUAL = '__apikey:manual__'

const MODEL_ITEM_PREFIX = 'model:'
const EXISTING_PROVIDER_PREFIX = 'existing:'
const PRESET_PROVIDER_PREFIX = 'preset:'

type ProviderDraft = {
  name: string
  baseUrl: string
  apiKey: string
  preset: ProviderPreset | null
}

function formatProviderDisplay(name: string, baseUrl: string): string {
  const preset = findProviderPreset(name, baseUrl)
  if (!preset) return name
  return preset.id === name.toLowerCase() ? preset.label : `${preset.label} (${name})`
}

function validateBaseUrl(raw: string): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Base URL 必须以 http:// 或 https:// 开头'
    }
    return null
  } catch {
    return '请输入合法的 URL（如 https://api.openai.com/v1）'
  }
}

function validateIdentifier(raw: string, label: string): string | null {
  if (!raw) return null
  if (/\s/.test(raw)) {
    return `${label}不能包含空格`
  }
  return null
}

function deriveDefaultAlias(modelId: string, preset: ProviderPreset | null): string {
  const matchedPreset = preset?.models.find((m) => m.id === modelId)
  if (matchedPreset?.defaultAlias) {
    return suggestUniqueModelAlias(matchedPreset.defaultAlias)
  }
  // OpenRouter 等聚合网关的 modelId 通常是 vendor/model，取后半段作为别名更方便 /model use
  const shortId = modelId.includes('/') ? modelId.split('/').pop() ?? modelId : modelId
  return suggestUniqueModelAlias(shortId)
}

function printUsage(ui: CommandUI) {
  ui.info([
    '用法：',
    '  /model                        打开交互式模型中心（切模型 / 接入大厂 / 管理供应商）',
    '  /model add                    通过大厂预设或自定义网关添加模型',
    '  /model use [别名]             切换当前激活模型（省略别名时弹出搜索选择器）',
    '  /model rm [别名]              删除指定模型（省略别名时弹出选择器）',
    '  /model ls                     打印所有已配置供应商与模型清单',
    '  /model presets                查看内置大厂预设清单与环境变量检测状态',
    '  /model test [供应商]          通过 /models 接口测试连通性与响应延迟',
    '  /model provider               打开供应商管理菜单（改 Key / 改 URL / 测连通 / 删除）',
    '  /model provider ls            查看所有已配置供应商',
    '  /model provider add           从大厂预设或自定义网关新增供应商',
    '  /model provider edit [名称]   修改供应商 Base URL 或 API Key',
    '  /model provider rm [名称]     删除供应商及其旗下模型',
  ].join('\n'))
}

function printModelList(ui: CommandUI) {
  const groups = listProvidersWithModels()
  if (groups.length === 0) {
    ui.warn('当前还没有任何供应商和模型配置，请运行 /model 或 /model add 快速接入。')
    return
  }

  const lines: string[] = []
  for (const group of groups) {
    const title = formatProviderDisplay(group.name, group.base_url)
    lines.push(`${title}  (${group.base_url}, key: ${maskApiKey(group.api_key)})`)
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
    ui.warn('当前还没有任何供应商配置，请运行 /model 或 /model provider add 接入。')
    return
  }

  const lines = groups.map((g) => {
    const title = formatProviderDisplay(g.name, g.base_url)
    return `- ${title}  (${g.base_url}, key: ${maskApiKey(g.api_key)}, 模型数: ${g.models.length})`
  })
  ui.info(lines.join('\n'))
}

function printPresetsCatalog(ui: CommandUI) {
  const configured = new Set(listProviders().map((p) => p.name.toLowerCase()))
  const lines = [
    '内置大厂预设（原生支持 OpenAI Responses API）：',
    ...PROVIDER_PRESETS.map((preset) => {
      const statusParts: string[] = []
      if (configured.has(preset.id)) statusParts.push('已配置')
      const env = detectEnvApiKey(preset)
      if (env) statusParts.push(`检测到 ${env.envVar}`)
      const status = statusParts.length > 0 ? ` [${statusParts.join(' · ')}]` : ''
      return `- ${preset.label} (${preset.id})${status}\n  ${preset.baseUrl} · ${preset.description}`
    }),
    '提示：运行 /model add 选择任意厂商即可一键配置，也支持接入任意自定义 OpenAI 兼容网关。',
  ]
  ui.info(lines.join('\n'))
}

/** 收集预设大厂的 API Key（优先探测环境变量提供一键复用） */
async function promptPresetApiKey(
  ui: CommandUI,
  preset: ProviderPreset,
  stepSubtitle: string,
): Promise<string | null> {
  const env = detectEnvApiKey(preset)
  if (env) {
    const choice = await ui.select({
      subtitle: stepSubtitle,
      label: `检测到环境变量 ${env.envVar}，如何配置 ${preset.label} API Key？`,
      searchable: false,
      options: [
        {
          label: `使用环境变量 ${env.envVar}`,
          value: API_KEY_USE_ENV,
          badge: '推荐',
          hint: `key: ${maskApiKey(env.value)}`,
        },
        {
          label: '手动输入其他 API Key',
          value: API_KEY_MANUAL,
          hint: '粘贴新的密钥（掩码显示）',
        },
      ],
    })
    if (!choice) return null
    if (choice === API_KEY_USE_ENV) return env.value
  }

  const noteLine = preset.setupNote ? `${stepSubtitle} · ${preset.setupNote}` : stepSubtitle
  return ui.prompt({
    subtitle: noteLine,
    label: `输入 ${preset.label} 的 API Key`,
    placeholder: preset.envVars[0] ? `或设置环境变量 ${preset.envVars[0]}` : 'sk-...',
    mask: true,
    required: true,
  })
}

/** 收集自定义 OpenAI 兼容网关的完整配置 */
async function promptCustomProvider(
  ui: CommandUI,
  subtitlePrefix: string,
): Promise<ProviderDraft | null> {
  const name = await ui.prompt({
    subtitle: `${subtitlePrefix} · 自定义 OpenAI 兼容网关（需支持 /responses 接口）`,
    label: '供应商名称（如 my-gateway / ollama）',
    required: true,
    validate: (val) => {
      const idErr = validateIdentifier(val, '供应商名称')
      if (idErr) return idErr
      if (getProviderByName(val)) return `供应商 "${val}" 已存在，请换一个名称`
      return null
    },
  })
  if (!name) return null

  const baseUrl = await ui.prompt({
    subtitle: `${subtitlePrefix} · 供应商 ${name}`,
    label: 'Base URL（如 https://example.com/v1）',
    required: true,
    validate: (val) => validateBaseUrl(val),
  })
  if (!baseUrl) return null

  const apiKey = await ui.prompt({
    subtitle: `${subtitlePrefix} · ${name} (${baseUrl})`,
    label: 'API Key',
    mask: true,
    required: true,
  })
  if (!apiKey) return null

  return {
    name,
    baseUrl,
    apiKey,
    preset: findProviderPreset(name, baseUrl),
  }
}

/** 交互选择要新增的供应商（内置大厂预设或自定义网关） */
async function promptNewProviderFromCatalog(
  ui: CommandUI,
  subtitlePrefix: string,
): Promise<ProviderDraft | null> {
  const existingNames = new Set(listProviders().map((p) => p.name.toLowerCase()))
  const options: SelectOption<string>[] = []

  for (const preset of PROVIDER_PRESETS) {
    if (existingNames.has(preset.id)) continue
    const env = detectEnvApiKey(preset)
    options.push({
      label: preset.label,
      value: `${PRESET_PROVIDER_PREFIX}${preset.id}`,
      badge: env ? '检测到环境变量' : undefined,
      hint: `${preset.description}`,
      group: '内置大厂预设（Responses API）',
      keywords: `${preset.id} ${preset.label} ${preset.baseUrl} ${preset.keywords}`,
    })
  }

  options.push({
    label: '+ 自定义 OpenAI 兼容网关',
    value: PROVIDER_CUSTOM,
    hint: '手动输入名称、Base URL 与 API Key（也适用于为同一大厂配置多个账号）',
    group: '自定义',
    keywords: 'custom zidingyi 自定义 代理 网关 中转 ollama vllm',
  })

  const picked = await ui.select({
    subtitle: subtitlePrefix,
    label: '选择要接入的模型供应商',
    searchable: true,
    searchPlaceholder: '输入厂商名称过滤（如 openai / deepseek / 阿里 / 火山 / kimi）...',
    options,
  })
  if (!picked) return null

  if (picked === PROVIDER_CUSTOM) {
    return promptCustomProvider(ui, subtitlePrefix)
  }

  const presetId = picked.slice(PRESET_PROVIDER_PREFIX.length)
  const preset = getProviderPresetById(presetId)
  if (!preset) return null

  const apiKey = await promptPresetApiKey(
    ui,
    preset,
    `${subtitlePrefix} · ${preset.label} (${preset.baseUrl})`,
  )
  if (!apiKey) return null

  return {
    name: preset.id,
    baseUrl: preset.baseUrl,
    apiKey,
    preset,
  }
}

/** 交互挑选供应商（可选从已有供应商中挑，也可以选择接入新大厂） */
async function pickConfiguredProvider(
  ui: CommandUI,
  label: string,
  subtitle?: string,
): Promise<ProviderWithModels | null> {
  const groups = listProvidersWithModels()
  if (groups.length === 0) {
    ui.warn('当前还没有已配置的供应商，请先运行 /model add 接入。')
    return null
  }

  const picked = await ui.select({
    subtitle,
    label,
    searchable: groups.length > 5,
    options: groups.map((g) => {
      const preset = findProviderPreset(g.name, g.base_url)
      return {
        label: formatProviderDisplay(g.name, g.base_url),
        value: g.name,
        hint: `${g.base_url} · key: ${maskApiKey(g.api_key)} · ${g.models.length} 个模型`,
        keywords: `${g.name} ${g.base_url} ${preset?.keywords ?? ''}`,
      }
    }),
  })
  if (!picked) return null
  return groups.find((g) => g.name === picked) ?? null
}

/** 步骤 3：结合内置推荐模型、在线 GET /models 拉取与手动输入三种方式选定 Model ID */
async function pickModelIdForProvider(options: {
  ui: CommandUI
  providerName: string
  baseUrl: string
  apiKey: string
  preset: ProviderPreset | null
  existingModelIds: Set<string>
}): Promise<string | null> {
  const { ui, providerName, baseUrl, apiKey, preset, existingModelIds } = options
  const displayName = formatProviderDisplay(providerName, baseUrl)
  const presetModelById = new Map(preset?.models.map((m) => [m.id, m]) ?? [])

  let remoteModels: string[] | null = null
  let remoteLatencyMs = 0

  while (true) {
    const selectOptions: SelectOption<string>[] = []

    if (remoteModels && remoteModels.length > 0) {
      const remoteSet = new Set(remoteModels)
      // 优先置顶既在推荐列表又在远端列表的模型
      for (const rec of preset?.models ?? []) {
        if (!remoteSet.has(rec.id)) continue
        selectOptions.push({
          label: rec.id,
          value: `id:${rec.id}`,
          badge: existingModelIds.has(rec.id) ? '已添加' : '推荐',
          hint: rec.description,
          group: '推荐模型',
          keywords: `${rec.id} ${rec.description}`,
        })
      }

      for (const remoteId of remoteModels) {
        if (presetModelById.has(remoteId)) continue
        selectOptions.push({
          label: remoteId,
          value: `id:${remoteId}`,
          badge: existingModelIds.has(remoteId) ? '已添加' : '在线',
          group: `在线可用模型 (${remoteModels.length})`,
          keywords: remoteId,
        })
      }

      selectOptions.push({
        label: '✎ 手动输入 Model ID',
        value: MODEL_MANUAL,
        hint: '直接填写列表中未显示的模型名或接入点 ID',
        group: '其他',
        keywords: 'manual custom 手动 输入',
      })

      const choice = await ui.select({
        subtitle: `步骤 3/3 · ${displayName} · 已拉取 ${remoteModels.length} 个在线模型 (${remoteLatencyMs}ms)`,
        label: '搜索并选择要添加的模型',
        searchable: true,
        searchPlaceholder: '输入模型关键词过滤（如 gpt / claude / qwen / deepseek / gemini）...',
        maxVisible: 12,
        options: selectOptions,
      })

      if (!choice) return null
      if (choice === MODEL_MANUAL) {
        return promptManualModelId(ui, displayName, preset)
      }
      return choice.slice('id:'.length)
    }

    // 尚未拉取远端列表时：展示推荐模型 + 在线拉取入口 + 手动输入入口
    for (const rec of preset?.models ?? []) {
      selectOptions.push({
        label: rec.id,
        value: `id:${rec.id}`,
        badge: existingModelIds.has(rec.id) ? '已添加' : '推荐',
        hint: rec.description,
        group: '推荐模型',
        keywords: `${rec.id} ${rec.description}`,
      })
    }

    selectOptions.push({
      label: '↻ 在线拉取可用模型列表 (GET /models)',
      value: MODEL_FETCH_REMOTE,
      badge: preset ? undefined : '推荐',
      hint: `实时请求 ${baseUrl}/models 并支持关键字搜索`,
      group: '更多来源',
      keywords: 'fetch remote list online 拉取 在线 models',
    })

    selectOptions.push({
      label: '✎ 手动输入 Model ID',
      value: MODEL_MANUAL,
      hint: preset?.setupNote ?? '直接输入任意模型标识（如新发布版本或接入点 ID）',
      group: '更多来源',
      keywords: 'manual custom 手动 输入',
    })

    const choice = await ui.select({
      subtitle: `步骤 3/3 · ${displayName} (${baseUrl})`,
      label: '选择推荐模型，或在线拉取 / 手动输入 Model ID',
      searchable: selectOptions.length > 6,
      searchPlaceholder: '输入模型关键词过滤...',
      options: selectOptions,
    })

    if (!choice) return null

    if (choice === MODEL_MANUAL) {
      return promptManualModelId(ui, displayName, preset)
    }

    if (choice === MODEL_FETCH_REMOTE) {
      ui.setStatus?.(`正在从 ${displayName} 拉取可用模型列表...`)
      try {
        const res = await fetchRemoteModels(baseUrl, apiKey)
        remoteModels = res.models
        remoteLatencyMs = res.latencyMs
        if (remoteModels.length === 0) {
          ui.warn(`${displayName} 的 /models 返回了空列表，请从推荐项选择或手动输入 Model ID。`)
          remoteModels = null
        }
      } catch (err) {
        ui.warn(`拉取 ${displayName} 模型列表失败：${(err as Error).message}（请检查 API Key 或改为手动输入）`)
        remoteModels = null
      } finally {
        ui.setStatus?.(null)
      }
      continue
    }

    return choice.slice('id:'.length)
  }
}

async function promptManualModelId(
  ui: CommandUI,
  displayName: string,
  preset: ProviderPreset | null,
): Promise<string | null> {
  const sample = preset?.models[0]?.id ?? 'gpt-6.2-sol'
  const subtitle = preset?.setupNote
    ? `步骤 3/3 · ${displayName} · ${preset.setupNote}`
    : `步骤 3/3 · ${displayName}`

  return ui.prompt({
    subtitle,
    label: `输入 Model ID（如 ${sample}）`,
    placeholder: sample,
    required: true,
    validate: (val) => validateIdentifier(val, 'Model ID'),
  })
}

async function handleAddProvider(ui: CommandUI) {
  const draft = await promptNewProviderFromCatalog(ui, '新增模型供应商')
  if (!draft) {
    ui.warn('已取消操作')
    return
  }

  const created = createProvider({
    name: draft.name,
    baseUrl: draft.baseUrl,
    apiKey: draft.apiKey,
  })
  const title = formatProviderDisplay(created.name, created.base_url)
  ui.success(`已添加供应商：${title} (${created.base_url}, key: ${maskApiKey(created.api_key)})`)
}

async function handleEditProvider(name: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  let targetName = name
  if (!targetName) {
    const picked = await pickConfiguredProvider(ui, '选择要修改的供应商')
    if (!picked) return
    targetName = picked.name
  }

  const existing = getProviderByName(targetName)
  if (!existing) {
    ui.error(`未找到供应商 "${targetName}"`)
    return
  }

  const preset = findProviderPreset(existing.name, existing.base_url)
  const title = formatProviderDisplay(existing.name, existing.base_url)
  const env = preset ? detectEnvApiKey(preset) : null

  const baseUrl = await ui.prompt({
    subtitle: `修改供应商 ${title}（直接回车保持原值，按 Esc 取消）`,
    label: 'Base URL',
    defaultValue: existing.base_url,
    validate: (val) => (val ? validateBaseUrl(val) : null),
  })
  if (baseUrl === null) {
    ui.warn('已取消修改')
    return
  }

  let nextApiKey: string | undefined
  if (env) {
    const keyMode = await ui.select({
      subtitle: `修改供应商 ${title} · 当前 key: ${maskApiKey(existing.api_key)}`,
      label: '如何更新 API Key？',
      searchable: false,
      options: [
        { label: '保持当前 API Key 不变', value: 'keep', hint: maskApiKey(existing.api_key) },
        {
          label: `导入环境变量 ${env.envVar}`,
          value: 'env',
          badge: '检测到环境变量',
          hint: maskApiKey(env.value),
        },
        { label: '手动输入新的 API Key', value: 'manual' },
      ],
    })
    if (!keyMode) {
      ui.warn('已取消修改')
      return
    }
    if (keyMode === 'env') {
      nextApiKey = env.value
    } else if (keyMode === 'manual') {
      const entered = await ui.prompt({
        subtitle: `修改供应商 ${title}`,
        label: '输入新的 API Key',
        mask: true,
        required: true,
      })
      if (!entered) {
        ui.warn('已取消修改')
        return
      }
      nextApiKey = entered
    }
  } else {
    const apiKeyInput = await ui.prompt({
      subtitle: `修改供应商 ${title}（直接回车保持原值，按 Esc 取消）`,
      label: `API Key（当前 ${maskApiKey(existing.api_key)}）`,
      mask: true,
    })
    if (apiKeyInput === null) {
      ui.warn('已取消修改')
      return
    }
    nextApiKey = apiKeyInput || undefined
  }

  if (!baseUrl && !nextApiKey) {
    ui.warn('未做任何修改')
    return
  }

  const updated = updateProvider(targetName, {
    baseUrl: baseUrl || undefined,
    apiKey: nextApiKey,
  })
  ui.success(
    `已更新供应商：${formatProviderDisplay(updated.name, updated.base_url)} (${updated.base_url}, key: ${maskApiKey(updated.api_key)})`,
  )

  const active = getActiveModelConfig()
  if (active?.providerName === updated.name) {
    await ctx.reloadRuntime()
    ui.info(`当前激活模型 ${active.alias} 已同步应用最新供应商配置`)
  }
}

async function handleRemoveProvider(name: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  let targetGroup: ProviderWithModels | null = null

  if (!name) {
    targetGroup = await pickConfiguredProvider(ui, '选择要删除的供应商')
    if (!targetGroup) return
  } else {
    targetGroup = listProvidersWithModels().find((g) => g.name === name) ?? null
    if (!targetGroup) {
      ui.error(`未找到供应商 "${name}"`)
      return
    }
  }

  const title = formatProviderDisplay(targetGroup.name, targetGroup.base_url)
  const confirmed = await ui.confirm({
    subtitle: `${targetGroup.base_url} · 旗下包含 ${targetGroup.models.length} 个模型`,
    label: `确认删除供应商 "${title}" 及其旗下全部模型？`,
    defaultValue: false,
  })

  if (!confirmed) {
    ui.warn('已取消删除')
    return
  }

  const { hadActiveModel } = deleteProvider(targetGroup.name)
  ui.success(`已删除供应商 "${title}"`)
  if (hadActiveModel) {
    await ctx.reloadRuntime()
    ui.warn('当前激活模型已随供应商一并删除，请运行 /model 重新激活或接入模型')
  }
}

async function handleTestConnection(providerName: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  let target = providerName ? getProviderByName(providerName) : null
  let activeModelId: string | null = null

  if (providerName && !target) {
    ui.error(`未找到供应商 "${providerName}"`)
    return
  }

  if (!target) {
    const active = getActiveModelConfig()
    if (active) {
      target = getProviderByName(active.providerName)
      activeModelId = active.modelId
    } else {
      const picked = await pickConfiguredProvider(ui, '选择要测试连通性的供应商')
      if (!picked) return
      target = picked
    }
  }

  if (!target) {
    ui.warn('当前没有可测试的供应商配置，请先运行 /model 接入。')
    return
  }

  const title = formatProviderDisplay(target.name, target.base_url)
  ui.setStatus?.(`正在测试 ${title} 连通性...`)
  try {
    const { models, latencyMs } = await fetchRemoteModels(target.base_url, target.api_key)
    ui.success(`连通正常：${title}（${latencyMs}ms，/models 返回 ${models.length} 个可用模型）`)
    if (activeModelId && models.length > 0 && !models.includes(activeModelId)) {
      ui.warn(
        `提示：当前激活模型 ID "${activeModelId}" 未出现在 /models 列表中（部分网关别名或接入点 ID 不在列表内，若对话正常可忽略）。`,
      )
    }
  } catch (err) {
    ui.error(`连通失败（${title} · ${target.base_url}）：${(err as Error).message}`)
  } finally {
    ui.setStatus?.(null)
  }
}

async function handleManageProviders(ctx: CommandContext) {
  const { ui } = ctx
  const groups = listProvidersWithModels()

  if (groups.length === 0) {
    await handleAddProvider(ui)
    return
  }

  const options: SelectOption<string>[] = [
    ...groups.map((g) => {
      const preset = findProviderPreset(g.name, g.base_url)
      return {
        label: formatProviderDisplay(g.name, g.base_url),
        value: `${EXISTING_PROVIDER_PREFIX}${g.name}`,
        badge: `${g.models.length} 模型`,
        hint: `${g.base_url} · key: ${maskApiKey(g.api_key)}`,
        group: '已配置供应商',
        keywords: `${g.name} ${g.base_url} ${preset?.keywords ?? ''}`,
      }
    }),
    {
      label: '+ 接入新大厂 / 添加自定义供应商',
      value: ACTION_ADD,
      hint: '从 8 个内置大厂预设或自定义网关新增',
      group: '操作',
    },
  ]

  const picked = await ui.select({
    subtitle: '供应商管理',
    label: '选择要管理的供应商',
    searchable: groups.length > 5,
    options,
  })
  if (!picked) return

  if (picked === ACTION_ADD) {
    await handleAddProvider(ui)
    return
  }

  const providerName = picked.slice(EXISTING_PROVIDER_PREFIX.length)
  const group = groups.find((g) => g.name === providerName)
  if (!group) return

  const title = formatProviderDisplay(group.name, group.base_url)
  const action = await ui.select({
    subtitle: `${title} · ${group.base_url} · key: ${maskApiKey(group.api_key)}`,
    label: `对 ${title} 执行什么操作？`,
    searchable: false,
    options: [
      { label: '+ 为该供应商添加模型', value: 'add_model', hint: '从推荐模型或 /models 拉取添加' },
      { label: '✎ 修改 API Key / Base URL', value: 'edit', hint: '支持切换区域端点或更新密钥' },
      { label: '⚡ 测试连通性 (GET /models)', value: 'test', hint: '校验 Key 有效性与网络延迟' },
      {
        label: '✕ 删除该供应商',
        value: 'rm',
        hint: `同时移除其旗下 ${group.models.length} 个模型`,
      },
    ],
  })

  if (!action) return
  if (action === 'add_model') {
    await handleAddModel(ctx, group.name)
  } else if (action === 'edit') {
    await handleEditProvider(group.name, ctx)
  } else if (action === 'test') {
    await handleTestConnection(group.name, ctx)
  } else if (action === 'rm') {
    await handleRemoveProvider(group.name, ctx)
  }
}

async function handleAddModel(ctx: CommandContext, preselectedProviderName?: string) {
  const { ui } = ctx
  const existingGroups = listProvidersWithModels()

  let selectedGroup: ProviderWithModels | null = null
  let newProviderDraft: ProviderDraft | null = null

  if (preselectedProviderName) {
    selectedGroup = existingGroups.find((g) => g.name === preselectedProviderName) ?? null
    if (!selectedGroup) {
      ui.error(`未找到供应商 "${preselectedProviderName}"`)
      return
    }
  } else {
    const existingNames = new Set(existingGroups.map((g) => g.name.toLowerCase()))
    const options: SelectOption<string>[] = []

    for (const group of existingGroups) {
      const preset = findProviderPreset(group.name, group.base_url)
      options.push({
        label: formatProviderDisplay(group.name, group.base_url),
        value: `${EXISTING_PROVIDER_PREFIX}${group.name}`,
        badge: '已配置',
        hint: `${group.base_url} · ${group.models.length} 个模型`,
        group: '已配置供应商',
        keywords: `${group.name} ${group.base_url} ${preset?.keywords ?? ''}`,
      })
    }

    for (const preset of PROVIDER_PRESETS) {
      if (existingNames.has(preset.id)) continue
      const env = detectEnvApiKey(preset)
      options.push({
        label: preset.label,
        value: `${PRESET_PROVIDER_PREFIX}${preset.id}`,
        badge: env ? '检测到环境变量' : undefined,
        hint: preset.description,
        group: '内置大厂预设（Responses API）',
        keywords: `${preset.id} ${preset.label} ${preset.baseUrl} ${preset.keywords}`,
      })
    }

    options.push({
      label: '+ 自定义 OpenAI 兼容网关',
      value: PROVIDER_CUSTOM,
      hint: '手动输入名称、Base URL 与 API Key（需支持 Responses API）',
      group: '自定义',
      keywords: 'custom zidingyi 自定义 代理 网关 中转 ollama vllm',
    })

    const choice = await ui.select({
      subtitle: '步骤 1/3 · 选择已配置供应商或直接接入大厂',
      label: '选择模型所属供应商',
      searchable: true,
      searchPlaceholder: '输入厂商关键词过滤（如 openai / deepseek / openrouter / 阿里 / 火山 / kimi）...',
      options,
    })

    if (!choice) {
      ui.warn('已取消操作')
      return
    }

    if (choice.startsWith(EXISTING_PROVIDER_PREFIX)) {
      const name = choice.slice(EXISTING_PROVIDER_PREFIX.length)
      selectedGroup = existingGroups.find((g) => g.name === name) ?? null
      if (!selectedGroup) return
    } else if (choice === PROVIDER_CUSTOM) {
      newProviderDraft = await promptCustomProvider(ui, '步骤 2/3')
      if (!newProviderDraft) {
        ui.warn('已取消操作')
        return
      }
    } else if (choice.startsWith(PRESET_PROVIDER_PREFIX)) {
      const presetId = choice.slice(PRESET_PROVIDER_PREFIX.length)
      const preset = getProviderPresetById(presetId)
      if (!preset) return

      const apiKey = await promptPresetApiKey(
        ui,
        preset,
        `步骤 2/3 · ${preset.label} (${preset.baseUrl})`,
      )
      if (!apiKey) {
        ui.warn('已取消操作')
        return
      }
      newProviderDraft = {
        name: preset.id,
        baseUrl: preset.baseUrl,
        apiKey,
        preset,
      }
    }
  }

  const providerName = selectedGroup ? selectedGroup.name : newProviderDraft!.name
  const baseUrl = selectedGroup ? selectedGroup.base_url : newProviderDraft!.baseUrl
  const apiKey = selectedGroup ? selectedGroup.api_key : newProviderDraft!.apiKey
  const preset = selectedGroup
    ? findProviderPreset(selectedGroup.name, selectedGroup.base_url)
    : newProviderDraft!.preset
  const existingModelIds = new Set(selectedGroup?.models.map((m) => m.model_id) ?? [])

  const modelId = await pickModelIdForProvider({
    ui,
    providerName,
    baseUrl,
    apiKey,
    preset,
    existingModelIds,
  })
  if (!modelId) {
    ui.warn('已取消操作')
    return
  }

  const suggestedAlias = deriveDefaultAlias(modelId, preset)
  const aliasInput = await ui.prompt({
    subtitle: `最后一步 · ${formatProviderDisplay(providerName, baseUrl)} · ${modelId}`,
    label: '模型别名（用于 /model use 快速切换）',
    defaultValue: suggestedAlias,
    validate: (val) => {
      if (!val) return null
      const idErr = validateIdentifier(val, '模型别名')
      if (idErr) return idErr
      if (getModelByName(val)) return `模型别名 "${val}" 已存在，请换一个别名`
      return null
    },
  })
  if (aliasInput === null) {
    ui.warn('已取消操作')
    return
  }
  const alias = aliasInput || suggestedAlias

  const hasActive = !!getActiveModelConfig()
  let activate = true
  if (hasActive) {
    const confirmed = await ui.confirm({
      subtitle: `${alias} (${modelId} @ ${providerName})`,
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
  const providerId = selectedGroup
    ? selectedGroup.id
    : createProvider({
        name: newProviderDraft!.name,
        baseUrl: newProviderDraft!.baseUrl,
        apiKey: newProviderDraft!.apiKey,
      }).id

  const created = createModel({
    providerId,
    name: alias,
    modelId,
    activate,
  })

  if (created.is_active) {
    await ctx.reloadRuntime()
    ui.success(`已添加并激活模型：${created.name} (${created.model_id} @ ${providerName})`)
  } else {
    ui.success(`已添加模型：${created.name} (${created.model_id} @ ${providerName})`)
  }
}

async function handleUseModel(alias: string | undefined, ctx: CommandContext) {
  const { ui } = ctx
  if (!alias) {
    const groups = listProvidersWithModels()
    const active = getActiveModelConfig()
    const options = groups.flatMap((group) => {
      const preset = findProviderPreset(group.name, group.base_url)
      return group.models.map((m) => ({
        label: m.name,
        value: m.name,
        badge: m.is_active ? '当前' : undefined,
        hint: `${m.model_id} @ ${group.name}`,
        group: formatProviderDisplay(group.name, group.base_url),
        keywords: `${m.name} ${m.model_id} ${group.name} ${preset?.keywords ?? ''}`,
      }))
    })
    if (options.length === 0) {
      ui.warn('当前还没有可切换的模型，进入快速配置向导...')
      await handleAddModel(ctx)
      return
    }
    const picked = await ui.select({
      subtitle: active ? `当前模型：${active.alias} (${active.modelId} @ ${active.providerName})` : undefined,
      label: '选择要激活的模型',
      initialValue: active?.alias,
      searchable: options.length > 5,
      searchPlaceholder: '输入模型别名、ID 或厂商名过滤...',
      options,
    })
    if (!picked) {
      ui.warn('已取消切换')
      return
    }
    if (active && picked === active.alias) {
      ui.info(`当前已在使用模型：${active.alias} (${active.modelId} @ ${active.providerName})`)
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
  let targetAlias = alias

  if (!targetAlias) {
    const groups = listProvidersWithModels()
    const options = groups.flatMap((group) =>
      group.models.map((m) => ({
        label: m.name,
        value: m.name,
        badge: m.is_active ? '当前' : undefined,
        hint: `${m.model_id} @ ${group.name}`,
        group: formatProviderDisplay(group.name, group.base_url),
        keywords: `${m.name} ${m.model_id} ${group.name}`,
      })),
    )
    if (options.length === 0) {
      ui.warn('当前没有任何可删除的模型。')
      return
    }

    const picked = await ui.select({
      label: '选择要删除的模型',
      searchable: options.length > 5,
      options,
    })
    if (!picked) {
      ui.warn('已取消删除')
      return
    }

    const confirmed = await ui.confirm({
      label: `确认删除模型 "${picked}"？`,
      defaultValue: false,
    })
    if (!confirmed) {
      ui.warn('已取消删除')
      return
    }
    targetAlias = picked
  }

  const { deleted, wasActive } = deleteModel(targetAlias)
  ui.success(`已删除模型：${deleted.name} (${deleted.model_id})`)
  if (wasActive) {
    await ctx.reloadRuntime()
    ui.warn('被删除的是当前激活模型，请运行 /model 重新激活或添加其他模型')
  }
}

/** 无参 /model 交互中心：空库直达大厂向导，有模型时默认聚焦当前模型一键切换 */
async function handleModelHub(ctx: CommandContext) {
  const { ui } = ctx
  const groups = listProvidersWithModels()
  const totalModels = groups.reduce((sum, g) => sum + g.models.length, 0)

  if (totalModels === 0) {
    ui.info('尚未配置模型，启动大厂快速接入向导（按 Esc 可随时取消）')
    await handleAddModel(ctx)
    return
  }

  const active = getActiveModelConfig()
  const options: SelectOption<string>[] = []

  for (const group of groups) {
    const preset = findProviderPreset(group.name, group.base_url)
    for (const m of group.models) {
      options.push({
        label: m.name,
        value: `${MODEL_ITEM_PREFIX}${m.name}`,
        badge: m.is_active ? '当前' : undefined,
        hint: `${m.model_id} @ ${group.name}`,
        group: '切换已配置模型',
        keywords: `${m.name} ${m.model_id} ${group.name} ${preset?.keywords ?? ''}`,
      })
    }
  }

  options.push(
    {
      label: '+ 添加模型 / 接入大厂',
      value: ACTION_ADD,
      hint: '内置 OpenAI / DeepSeek / OpenRouter / 百炼 / 火山 / Kimi / xAI / MiniMax',
      group: '管理与配置',
      keywords: 'add new 添加 新增 接入 大厂',
    },
    {
      label: '⚙ 管理供应商',
      value: ACTION_PROVIDERS,
      hint: `共 ${groups.length} 个供应商 · 修改 Key / URL、测连通或删除`,
      group: '管理与配置',
      keywords: 'provider edit key url 供应商 管理',
    },
    {
      label: '⚡ 测试当前模型连通性',
      value: ACTION_TEST,
      hint: active ? `请求 ${active.providerName} 的 /models 校验延迟与 Key` : '测试供应商接口连通性',
      group: '管理与配置',
      keywords: 'test ping check 测试 连通',
    },
    {
      label: '✕ 删除模型',
      value: ACTION_RM_MODEL,
      hint: '从已配置列表中移除不再需要的模型',
      group: '管理与配置',
      keywords: 'rm remove delete 删除',
    },
    {
      label: '≡ 打印完整配置清单',
      value: ACTION_LIST,
      hint: '在对话区展示全部供应商、脱敏 Key 与模型详情',
      group: '管理与配置',
      keywords: 'list ls 清单 查看',
    },
  )

  const picked = await ui.select({
    subtitle: active
      ? `当前激活：${active.alias} (${active.modelId} @ ${active.providerName}) · 共 ${totalModels} 个模型`
      : `当前未激活模型 · 共 ${totalModels} 个已配置模型`,
    label: '模型中心（选中模型立即切换，或执行管理操作）',
    initialValue: active ? `${MODEL_ITEM_PREFIX}${active.alias}` : undefined,
    searchable: true,
    searchPlaceholder: '输入模型别名、厂商名或操作关键词过滤...',
    maxVisible: 12,
    options,
  })

  if (!picked) return

  if (picked.startsWith(MODEL_ITEM_PREFIX)) {
    const alias = picked.slice(MODEL_ITEM_PREFIX.length)
    if (active && alias === active.alias) {
      ui.info(`当前已在使用模型：${active.alias} (${active.modelId} @ ${active.providerName})`)
      return
    }
    const nextActive = setActiveModel(alias)
    await ctx.reloadRuntime()
    ui.success(
      `已切换当前模型：${nextActive.alias} (${nextActive.modelId} @ ${nextActive.providerName})`,
    )
    return
  }

  switch (picked) {
    case ACTION_ADD:
      await handleAddModel(ctx)
      return
    case ACTION_PROVIDERS:
      await handleManageProviders(ctx)
      return
    case ACTION_TEST:
      await handleTestConnection(undefined, ctx)
      return
    case ACTION_RM_MODEL:
      await handleRemoveModel(undefined, ctx)
      return
    case ACTION_LIST:
      printModelList(ui)
      return
  }
}

export const modelCommand: SlashCommand = {
  name: '/model',
  description: '模型中心：一键切换模型、内置大厂快速接入与供应商管理',
  execute: async ({ args }, ctx) => {
    const [sub, arg1, arg2] = args

    try {
      if (!sub) {
        await handleModelHub(ctx)
        return
      }

      switch (sub) {
        case 'list':
        case 'ls':
          printModelList(ctx.ui)
          return

        case 'presets':
        case 'catalog':
          printPresetsCatalog(ctx.ui)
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

        case 'test':
        case 'ping':
          await handleTestConnection(arg1, ctx)
          return

        case 'provider':
        case 'providers':
          if (!arg1) {
            await handleManageProviders(ctx)
          } else if (arg1 === 'list' || arg1 === 'ls') {
            printProviderList(ctx.ui)
          } else if (arg1 === 'add') {
            await handleAddProvider(ctx.ui)
          } else if (arg1 === 'edit') {
            await handleEditProvider(arg2, ctx)
          } else if (arg1 === 'rm' || arg1 === 'remove') {
            await handleRemoveProvider(arg2, ctx)
          } else if (arg1 === 'test' || arg1 === 'ping') {
            await handleTestConnection(arg2, ctx)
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
