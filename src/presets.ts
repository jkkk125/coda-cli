import { OpenAI } from 'openai'

export type PresetModel = {
  /** 传给 API 的真实 Model ID */
  id: string
  /** 一句话说明用途或定位 */
  description: string
  /** 推荐默认别名；省略时直接使用 id */
  defaultAlias?: string
}

export type ProviderPreset = {
  /** 写入 providers.name 的默认标识（全小写英文） */
  id: string
  /** 面向用户的中文/品牌展示名 */
  label: string
  /** 一句话定位说明 */
  description: string
  /** 原生支持 OpenAI Responses API 的默认 Base URL */
  baseUrl: string
  /** 用于按 Base URL 识别已有配置的域名匹配片段 */
  hostPatterns: readonly string[]
  /** 常见环境变量名，用于提示用户一键导入 API Key */
  envVars: readonly string[]
  /** 该厂商 Responses API 是否支持 OpenAI 标准的 `{ type: 'web_search' }` 服务端工具 */
  supportsHostedWebSearch: boolean
  /** 额外提示（如区域端点、Endpoint ID 等），仅在配置向导中展示 */
  setupNote?: string
  /** 搜索关键词（支持中英文拼音/简称模糊过滤） */
  keywords: string
  /** 精选推荐模型（用户仍可随时在线拉取 /models 或手填任意 Model ID） */
  models: readonly PresetModel[]
}

