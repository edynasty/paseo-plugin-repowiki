import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const zhMessages = {
  plugin: {
    sidebarViewTitle: "项目与 Wiki",
    sidebarViewDescription:
      "在每个项目目录行右侧提供 Wiki 小图标，点击直达该项目的 Repo Wiki。",
    cmdOpenWiki: "打开 RepoWiki 知识库",
    cmdOpenWorkspaceWiki: "打开当前项目 Wiki 面板",
    cmdOpenSettings: "配置 RepoWiki Provider",
    slashDescription: "打开当前项目的 RepoWiki 知识库面板",
  },
  settings: {
    loadFailed: "加载插件设置失败：{{error}}",
    invalidConfig: "配置参数格式无效",
    saveFailed: "保存设置失败",
    savedToast: "RepoWiki 插件设置已保存",

    // Section 1: Environment
    sectionEnv: "rwiki 运行环境",
    cliStatusLabel: "rwiki CLI 状态",
    cliDetected: "已检测到 {{version}}（{{path}}）",
    cliDetectedWithLatest: "已检测到 {{version}}（{{path}}）· 最新版 {{latest}}",
    cliUpgradeHint: "当前 {{version}}（{{path}}）· 发现新版本 {{latest}}，可一键升级",
    cliUpToDateBadge: "{{version}} · 最新",
    cliUpgradeBadge: "可升级 {{latest}}",
    cliMissingHint: "未检测到 rwiki（{{reason}}）",
    cliMissingDefaultReason: "请安装或填写绝对路径",
    cliCheckingHint: "正在检测本机 rwiki 环境...",
    cliMissingError: "未找到 rwiki 可执行文件",
    cliNotInstalled: "未安装",

    rwikiPathLabel: "rwiki 可执行文件路径（可选）",
    rwikiPathHint:
      "留空自动从 PATH、~/.local/bin、~/go/bin、/opt/homebrew/bin、/usr/local/bin 探测",
    configPathLabel: "rwiki 用户配置文件",
    configPathDefaultExec: " · 当前默认执行器: {{executor}}",
    configPathPending: "保存并同步后将自动生成",

    installUpdateLabel: "升级 / 重装 rwiki CLI",
    installUpgradeLabel: "升级 rwiki CLI 至 {{latest}}",
    installNewLabel: "一键安装 rwiki CLI",
    installUpdateHint:
      "下载 GitHub 最新 Release 并严格校验 checksums.txt SHA-256（缺失或不匹配时中止安装）",
    installNewHint:
      "从 GitHub Releases 下载对应平台预编译包并严格校验 SHA-256（校验缺失或失败时中止，不自动回退）",
    installingAction: "安装中...",
    installUpgradeAction: "一键升级 {{latest}}",
    installLatestAction: "重装最新版",
    installOneClickAction: "一键安装 rwiki",
    installGoLabel: "通过 Go 从源码安装（可选）",
    installGoHint:
      "需要本机已安装 Go 工具链；点击后将先弹窗确认源码仓库与完整命令再执行",
    installGoAction: "Go 源码安装",
    installGoModalTitle: "确认通过 Go 从源码安装 rwiki",
    installGoModalNotice:
      "此方式将使用本机 Go 工具链直接从源码编译安装，不使用 GitHub Release 的 SHA-256 预编译包校验。请确认以下来源与命令后再继续：",
    installGoSourceLabel: "源码仓库",
    installGoCommandLabel: "将执行的命令",
    installGoCancel: "取消",
    installGoConfirm: "确认并执行安装",

    envCheckLabel: "环境检测",
    envCheckHint: "重新检查 rwiki 版本、配置文件及本机可用 Coding Agent CLI",
    checkingAction: "检测中...",
    recheckAction: "重新检测",

    // Section 2: Provider / Executor
    sectionProvider: "Provider 与执行器配置",
    executorModeLabel: "执行器模式",
    executorModeHint:
      "决定 rwiki generate / update 调用 Paseo Provider、直连模型 API 还是本机 Agent CLI",
    execModePaseo: "Paseo（推荐）",
    execModeApi: "Direct API",
    execModeAgent: "外部 Agent CLI",
    execModeLocal: "本机 config.yaml",

    profileNameLabel: "配置档名称 (Profile)",
    profileNameHint:
      "同步写入 rwiki config.yaml 的 executors.<name> 并设为 default_executor",

    paseoProviderLabel: "Paseo Provider",
    paseoProvidersLoading: "正在读取 Paseo 已配置的 Provider...",
    paseoProviderUnsupportedHint:
      "「{{label}}」暂不支持映射为 rwiki 内置 CLI 执行器，请选择 Codex / Oh My Pi / Antigravity / Claude / OpenCode，或切换 Direct API 模式。",
    paseoProviderHint:
      "直接复用 Paseo 中已配置的 Provider 与登录态（支持 Codex / Oh My Pi / Antigravity / Claude / OpenCode）",
    paseoProviderMappedHint:
      "当前映射：{{label}} → rwiki {{preset}}（复用本机登录态）",
    paseoProviderUnsupportedError: "当前所选 Paseo Provider 暂不支持 rwiki 直连",
    paseoProviderDisabledSuffix: "（未启用）",
    paseoProviderLoadingOption: "Codex（加载中）",

    paseoModelLabel: "Paseo 模型",
    paseoModelHint: "来自 Paseo 实时模型目录；留空则使用该 Provider 的默认模型",
    paseoModelDefaultOption: "跟随默认模型",
    paseoModelSuffixDefault: "（默认）",
    paseoModelAutoLabel: "模型选择",
    paseoModelAutoHint:
      "{{label}}（映射 rwiki {{preset}}）复用本机 CLI 当前默认模型与登录态，无需单独指定模型名。",

    paseoReasoningLabel: "推理强度 (Thinking / Reasoning)",
    paseoReasoningHint:
      "对 Codex / Oh My Pi / Antigravity 等支持推理强度的 Paseo Provider 生效",
    reasoningDefault: "默认",

    agyAccountLabel: "Antigravity 账号",
    agyAccountHint:
      "从 Antigravity Console 读取已配置账号，通过隔离 HOME 切换执行账号（不读取登录凭据）",
    agyAccountDefaultOption: "跟随默认账号",
    agyAccountFollowDefault: "跟随默认（{{current}}）",
    agyAccountSystemPrefix: "系统账号 · ",
    agyAccountUnavailableSuffix: "不可用",
    agyQuickModelLabel: "Antigravity 模型目录",
    agyQuickModelHint: "快速选择当前 Antigravity 可用模型，也可在下方输入框手动覆盖",
    agyModelCustomOption: "自定义（{{model}}）",

    syncProvidersLabel: "同步 Paseo Provider 列表",
    syncProvidersHint:
      "如果刚在 Paseo 中新增或启用了 Provider，点此重新拉取最新列表与模型目录",
    syncingAction: "拉取中...",
    refreshProvidersAction: "刷新 Provider",

    // Direct API
    apiPresetLabel: "模型 Provider 预设",
    apiPresetHint: "切换预设会自动填充推荐 Base URL、Model 与 API Key 环境变量名",
    apiPresetOllama: "Ollama（本地）",
    apiPresetCustom: "自定义网关",
    protocolLabel: "接口协议",
    protocolHint: "大部分 OpenAI 兼容网关（含 DeepSeek）请选 openai-chat",
    baseUrlLabel: "Base URL",
    baseUrlHint: "OpenAI 兼容 API 基础地址，例如 https://api.deepseek.com/v1",
    modelLabel: "Model 名称",
    modelHint: "目标模型 ID，例如 deepseek-chat / gpt-4.1 / qwen2.5-coder:14b",
    apiKeyEnvLabel: "API Key 环境变量名",
    apiKeyEnvHint: "写入 rwiki config.yaml 的 api_key_env 字段（不存明文密钥）",
    apiKeyLabel: "API Key（可选，仅保存在 Paseo 安全设置中）",
    apiKeyHint:
      "仅保存在 Paseo 本机插件设置中，执行 rwiki 时通过子进程环境变量注入，绝不写入 config.yaml 或日志",
    reasoningLabel: "Reasoning Effort（可选）",
    reasoningHint: "仅对支持推理强度参数的模型生效",
    maxOutputTokensLabel: "Max Output Tokens（可选，0=默认）",

    // Agent CLI
    agentPresetLabel: "Coding Agent CLI",
    agentDetectedHint: "本机已检测: {{agents}}",
    agentReuseAuthHint: "复用对应 CLI 的既有登录态",
    agentNone: "无",
    agentModelLabel: "Agent Model 覆盖（可选）",
    agentModelHint: "留空则沿用该 Agent CLI 自身默认模型",
    agentModelPlaceholder: "留空使用默认",
    agentProfileLabel: "Agent CLI Profile（可选）",
    agentProfileHint: "例如 codex -p 或 omp --profile 的配置名",
    agentReasoningLabel: "Agent Reasoning Effort（可选）",

    // Section 2.5: Context & Input Caps
    sectionContext: "上下文窗口与新增输入限制（缓存优化）",
    contextTokensLabel: "上下文窗口大小 (Context Tokens)",
    contextTokensHint:
      "对 Paseo (omp)、Direct API 及 Agent CLI 均生效：Direct API 达 80% 触发 Epoch 重置，omp 自动配置 compaction.thresholdTokens，避免长会话无限膨胀",
    ctxDefault: "默认 (64K)",
    ctx32k: "32K · 低成本",
    ctx64k: "64K · 推荐",
    ctx128k: "128K · 大模块",
    ctx200k: "200K · 超大",
    ctxCustom: "自定义",

    customContextLabel: "自定义上下文 Token 数（0=默认 64000）",
    customContextHint:
      "例如 32768 / 65536 / 131072 / 200000；修改后可精细控制单任务上下文上限",

    maxReadLinesLabel: "单次读取行数上限 (max_read_lines)",
    maxReadLinesHint:
      "参照 omp 分段读取策略：限制单次 read_file / omp read 返回行数（100 极省 / 150 推荐 / 250 均衡 / 400 完整），降低每轮 cache_write 占比并提升缓存命中率",
    readLines100: "100 行 / 次",
    readLines150: "150 行（推荐）",
    readLines250: "250 行 / 次",
    readLines400: "400 行 / 次",

    maxToolBytesLabel: "单次工具输出上限 (max_tool_bytes)",
    maxToolBytesHint:
      "限制单个工具结果及单轮并行工具总增量（单轮上限 = 2×），防止并行读大文件造成单轮暴增 5K+ cache_write（8KB 极省 / 12KB 推荐 / 24KB 宽松）",
    toolBytes8k: "8 KB（极省）",
    toolBytes12k: "12 KB（推荐）",
    toolBytes24k: "24 KB（宽松）",

    // Section 3: Budgets & UI
    sectionBudgets: "运行预算与界面显示",
    defaultLangLabel: "初始化默认知识语言",
    defaultLangHint: "点击「初始化 Wiki」时传给 rwiki init --language",
    langZh: "简体中文",
    langEn: "English",

    concurrencyLabel: "并发任务数 (concurrency)",
    concurrencyHint: "范围 1–16，默认 2",
    maxRequestsLabel: "单次运行最大请求数 (0=默认, -1=不限)",
    maxTokensLabel: "单次运行最大 Token 数 (0=默认, -1=不限)",
    timeoutLabel: "单任务超时（秒，0=不超时）",
    timeoutHint: "默认 0（不超时，可随时手动暂停或取消）；填入正整数（如 600）则启用超时上限",

    syncConfigLabel: "自动同步到 rwiki config.yaml",
    syncConfigHint:
      "保存设置时写入 rwiki 用户配置文件（不含 API Key 明文），让终端与 Paseo 共用同一 Provider 配置",
    agentCitationLabel: "智能体引用 (.rwiki 知识库)",
    agentCitationHint:
      "当项目已生成 .rwiki/knowledge 时，打开 Agent 会话前自动注入知识库引用提示，引导 Agent 优先使用 rwiki overview / search / read",

    // Section 4: Save & Guide
    sectionSave: "保存与侧边栏启用",
    unsavedLabel: "有未保存的更改",
    syncedLabel: "配置已同步",
    saveHint: "保存 Paseo 插件设置；如已开启自动同步，会同时校验并更新 rwiki config.yaml",
    savingAction: "保存中...",
    saveAction: "保存并应用配置",
    sidebarGuideLabel: "在每个项目行上显示 Wiki 小图标",
    sidebarGuideHint:
      "前往 Paseo「设置 → 侧边栏 → 侧边栏视图」选择「项目与 Wiki」，即可在每个项目目录行右侧直接点击 📖 图标打开树形 Wiki。",
  },
};