/**
 * 内置大厂预设目录（仅收录原生支持 OpenAI Responses API 的厂商及聚合网关）。
 * 保持在代码中作为只读元数据，不预写入 SQLite，避免污染空库与升级同步难题。
 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'GPT / Codex 原生旗舰，完整支持 Responses API 与服务端联网',
    baseUrl: 'https://api.openai.com/v1',
    hostPatterns: ['api.openai.com'],
    envVars: ['OPENAI_API_KEY'],
    supportsHostedWebSearch: true,
    keywords: 'openai gpt codex chatgpt o3',
    models: [
      { id: 'gpt-6.2-astra', description: '最新旗舰，强推理与复杂 Agent 任务' },
      { id: 'gpt-6.2-sol', description: '主力均衡型，代码与日常工作性价比高' },
      { id: 'gpt-6-luna', description: '高速轻量型，低延迟高吞吐' },
      { id: 'gpt-5.4', description: 'GPT-5 稳定主力版本' },
      { id: 'gpt-5-codex', description: '面向代码 Agent 优化' },
      { id: 'gpt-5-mini', description: '轻量经济版推理模型' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek（深度求索）',
    description: '高性价比推理与编程模型，支持 Responses API',
    baseUrl: 'https://api.deepseek.com',
    hostPatterns: ['api.deepseek.com'],
    envVars: ['DEEPSEEK_API_KEY'],
    supportsHostedWebSearch: true,
    keywords: 'deepseek 深度求索 ds v4 pro flash',
    models: [
      { id: 'deepseek-v4-pro', description: '旗舰推理与编码模型，支持深度思考与服务端联网' },
      { id: 'deepseek-pro', description: 'Pro 通用别名（兼容已有配置）' },
      { id: 'deepseek-flash', description: '高速轻量与视觉理解（自动启用客户端联网工具）' },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter（多模型聚合）',
    description: '一个 Key 通过 Responses API 统一调用 Claude / Gemini / GPT / DeepSeek',
    baseUrl: 'https://openrouter.ai/api/v1',
    hostPatterns: ['openrouter.ai'],
    envVars: ['OPENROUTER_API_KEY'],
    supportsHostedWebSearch: false,
    setupNote: '模型 ID 格式为 vendor/model（如 anthropic/claude-sonnet-4.6），建议在线拉取 /models 搜索',
    keywords: 'openrouter or claude anthropic gemini google aggregator 聚合 路由',
    models: [
      {
        id: 'anthropic/claude-sonnet-4.6',
        defaultAlias: 'claude-sonnet-4.6',
        description: 'Claude Sonnet 主力编码与 Agent 模型',
      },
      {
        id: 'anthropic/claude-opus-4.6',
        defaultAlias: 'claude-opus-4.6',
        description: 'Claude Opus 旗舰复杂推理模型',
      },
      {
        id: 'google/gemini-2.5-pro',
        defaultAlias: 'gemini-2.5-pro',
        description: 'Google Gemini Pro 长上下文多模态模型',
      },
      {
        id: 'openai/gpt-6.2-sol',
        defaultAlias: 'or-gpt-6.2-sol',
        description: '经 OpenRouter 路由的 OpenAI 主力模型',
      },
      {
        id: 'deepseek/deepseek-v4-pro',
        defaultAlias: 'or-deepseek-v4-pro',
        description: '经 OpenRouter 路由的 DeepSeek 旗舰模型',
      },
    ],
  },
  {
    id: 'dashscope',
    label: '阿里云百炼（通义千问 Qwen）',
    description: 'Qwen 系列旗舰与高速版，支持百万上下文与深度思考',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    hostPatterns: ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'maas.aliyuncs.com'],
    envVars: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
    supportsHostedWebSearch: false,
    setupNote: '默认为北京地域端点；国际站可在「管理供应商」中将 Base URL 改为 dashscope-intl.aliyuncs.com',
    keywords: 'aliyun alibaba dashscope qwen 阿里 百炼 通义 千问',
    models: [
      { id: 'qwen-max', description: '通义千问旗舰滚动稳定别名' },
      { id: 'qwen3.8-max', description: '最新 Qwen 旗舰，强 Agent 与编码能力' },
      { id: 'qwen3.7-plus', description: '主力均衡版，适合日常开发协作' },
      { id: 'qwen-plus', description: '通义千问均衡滚动别名' },
      { id: 'qwen-flash', description: '高并发低延迟轻量版' },
    ],
  },
  {
    id: 'volcengine',
    label: '火山方舟（豆包 Doubao）',
    description: '字节跳动方舟平台，原生支持 Responses API 与服务端联网',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    hostPatterns: ['volces.com', 'volcengine.com'],
    envVars: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
    supportsHostedWebSearch: true,
    setupNote: '支持直接填官方模型 ID，也可手动输入你在方舟控制台创建的推理接入点 ID（ep-xxxxxx）',
    keywords: 'volcengine ark bytedance doubao seed 火山 方舟 字节 豆包',
    models: [
      { id: 'doubao-seed-2-1-pro-260628', defaultAlias: 'doubao-seed-2.1-pro', description: 'Doubao-Seed 2.1 旗舰 Agent 模型' },
      { id: 'doubao-seed-2-0-pro', description: 'Doubao-Seed 2.0 主力通用模型' },
      { id: 'doubao-seed-1-6-251015', defaultAlias: 'doubao-seed-1.6', description: 'Doubao-Seed 1.6 多模态稳定版' },
    ],
  },
  {
    id: 'moonshot',
    label: 'Moonshot（月之暗面 Kimi）',
    description: 'Kimi K3 系列，百万上下文与编码 Agent 支持 Responses API',
    baseUrl: 'https://api.moonshot.cn/v1',
    hostPatterns: ['api.moonshot.cn', 'api.moonshot.ai'],
    envVars: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    supportsHostedWebSearch: false,
    setupNote: '默认为中国站 api.moonshot.cn；海外账号可在「管理供应商」改为 https://api.moonshot.ai/v1',
    keywords: 'moonshot kimi 月之暗面 k3',
    models: [
      { id: 'kimi-k3.1-pro', description: 'Kimi K3.1 旗舰，1M 上下文与深度推理' },
      { id: 'kimi-k3.1-pro-highspeed', description: 'Kimi K3.1 高速输出版（2~3x 吞吐）' },
      { id: 'kimi-k3', description: 'Kimi K3 稳定旗舰版' },
    ],
  },
  {
    id: 'xai',
    label: 'xAI（Grok）',
    description: 'Grok 4 系列，原生支持 Responses API 与实时信息检索',
    baseUrl: 'https://api.x.ai/v1',
    hostPatterns: ['api.x.ai'],
    envVars: ['XAI_API_KEY'],
    supportsHostedWebSearch: true,
    keywords: 'xai grok elon',
    models: [
      { id: 'grok-4.7', description: 'Grok 旗舰编码与深度推理模型' },
      { id: 'grok-4.3', description: '高性价比日常协作模型' },
    ],
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    description: 'MiniMax M3 系列，提供 OpenAI Responses 兼容接口',
    baseUrl: 'https://api.minimax.io/v1',
    hostPatterns: ['api.minimax.io', 'api.minimaxi.com'],
    envVars: ['MINIMAX_API_KEY'],
    supportsHostedWebSearch: false,
    setupNote: '海外默认 api.minimax.io；国内站可在「管理供应商」改为 https://api.minimaxi.com/v1',
    keywords: 'minimax 稀宇 m3 m2.5',
    models: [
      { id: 'MiniMax-M3', defaultAlias: 'minimax-m3', description: 'MiniMax M3 旗舰推理与工具调用模型' },
      { id: 'MiniMax-M2.5', defaultAlias: 'minimax-m2.5', description: 'MiniMax M2.5 高性价比版' },
    ],
  },
] as const

const presetById = new Map<string, ProviderPreset>(
  PROVIDER_PRESETS.map((preset) => [preset.id, preset]),
)

export function getProviderPresetById(id: string): ProviderPreset | null {
  return presetById.get(id.trim().toLowerCase()) ?? null
}

/** 优先按名称匹配内置大厂，其次按 Base URL 域名匹配（兼容用户自定义起名的情况） */
export function findProviderPreset(name?: string, baseUrl?: string): ProviderPreset | null {
  if (name) {
    const byId = getProviderPresetById(name)
    if (byId) return byId
  }

  if (baseUrl) {
    const lowerUrl = baseUrl.trim().toLowerCase()
    for (const preset of PROVIDER_PRESETS) {
      if (preset.hostPatterns.some((pattern) => lowerUrl.includes(pattern))) {
        return preset
      }
    }
  }

  return null
}

/**
 * 判断当前供应商 + 模型是否应该挂载 OpenAI 标准 hosted `{ type: 'web_search' }` 工具。
 * - `deepseek-flash*` 走客户端联网工具，互斥关闭 hosted web_search；
 * - 已知内置大厂遵循其能力声明，避免向不支持该字段的厂商发送 `{ type: 'web_search' }` 触发 400；
 * - 未知自定义网关默认保守关闭，确保任意 OpenAI 兼容代理都能稳定对话。
 */
export function shouldEnableHostedWebSearch(options: {
  providerName?: string
  baseUrl?: string
  modelName: string
}): boolean {
  if (options.modelName.startsWith('deepseek-flash')) {
    return false
  }
  const preset = findProviderPreset(options.providerName, options.baseUrl)
  return preset?.supportsHostedWebSearch ?? false
}

/** 检测本机环境变量中是否已经配置了该厂商的 API Key */
export function detectEnvApiKey(preset: ProviderPreset): { envVar: string; value: string } | null {
  for (const envVar of preset.envVars) {
    const raw = process.env[envVar]?.trim()
    if (raw) {
      return { envVar, value: raw }
    }
  }
  return null
}

export type RemoteModelsResult = {
  models: string[]
  latencyMs: number
}

/**
 * 通过标准 `GET {baseUrl}/models` 拉取供应商当前账号可用的模型 ID 列表，同时可用于连通性检测。
 * 显式禁用 SDK 重试并设置超时，避免交互界面长时间卡住。
 */
export async function fetchRemoteModels(
  baseUrl: string,
  apiKey: string,
  timeoutMs = 10_000,
): Promise<RemoteModelsResult> {
  const startedAt = Date.now()
  const client = new OpenAI({
    apiKey: apiKey.trim(),
    baseURL: baseUrl.trim(),
    timeout: timeoutMs,
    maxRetries: 0,
  })

  const page = await client.models.list()
  const uniqueIds = new Set<string>()
  for (const item of page.data ?? []) {
    const id = item?.id?.trim()
    if (id) uniqueIds.add(id)
  }

  const models = Array.from(uniqueIds).sort((a, b) => a.localeCompare(b))
  return {
    models,
    latencyMs: Date.now() - startedAt,
  }
}