type MessageShape<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : MessageShape<T[K]>;
};

const enMessages: MessageShape<typeof zhMessages> = {
  plugin: {
    sidebarViewTitle: "Projects & Wiki",
    sidebarViewDescription:
      "Adds a Wiki icon to each project row to jump directly to its Repo Wiki.",
    cmdOpenWiki: "Open RepoWiki Knowledge Base",
    cmdOpenWorkspaceWiki: "Open Project Wiki Panel",
    cmdOpenSettings: "Configure RepoWiki Provider",
    slashDescription: "Open the RepoWiki knowledge panel for the current project",
  },
  settings: {
    loadFailed: "Failed to load plugin settings: {{error}}",
    invalidConfig: "Invalid configuration values",
    saveFailed: "Failed to save settings",
    savedToast: "RepoWiki plugin settings saved",

    // Section 1: Environment
    sectionEnv: "rwiki Environment",
    cliStatusLabel: "rwiki CLI Status",
    cliDetected: "Detected {{version}} ({{path}})",
    cliDetectedWithLatest: "Detected {{version}} ({{path}}) · Latest {{latest}}",
    cliUpgradeHint: "Installed {{version}} ({{path}}) · New version {{latest}} available",
    cliUpToDateBadge: "{{version}} · Up to date",
    cliUpgradeBadge: "Upgrade {{latest}}",
    cliMissingHint: "rwiki not detected ({{reason}})",
    cliMissingDefaultReason: "install it or provide an absolute path",
    cliCheckingHint: "Checking local rwiki environment...",
    cliMissingError: "rwiki executable not found",
    cliNotInstalled: "Not Installed",

    rwikiPathLabel: "rwiki Binary Path (Optional)",
    rwikiPathHint:
      "Leave empty to auto-detect from PATH, ~/.local/bin, ~/go/bin, /opt/homebrew/bin, /usr/local/bin",
    configPathLabel: "rwiki User Config File",
    configPathDefaultExec: " · Default executor: {{executor}}",
    configPathPending: "Created automatically after saving and syncing",

    installUpdateLabel: "Upgrade / Reinstall rwiki CLI",
    installUpgradeLabel: "Upgrade rwiki CLI to {{latest}}",
    installNewLabel: "Install rwiki CLI",
    installUpdateHint:
      "Download the latest GitHub Release and strictly verify SHA-256 against checksums.txt (aborts if missing or invalid)",
    installNewHint:
      "Download the matching platform archive from GitHub Releases with strict SHA-256 verification (aborts on checksum failure; no silent fallback)",
    installingAction: "Installing...",
    installUpgradeAction: "Upgrade to {{latest}}",
    installLatestAction: "Reinstall Latest",
    installOneClickAction: "Install rwiki",
    installGoLabel: "Install from Go Source (Optional)",
    installGoHint:
      "Requires a local Go toolchain; opens a confirmation dialog showing the source repository and exact command before running",
    installGoAction: "Install via Go",
    installGoModalTitle: "Confirm Go Source Install",
    installGoModalNotice:
      "This compiles rwiki from source using your local Go toolchain instead of verifying a GitHub Release archive with SHA-256. Review the source and command before continuing:",
    installGoSourceLabel: "Source repository",
    installGoCommandLabel: "Command to run",
    installGoCancel: "Cancel",
    installGoConfirm: "Confirm & Run",

    envCheckLabel: "Environment Check",
    envCheckHint: "Re-check rwiki version, config file, and local Coding Agent CLIs",
    checkingAction: "Checking...",
    recheckAction: "Re-check",

    // Section 2: Provider / Executor
    sectionProvider: "Provider & Executor",
    executorModeLabel: "Executor Mode",
    executorModeHint:
      "Choose whether rwiki generate / update uses a Paseo Provider, Direct API, or local Agent CLI",
    execModePaseo: "Paseo (Rec.)",
    execModeApi: "Direct API",
    execModeAgent: "Agent CLI",
    execModeLocal: "Local config.yaml",

    profileNameLabel: "Profile Name",
    profileNameHint:
      "Written to rwiki config.yaml under executors.<name> and set as default_executor",

    paseoProviderLabel: "Paseo Provider",
    paseoProvidersLoading: "Loading configured Paseo providers...",
    paseoProviderUnsupportedHint:
      '"{{label}}" cannot be mapped to a built-in rwiki CLI preset. Pick Codex / Oh My Pi / Antigravity / Claude / OpenCode, or switch to Direct API.',
    paseoProviderHint:
      "Reuse your configured Paseo provider and login state (Codex / Oh My Pi / Antigravity / Claude / OpenCode)",
    paseoProviderMappedHint:
      "Mapped: {{label}} → rwiki {{preset}} (reuses local auth)",
    paseoProviderUnsupportedError:
      "Selected Paseo Provider is not supported directly by rwiki",
    paseoProviderDisabledSuffix: " (Disabled)",
    paseoProviderLoadingOption: "Codex (Loading)",

    paseoModelLabel: "Paseo Model",
    paseoModelHint:
      "Live model catalog from Paseo; leave empty to use the provider's default model",
    paseoModelDefaultOption: "Provider Default",
    paseoModelSuffixDefault: " (Default)",
    paseoModelAutoLabel: "Model Selection",
    paseoModelAutoHint:
      "{{label}} (mapped to rwiki {{preset}}) reuses the CLI's default model and auth automatically.",

    paseoReasoningLabel: "Thinking / Reasoning Effort",
    paseoReasoningHint:
      "Applies to Paseo providers that support reasoning effort (e.g., Codex / Oh My Pi / Antigravity)",
    reasoningDefault: "Default",

    agyAccountLabel: "Antigravity Account",
    agyAccountHint:
      "Uses accounts managed by Antigravity Console via isolated profile HOME (never reads credentials)",
    agyAccountDefaultOption: "Follow Default Account",
    agyAccountFollowDefault: "Follow Default ({{current}})",
    agyAccountSystemPrefix: "System · ",
    agyAccountUnavailableSuffix: "Unavailable",
    agyQuickModelLabel: "Antigravity Model Catalog",
    agyQuickModelHint:
      "Pick an available Antigravity model, or enter a custom model ID below",
    agyModelCustomOption: "Custom ({{model}})",

    syncProvidersLabel: "Sync Paseo Providers",
    syncProvidersHint:
      "Refresh the provider and model list after adding or enabling providers in Paseo",
    syncingAction: "Refreshing...",
    refreshProvidersAction: "Refresh Providers",

    // Direct API
    apiPresetLabel: "API Provider Preset",
    apiPresetHint:
      "Switching presets auto-fills recommended Base URL, Model, and API Key env var",
    apiPresetOllama: "Ollama (Local)",
    apiPresetCustom: "Custom Gateway",
    protocolLabel: "API Protocol",
    protocolHint: "Use openai-chat for most OpenAI-compatible gateways (including DeepSeek)",
    baseUrlLabel: "Base URL",
    baseUrlHint: "OpenAI-compatible API endpoint, e.g. https://api.deepseek.com/v1",
    modelLabel: "Model ID",
    modelHint: "Target model ID, e.g. deepseek-chat / gpt-4.1 / qwen2.5-coder:14b",
    apiKeyEnvLabel: "API Key Env Var",
    apiKeyEnvHint: "Written as api_key_env in rwiki config.yaml (secret is never stored there)",
    apiKeyLabel: "API Key (Optional, stored in Paseo host settings only)",
    apiKeyHint:
      "Injected into the rwiki subprocess via environment variables; never written to config.yaml or logs",
    reasoningLabel: "Reasoning Effort (Optional)",
    reasoningHint: "Only applies to models supporting reasoning effort",
    maxOutputTokensLabel: "Max Output Tokens (0 = Default)",

    // Agent CLI
    agentPresetLabel: "Coding Agent CLI",
    agentDetectedHint: "Detected on PATH: {{agents}}",
    agentReuseAuthHint: "Reuses the selected CLI's existing login session",
    agentNone: "None",
    agentModelLabel: "Agent Model Override (Optional)",
    agentModelHint: "Leave empty to use the Agent CLI's default model",
    agentModelPlaceholder: "Default",
    agentProfileLabel: "Agent CLI Profile (Optional)",
    agentProfileHint: "e.g. codex -p or omp --profile name",
    agentReasoningLabel: "Agent Reasoning Effort (Optional)",

    // Section 2.5: Context & Input Caps
    sectionContext: "Context Window & Input Limits (Cache Optimization)",
    contextTokensLabel: "Context Window (Context Tokens)",
    contextTokensHint:
      "Applies to Paseo (omp), Direct API, and Agent CLI: Direct API resets context epoch at 80%; omp sets compaction.thresholdTokens to prevent runaway context growth.",
    ctxDefault: "Default (64K)",
    ctx32k: "32K · Low Cost",
    ctx64k: "64K · Rec.",
    ctx128k: "128K · Large",
    ctx200k: "200K · Max",
    ctxCustom: "Custom",

    customContextLabel: "Custom Context Tokens (0 = 64000)",
    customContextHint:
      "e.g. 32768 / 65536 / 131072 / 200000 for fine-grained per-task context control",

    maxReadLinesLabel: "Max Lines per Read (max_read_lines)",
    maxReadLinesHint:
      "Modeled after omp bounded reads: caps lines returned by read_file / omp read (100 tight / 150 rec. / 250 balanced / 400 full) to minimize uncached cache_write tokens.",
    readLines100: "100 lines",
    readLines150: "150 lines (Rec.)",
    readLines250: "250 lines",
    readLines400: "400 lines",

    maxToolBytesLabel: "Max Tool Output (max_tool_bytes)",
    maxToolBytesHint:
      "Caps single-tool output and per-turn parallel batch output (2x cap) to prevent 5K+ uncached cache_write spikes (8KB tight / 12KB rec. / 24KB wide).",
    toolBytes8k: "8 KB (Tight)",
    toolBytes12k: "12 KB (Rec.)",
    toolBytes24k: "24 KB (Wide)",

    // Section 3: Budgets & UI
    sectionBudgets: "Run Budgets & Display",
    defaultLangLabel: "Default Knowledge Language",
    defaultLangHint: "Passed to rwiki init --language when initializing a Wiki",
    langZh: "简体中文",
    langEn: "English",

    concurrencyLabel: "Concurrency",
    concurrencyHint: "Range 1–16, default 2",
    maxRequestsLabel: "Max Requests per Run (0 = Default, -1 = Unlimited)",
    maxTokensLabel: "Max Tokens per Run (0 = Default, -1 = Unlimited)",
    timeoutLabel: "Per-Task Timeout (sec, 0=none)",
    timeoutHint: "Default 0 (no timeout; pause or cancel manually anytime). Set a positive number to cap duration.",

    syncConfigLabel: "Auto-sync to rwiki config.yaml",
    syncConfigHint:
      "Writes non-secret provider config to rwiki config.yaml on save so CLI and Paseo share the same executor",
    agentCitationLabel: "Agent Knowledge Citations (.rwiki)",
    agentCitationHint:
      "Automatically injects a hint before agent sessions to consult .rwiki/knowledge via rwiki overview / search / read",

    // Section 4: Save & Guide
    sectionSave: "Save & Sidebar Setup",
    unsavedLabel: "Unsaved Changes",
    syncedLabel: "Settings Synced",
    saveHint:
      "Save Paseo plugin settings and (if enabled) validate and sync rwiki config.yaml",
    savingAction: "Saving...",
    saveAction: "Save & Apply",
    sidebarGuideLabel: "Show Wiki Icon on Project Rows",
    sidebarGuideHint:
      'Go to Paseo Settings → Sidebar → Sidebar View and pick "Projects & Wiki" to open each project\'s Wiki directly from the sidebar.',
  },
};

export const repowikiMessages = defineTranslations({
  resources: {
    en: enMessages,
    zh: zhMessages,
    "zh-CN": zhMessages,
  },
});

export function isZhLocale(locale: string | undefined): boolean {
  return (locale ?? "").trim().toLowerCase().startsWith("zh");
}

/**
 * React hook subscribed to Paseo's live UI locale (Settings → Language).
 * Provides `isZh`, `locale`, `t`, and a concise bilingual `tr(zh, en)` helper.
 */
export function useUiLocale() {
  const { locale, t } = useTranslation(repowikiMessages);
  const isZh = isZhLocale(locale);
  const tr = (zh: string, en: string): string => (isZh ? zh : en);
  return { locale, isZh, t, tr };
}
