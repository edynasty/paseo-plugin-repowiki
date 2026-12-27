import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { repowikiSettingsSchema } from "./settings";

export const wikiCountsSchema = z.object({
  total: z.number().int(),
  fresh: z.number().int(),
  stale: z.number().int(),
  unknown: z.number().int(),
  invalid: z.number().int(),
});

export const wikiPlanCountsSchema = z.object({
  missing: z.number().int(),
  stale: z.number().int(),
  drifted: z.number().int(),
});

export const wikiCatalogDriftModuleSchema = z.object({
  id: z.string(),
  dir: z.string(),
  files: z.number().int(),
});

export const wikiCatalogDriftSchema = z.object({
  uncoveredModules: z.array(wikiCatalogDriftModuleSchema),
  obsoleteNodes: z.array(z.string()),
  uncoveredFiles: z.number().int(),
  totalCodeFiles: z.number().int(),
  uncoveredPercent: z.number().int(),
});

export type WikiCatalogDrift = z.infer<typeof wikiCatalogDriftSchema>;

export const projectWikiSummarySchema = z.object({
  rootPath: z.string(),
  exists: z.boolean(),
  initialized: z.boolean(),
  counts: wikiCountsSchema,
  plan: wikiPlanCountsSchema.nullable(),
  updatedAt: z.string().nullable(),
  error: z.string().nullable(),
  generating: z.boolean().optional(),
  generatingLanguage: z.string().nullable().optional(),
  generatingCompleted: z.number().int().optional(),
  generatingTotal: z.number().int().optional(),
  generatingStage: z.string().optional(),
});

export type ProjectWikiSummary = z.infer<typeof projectWikiSummarySchema>;

export const wikiProjectsSummaryRpc = defineRpc({
  name: "repowiki.projects-summary",
  input: z.object({
    roots: z.array(z.string()),
  }),
  output: z.object({
    rwikiAvailable: z.boolean(),
    rwikiPath: z.string(),
    rwikiVersion: z.string(),
    summaries: z.record(z.string(), projectWikiSummarySchema),
  }),
});

export const wikiCatalogEntrySchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  basis: z.string().optional(),
  freshness: z.string().optional(),
  preview: z.boolean().optional(),
});

export type WikiCatalogEntry = z.infer<typeof wikiCatalogEntrySchema>;

export const wikiCatalogGroupSchema = z.object({
  kind: z.string(),
  entries: z.array(wikiCatalogEntrySchema),
});

export const wikiRunSummarySchema = z.object({
  id: z.string(),
  command: z.string().optional(),
  status: z.string().optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  executor: z.string().optional(),
  model: z.string().optional(),
});

export const wikiOverviewRpc = defineRpc({
  name: "repowiki.overview",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
  }),
  output: z.object({
    rwikiAvailable: z.boolean(),
    rwikiVersion: z.string(),
    rootPath: z.string(),
    projectName: z.string(),
    branch: z.string(),
    head: z.string(),
    language: z.string(),
    primaryLanguage: z.string().nullable(),
    availableLanguages: z.array(z.string()),
    isSecondaryLanguage: z.boolean(),
    initialized: z.boolean(),
    counts: wikiCountsSchema,
    plan: wikiPlanCountsSchema.nullable(),
    hasProgressiveCatalog: z.boolean().optional(),
    catalogDrift: wikiCatalogDriftSchema.nullable().optional(),
    intro: z.array(wikiCatalogEntrySchema),
    catalog: z.array(wikiCatalogGroupSchema),
    runs: z.array(wikiRunSummarySchema),
    activeRunId: z.string(),
    hooksMode: z.string(),
    hooksAutoConfigured: z.boolean().optional(),
    hooksAutoRunning: z.boolean().optional(),
    hooksPendingEvents: z.number().int().optional(),
    lastAutoOk: z.boolean().nullable().optional(),
    lastAutoAt: z.string().nullable().optional(),
    customPrompt: z.string().nullable().optional(),
    updatedAt: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const wikiEntrySectionSchema = z.object({
  anchor: z.string(),
  heading: z.string(),
  level: z.number().int(),
  tokens: z.number().int().optional(),
});

export const wikiSourceCitationSchema = z.object({
  ref: z.string(),
  path: z.string(),
  state: z.string(),
  lines: z.string().optional(),
  current: z.string().optional(),
});

export const wikiRelatedEntrySchema = z.object({
  id: z.string(),
  status: z.enum(["existing", "planned", "covered", "unavailable"]),
  targetEntryId: z.string().optional(),
  targetTitle: z.string().optional(),
});

export type WikiRelatedEntry = z.infer<typeof wikiRelatedEntrySchema>;

export const wikiReadRpc = defineRpc({
  name: "repowiki.read",
  input: z.object({
    rootPath: z.string(),
    entryId: z.string(),
    language: z.string().optional(),
  }),
  output: z.object({
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    summary: z.string(),
    basis: z.string(),
    freshness: z.string(),
    managed: z.boolean(),
    tags: z.array(z.string()),
    related: z.array(z.string()),
    relatedItems: z.array(wikiRelatedEntrySchema).optional(),
    origin: z
      .object({
        by: z.string().optional(),
        commit: z.string().optional(),
        at: z.string().optional(),
      })
      .nullable(),
    sections: z.array(wikiEntrySectionSchema),
    content: z.string(),
    sources: z.array(wikiSourceCitationSchema),
  }),
});

export const wikiSearchHitSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  summary: z.string(),
  freshness: z.string(),
  score: z.number(),
  snippets: z.array(
    z.object({
      heading: z.string(),
      snippet: z.string(),
    }),
  ),
});

export const wikiSearchRpc = defineRpc({
  name: "repowiki.search",
  input: z.object({
    rootPath: z.string(),
    query: z.string(),
    language: z.string().optional(),
  }),
  output: z.object({
    query: z.string(),
    hits: z.array(wikiSearchHitSchema),
  }),
});

export const wikiVerifyRpc = defineRpc({
  name: "repowiki.verify",
  input: z.object({
    rootPath: z.string(),
    strict: z.boolean().default(false),
    language: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    checked: z.number().int(),
    errors: z.number().int(),
    warnings: z.number().int(),
    counts: wikiCountsSchema,
    details: z.string(),
  }),
});

export const wikiActionSchema = z.enum(["init", "generate", "update", "verify"]);
export type WikiAction = z.infer<typeof wikiActionSchema>;

export const wikiJobSnapshotSchema = z.object({
  jobId: z.string(),
  rootPath: z.string(),
  action: wikiActionSchema,
  only: z.string().optional(),
  status: z.enum(["idle", "running", "succeeded", "failed", "cancelled"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  summary: z.string(),
  outputTail: z.string(),
  queued: z.boolean().optional(),
  alreadyQueued: z.boolean().optional(),
  alreadyRunning: z.boolean().optional(),
  queuePosition: z.number().int().optional(),
  queuedEntries: z.array(z.string()).optional(),
});

export type WikiJobSnapshot = z.infer<typeof wikiJobSnapshotSchema>;

export const wikiRunActionRpc = defineRpc({
  name: "repowiki.run-action",
  input: z.object({
    rootPath: z.string(),
    action: wikiActionSchema,
    language: z.string().optional(),
    privateMode: z.boolean().optional(),
    createMissing: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    only: z.string().optional(),
    replanCatalog: z.boolean().optional(),
    evolveCatalog: z.boolean().optional(),
    autoGenerate: z.boolean().optional(),
    customPrompt: z.string().max(16_384).optional(),
  }),
  output: wikiJobSnapshotSchema,
});

export function getDefaultGenerationPrompt(language: string): string {
  const isZh = language.trim().toLowerCase().startsWith("zh");
  if (isZh) {
    return [
      "请基于代码仓库的真实实现，为本项目规划清晰的多级 Wiki 目录并撰写高质量技术文档：",
      "1. 目录规划：按逻辑层次划分 4-9 个一级章节（首章为项目总览与快速开始，多模块项目包含系统架构总览），大型子系统拆分为 2-4 级子目录。",
      "2. 内容聚焦：紧扣核心架构、模块职责、关键数据结构、核心业务流程、对外接口、配置项与常见排障点，避免空泛套话。",
      "3. 架构图表：在系统架构、模块边界和核心数据流章节中，附上基于真实代码符号的 Mermaid 图表。",
      "4. 准确简洁：所有结论须基于真实代码与行号引用（path:start-end），单篇目标 300-1200 字，代码标识符保持原样。",
    ].join("\n");
  }
  return [
    "Plan a clean multi-level Wiki catalog and write grounded technical documentation based on this repository's actual source code:",
    "1. Catalog Structure: Organize 4-9 logical top-level chapters (starting with Project Overview & Getting Started, plus System Architecture for multi-subsystem repos) and expand large subsystems into 2-4 levels.",
    "2. Technical Focus: Cover core architecture, module responsibilities, key types/data flows, public interfaces, configuration keys, and common troubleshooting pitfalls—avoid filler or generic advice.",
    "3. Diagrams: Include concise Mermaid diagrams grounded in real code symbols for architecture, module boundaries, and runtime flows.",
    "4. Accuracy & Conciseness: Ground every claim in verified code citations (path:start-end), target 300-1200 words per entry, and keep code identifiers unchanged.",
  ].join("\n");
}

export const wikiProgressTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  action: z.string(),
  phase: z.number().int(),
  parentId: z.string().default(""),
  level: z.number().int().default(0),
  order: z.number().int().default(0),
  scope: z.array(z.string()).default([]),
  read: z.array(z.string()).default([]),
  status: z.string(),
  workerId: z.string().default(""),
  durationMs: z.number().int().default(0),
  error: z.string().default(""),
});

export type WikiProgressTask = z.infer<typeof wikiProgressTaskSchema>;

export const wikiProgressSnapshotSchema = z.object({
  runId: z.string(),
  operation: z.string(),
  stage: z.string(),
  message: z.string().default(""),
  catalogDepth: z.number().int().default(0),
  catalogMaxDepth: z.number().int().default(0),
  catalogPlanned: z.number().int().default(0),
  executor: z.string().default(""),
  model: z.string().default(""),
  language: z.string().default(""),
  commit: z.string().default(""),
  branch: z.string().default(""),
  active: z.boolean(),
  started: z.string().nullable(),
  updated: z.string().nullable(),
  finished: z.string().nullable(),
  total: z.number().int(),
  completed: z.number().int(),
  running: z.number().int(),
  failed: z.number().int(),
  skipped: z.number().int(),
  pending: z.number().int(),
  percent: z.number(),
  inputTokens: z.number().int().default(0),
  cachedTokens: z.number().int().default(0),
  outputTokens: z.number().int().default(0),
  cacheHitRate: z.number().nullable(),
  stopped: z.string().default(""),
  tasks: z.array(wikiProgressTaskSchema),
});

export type WikiProgressSnapshot = z.infer<typeof wikiProgressSnapshotSchema>;

export const wikiRunEventUsageSchema = z.object({
  inputTokens: z.number().int().default(0),
  cachedInputTokens: z.number().int().default(0),
  uncachedInputTokens: z.number().int().default(0),
  cacheReadTokens: z.number().int().default(0),
  cacheWriteTokens: z.number().int().default(0),
  outputTokens: z.number().int().default(0),
  reasoningTokens: z.number().int().default(0),
  totalTokens: z.number().int().default(0),
  tokenMetering: z.string().default(""),
  estimated: z.boolean().default(false),
});

export const wikiRunEventCacheSchema = z.object({
  telemetry: z.string().default(""),
  coldStart: z.boolean().default(false),
  hitRate: z.number().nullable().default(null),
  cacheRead: z.number().int().default(0),
  cacheWrite: z.number().int().default(0),
  uncached: z.number().int().default(0),
  anomaly: z.boolean().default(false),
});

export const wikiRunLogEventSchema = z.object({
  sequence: z.number().int(),
  timestamp: z.string(),
  type: z.string(),
  runId: z.string().default(""),
  taskId: z.string().default(""),
  workerId: z.string().default(""),
  sessionId: z.string().default(""),
  requestId: z.string().default(""),
  invocationId: z.string().default(""),
  turnId: z.string().default(""),
  executor: z.string().default(""),
  requestedModel: z.string().default(""),
  observedModel: z.string().default(""),
  reasoningEffort: z.string().default(""),
  status: z.string().default(""),
  durationMs: z.number().int().default(0),
  errorCode: z.string().default(""),
  httpStatus: z.number().int().default(0),
  message: z.string().default(""),
  toolName: z.string().default(""),
  usage: wikiRunEventUsageSchema.nullable().default(null),
  cache: wikiRunEventCacheSchema.nullable().default(null),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export type WikiRunLogEvent = z.infer<typeof wikiRunLogEventSchema>;

export const wikiJobStatusRpc = defineRpc({
  name: "repowiki.job-status",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
    includeRunLogs: z.boolean().optional(),
    logRunId: z.string().optional(),
  }),
  output: z.object({
    job: wikiJobSnapshotSchema.nullable(),
    progress: wikiProgressSnapshotSchema.nullable(),
    catalogOrder: z.record(z.string(), z.number().int()).optional(),
    latestRunLogs: z.array(z.string()),
    latestRunId: z.string().optional(),
    latestRunEvents: z.array(wikiRunLogEventSchema).optional(),
    latestRunTotalEvents: z.number().int().optional(),
    serverUtcOffsetMinutes: z.number().int().optional(),
    queuedEntries: z.array(z.string()).optional(),
    lastCompletedAt: z.string().nullable().optional(),
  }),
});

export const wikiCancelJobRpc = defineRpc({
  name: "repowiki.cancel-job",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
  }),
  output: z.object({
    cancelled: z.boolean(),
  }),
});

export const detectedAgentCliSchema = z.object({
  name: z.string(),
  command: z.string(),
  available: z.string(),
});

export const wikiConfigInspectRpc = defineRpc({
  name: "repowiki.config-inspect",
  input: z.object({
    rwikiPathOverride: z.string().optional(),
    apiKeyEnvOverride: z.string().optional(),
    forceCheck: z.boolean().optional(),
  }),
  output: z.object({
    rwikiAvailable: z.boolean(),
    rwikiPath: z.string(),
    rwikiVersion: z.string(),
    rwikiLatestTag: z.string().optional(),
    rwikiLatestVersion: z.string().optional(),
    rwikiReleaseUrl: z.string().optional(),
    rwikiUpdateAvailable: z.boolean().optional(),
    rwikiCheckFromFallback: z.boolean().optional(),
    configPath: z.string(),
    configExists: z.boolean(),
    defaultExecutor: z.string(),
    configuredExecutors: z.array(z.string()),
    detectedAgents: z.array(detectedAgentCliSchema),
    envKeyName: z.string(),
    envKeyPresentInDaemon: z.boolean(),
    rawError: z.string().nullable(),
  }),
});

export const wikiRwikiStatusRpc = defineRpc({
  name: "repowiki.rwiki-status",
  input: z.object({
    rwikiPathOverride: z.string().optional(),
    forceCheck: z.boolean().optional(),
  }),
  output: z.object({
    available: z.boolean(),
    path: z.string(),
    version: z.string(),
    latestTag: z.string(),
    latestVersion: z.string(),
    releaseUrl: z.string(),
    updateAvailable: z.boolean(),
    checkedAt: z.number(),
    fromFallback: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const wikiConfigSyncRpc = defineRpc({
  name: "repowiki.config-sync",
  input: z.object({
    settings: repowikiSettingsSchema,
  }),
  output: z.object({
    ok: z.boolean(),
    configPath: z.string(),
    message: z.string(),
  }),
});

export const wikiExportResultItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  entryPrefix: z.string().default(""),
  targetDir: z.string(),
  ok: z.boolean(),
  entries: z.number().int().default(0),
  message: z.string(),
});

export type WikiExportResultItem = z.infer<typeof wikiExportResultItemSchema>;

export const wikiExportRpc = defineRpc({
  name: "repowiki.export",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
    targetDir: z.string().optional(),
    format: z.enum(["markdown", "json"]).optional(),
    splitByLanguage: z.boolean().optional(),
    mode: z.enum(["whole", "modules"]).default("whole"),
    moduleRuleIds: z.array(z.string()).optional(),
    allowOverwrite: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    targetDir: z.string(),
    message: z.string(),
    results: z.array(wikiExportResultItemSchema).optional(),
    requiresConfirmation: z.boolean().optional(),
    conflictingFiles: z.array(z.string()).optional(),
  }),
});

export const wikiHooksToggleRpc = defineRpc({
  name: "repowiki.hooks-toggle",
  input: z.object({
    rootPath: z.string(),
    enabled: z.boolean(),
    mode: z.enum(["lazy", "auto"]).default("auto"),
    language: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.string(),
    message: z.string(),
  }),
});

export const wikiInstallRwikiRpc = defineRpc({
  name: "repowiki.install-rwiki",
  input: z.object({
    method: z.enum(["release", "go"]).default("release"),
  }),
  output: z.object({
    ok: z.boolean(),
    rwikiPath: z.string(),
    rwikiVersion: z.string(),
    method: z.string(),
    message: z.string(),
  }),
});

export const paseoProviderModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  isDefault: z.boolean(),
  thinkingOptions: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
    }),
  ),
});

export const paseoProviderEntrySchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  status: z.string(),
  rwikiPreset: z.string().nullable(),
  supportsModel: z.boolean(),
  supportsReasoning: z.boolean(),
  models: z.array(paseoProviderModelSchema),
});

export type PaseoProviderEntry = z.infer<typeof paseoProviderEntrySchema>;

export const antigravityAccountOptionSchema = z.object({
  id: z.string(),
  kind: z.enum(["system", "profile"]),
  label: z.string(),
  email: z.string(),
  planName: z.string(),
  status: z.string(),
  usable: z.boolean(),
  isDefault: z.boolean(),
});

export type AntigravityAccountOption = z.infer<
  typeof antigravityAccountOptionSchema
>;

export const wikiPaseoProvidersRpc = defineRpc({
  name: "repowiki.paseo-providers",
  input: z.object({
    providerId: z.string().optional(),
  }),
  output: z.object({
    providers: z.array(paseoProviderEntrySchema),
    agyAccountsInstalled: z.boolean().default(false),
    agyDefaultAccountId: z.string().default("default"),
    agyAccounts: z.array(antigravityAccountOptionSchema).default([]),
    error: z.string().nullable(),
  }),
});

// ---------------------------------------------------------------------------
// Project-scoped Wiki Workspaces, Git Scanner, Composite Wikis & Export Rules
// ---------------------------------------------------------------------------

export const customProjectEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  addedAt: z.string(),
});
export type CustomProjectEntry = z.infer<typeof customProjectEntrySchema>;

export const projectSpaceFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  isGitRepo: z.boolean(),
  relativePath: z.string().optional(),
  addedAt: z.string(),
});
export type ProjectSpaceFolder = z.infer<typeof projectSpaceFolderSchema>;

export const compositeMemberSchema = z.object({
  id: z.string(),
  moduleName: z.string(),
  sourcePath: z.string(),
  isGitRepo: z.boolean().default(false),
  enabled: z.boolean().default(true),
  exportDir: z.string().optional(),
});
export type CompositeMember = z.infer<typeof compositeMemberSchema>;

export const compositeSpaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  mode: z.enum(["shared-parent", "composite-mirror"]),
  rootPath: z.string(),
  sharedParentRoot: z.string().optional(),
  members: z.array(compositeMemberSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CompositeSpace = z.infer<typeof compositeSpaceSchema>;

export const projectSpacesConfigSchema = z.object({
  folders: z.array(projectSpaceFolderSchema).default([]),
  composites: z.array(compositeSpaceSchema).default([]),
  lastActiveRootPath: z.string().optional(),
});
export type ProjectSpacesConfig = z.infer<typeof projectSpacesConfigSchema>;

export const moduleExportRuleSchema = z.object({
  id: z.string(),
  label: z.string(),
  entryPrefix: z.string().default(""),
  targetDir: z.string(),
  enabled: z.boolean().default(true),
});
export type ModuleExportRule = z.infer<typeof moduleExportRuleSchema>;

export const spaceExportConfigSchema = z.object({
  defaultDir: z.string().default("docs/wiki"),
  format: z.enum(["markdown", "json"]).default("markdown"),
  splitByLanguage: z.boolean().default(false),
  moduleExports: z.array(moduleExportRuleSchema).default([]),
});
export type SpaceExportConfig = z.infer<typeof spaceExportConfigSchema>;

export const scannedDirectorySchema = z.object({
  path: z.string(),
  name: z.string(),
  relativePath: z.string(),
  scanRoot: z.string(),
  isGitRepo: z.boolean(),
  branch: z.string().default(""),
  hasRwiki: z.boolean().default(false),
  depth: z.number().int().default(0),
});
export type ScannedDirectory = z.infer<typeof scannedDirectorySchema>;

export const wikiRegistryGetRpc = defineRpc({
  name: "repowiki.registry-get",
  input: z.object({}),
  output: z.object({
    customProjects: z.array(customProjectEntrySchema),
    ignoredWorkspaces: z.array(z.string()).default([]),
    projectSpaces: z.record(z.string(), projectSpacesConfigSchema),
    exportConfigs: z.record(z.string(), spaceExportConfigSchema),
  }),
});

export const wikiIgnoredWorkspacesSetRpc = defineRpc({
  name: "repowiki.ignored-workspaces-set",
  input: z.object({
    rootPath: z.string().min(1),
    ignored: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    ignored: z.boolean(),
    rootPath: z.string(),
    ignoredWorkspaces: z.array(z.string()),
  }),
});

export const wikiCustomProjectsUpsertRpc = defineRpc({
  name: "repowiki.custom-projects-upsert",
  input: z.object({
    projects: z.array(
      z.object({
        rootPath: z.string(),
        name: z.string().optional(),
      }),
    ),
  }),
  output: z.object({
    ok: z.boolean(),
    added: z.array(customProjectEntrySchema),
    errors: z.array(z.string()),
    customProjects: z.array(customProjectEntrySchema),
  }),
});

export const wikiCustomProjectsRemoveRpc = defineRpc({
  name: "repowiki.custom-projects-remove",
  input: z.object({
    id: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    customProjects: z.array(customProjectEntrySchema),
  }),
});

export const wikiScanDirectoriesRpc = defineRpc({
  name: "repowiki.scan-directories",
  input: z.object({
    paths: z.array(z.string()),
    maxDepth: z.number().int().min(1).max(5).default(3),
    includeNonGitDirectChildren: z.boolean().default(true),
  }),
  output: z.object({
    items: z.array(scannedDirectorySchema),
    errors: z.array(z.string()),
  }),
});

export const wikiProjectSpacesUpsertFoldersRpc = defineRpc({
  name: "repowiki.project-spaces-upsert-folders",
  input: z.object({
    projectRootPath: z.string(),
    folders: z.array(
      z.object({
        path: z.string(),
        name: z.string().optional(),
      }),
    ),
  }),
  output: z.object({
    ok: z.boolean(),
    errors: z.array(z.string()),
    spaces: projectSpacesConfigSchema,
  }),
});

export const wikiProjectSpacesRemoveFolderRpc = defineRpc({
  name: "repowiki.project-spaces-remove-folder",
  input: z.object({
    projectRootPath: z.string(),
    folderId: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    spaces: projectSpacesConfigSchema,
  }),
});

export const wikiProjectSpacesUpsertCompositeRpc = defineRpc({
  name: "repowiki.project-spaces-upsert-composite",
  input: z.object({
    projectRootPath: z.string(),
    id: z.string().optional(),
    name: z.string(),
    forceMirror: z.boolean().optional(),
    members: z.array(
      z.object({
        id: z.string().optional(),
        moduleName: z.string(),
        sourcePath: z.string(),
        enabled: z.boolean().default(true),
        exportDir: z.string().optional(),
      }),
    ),
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    composite: compositeSpaceSchema.nullable(),
    spaces: projectSpacesConfigSchema,
  }),
});

export const wikiProjectSpacesRemoveCompositeRpc = defineRpc({
  name: "repowiki.project-spaces-remove-composite",
  input: z.object({
    projectRootPath: z.string(),
    compositeId: z.string(),
    cleanupMirror: z.boolean().default(false),
  }),
  output: z.object({
    ok: z.boolean(),
    spaces: projectSpacesConfigSchema,
  }),
});

export const wikiProjectSpacesSetActiveRpc = defineRpc({
  name: "repowiki.project-spaces-set-active",
  input: z.object({
    projectRootPath: z.string(),
    activeRootPath: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const wikiExportConfigGetRpc = defineRpc({
  name: "repowiki.export-config-get",
  input: z.object({
    rootPath: z.string(),
  }),
  output: z.object({
    config: spaceExportConfigSchema,
    resolvedDefaultDir: z.string(),
  }),
});

export const wikiExportConfigSaveRpc = defineRpc({
  name: "repowiki.export-config-save",
  input: z.object({
    rootPath: z.string(),
    config: spaceExportConfigSchema,
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    config: spaceExportConfigSchema,
  }),
});

export const wikiHookEventSchema = z.object({
  seq: z.number().int(),
  time: z.string(),
  event: z.string(),
  head: z.string().optional(),
  prev: z.string().optional(),
  branch: z.string().optional(),
  detail: z.string().optional(),
  covered: z.boolean().default(false),
});

export type WikiHookEvent = z.infer<typeof wikiHookEventSchema>;

export const wikiAutoRunRecordSchema = z.object({
  time: z.string(),
  ok: z.boolean(),
  run: z.string().optional(),
  published: z.number().int().default(0),
  failed: z.number().int().default(0),
  stopped: z.string().optional(),
  error: z.string().optional(),
  triggerEvent: z.string().optional(),
  head: z.string().optional(),
  branch: z.string().optional(),
  durationSeconds: z.number().optional(),
  executor: z.string().optional(),
  model: z.string().optional(),
  failedTasks: z.array(z.string()).default([]),
});

export type WikiAutoRunRecord = z.infer<typeof wikiAutoRunRecordSchema>;

export const wikiPushTargetSchema = z.enum([
  "github-pages",
  "github-wiki",
  "git-sync",
]);
export type WikiPushTarget = z.infer<typeof wikiPushTargetSchema>;

export const wikiPushTriggerSchema = z.enum([
  "manual",
  "auto-job",
  "auto-hook",
  "auto-sync",
]);
export type WikiPushTrigger = z.infer<typeof wikiPushTriggerSchema>;

export const wikiPushHistoryRecordSchema = z.object({
  id: z.string(),
  time: z.string(),
  target: wikiPushTargetSchema,
  trigger: wikiPushTriggerSchema,
  ok: z.boolean(),
  changed: z.boolean().nullable().default(null),
  pages: z.number().int().nullable().default(null),
  branch: z.string().nullable().default(null),
  commit: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  runId: z.string().nullable().default(null),
  durationMs: z.number().int().nullable().default(null),
  message: z.string(),
});

export type WikiPushHistoryRecord = z.infer<typeof wikiPushHistoryRecordSchema>;

export const wikiTriggerHistoryRpc = defineRpc({
  name: "repowiki.trigger-history",
  input: z.object({
    rootPath: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    hooksMode: z.string(),
    complete: z.boolean(),
    coversProject: z.boolean(),
    autoUpdateConfigured: z.boolean(),
    autoRunning: z.boolean(),
    pendingEvents: z.number().int(),
    hooksDir: z.string(),
    stateDir: z.string(),
    lastUpdateMark: z
      .object({
        seq: z.number().int(),
        head: z.string().optional(),
        time: z.string(),
        by: z.string(),
      })
      .nullable(),
    events: z.array(wikiHookEventSchema),
    autoHistory: z.array(wikiAutoRunRecordSchema),
    pushHistory: z.array(wikiPushHistoryRecordSchema).default([]),
    logTail: z.string(),
  }),
});

export const wikiTriggerAutoUpdateRpc = defineRpc({
  name: "repowiki.trigger-auto-update",
  input: z.object({
    rootPath: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    triggered: z.boolean(),
    alreadyRunning: z.boolean(),
    message: z.string(),
  }),
});

export const wikiChatDiffLineSchema = z.object({
  type: z.enum(["context", "add", "remove"]),
  text: z.string(),
});

export type WikiChatDiffLine = z.infer<typeof wikiChatDiffLineSchema>;

export const wikiChatProposalSchema = z.object({
  id: z.string(),
  kind: z.enum(["edit_entry", "create_entry", "refresh_entry"]),
  entryId: z.string(),
  title: z.string(),
  summary: z.string(),
  status: z.enum(["pending", "applied", "discarded", "reverted"]),
  diffLines: z.array(wikiChatDiffLineSchema),
  addedLines: z.number().int().default(0),
  removedLines: z.number().int().default(0),
  appliedAt: z.string().nullable().default(null),
  verifyOk: z.boolean().nullable().default(null),
  verifyMessage: z.string().nullable().default(null),
  canRevert: z.boolean().default(false),
});

export type WikiChatProposal = z.infer<typeof wikiChatProposalSchema>;

export const wikiChatToolTraceSchema = z.object({
  name: z.string(),
  summary: z.string(),
  ok: z.boolean(),
});

export type WikiChatToolTrace = z.infer<typeof wikiChatToolTraceSchema>;

export const wikiChatSendRpc = defineRpc({
  name: "repowiki.chat-send",
  input: z.object({
    sessionId: z.string().min(1).max(128),
    rootPath: z.string().min(1),
    language: z.string().optional(),
    activeEntryId: z.string().nullable().optional(),
    message: z.string().min(1).max(16_000),
    autoApply: z.boolean().default(false),
  }),
  output: z.object({
    ok: z.boolean(),
    sessionId: z.string(),
    reply: z.string(),
    engine: z.string(),
    model: z.string(),
    toolTraces: z.array(wikiChatToolTraceSchema),
    proposals: z.array(wikiChatProposalSchema),
    error: z.string().nullable(),
  }),
});

export const wikiChatProposalActionRpc = defineRpc({
  name: "repowiki.chat-proposal-action",
  input: z.object({
    sessionId: z.string().min(1).max(128),
    proposalId: z.string().min(1).max(128),
    action: z.enum(["apply", "discard", "revert"]),
  }),
  output: z.object({
    ok: z.boolean(),
    proposal: wikiChatProposalSchema.nullable(),
    message: z.string(),
    refreshTriggered: z.boolean().optional(),
  }),
});

export const wikiChatResetRpc = defineRpc({
  name: "repowiki.chat-reset",
  input: z.object({
    sessionId: z.string().min(1).max(128),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const wikiGithubSyncStatusRpc = defineRpc({
  name: "repowiki.github-sync-status",
  input: z.object({
    rootPath: z.string().min(1),
    probeRemote: z.boolean().optional(),
  }),
  output: z.object({
    isGitRepo: z.boolean(),
    remoteUrl: z.string(),
    isGithubRemote: z.boolean(),
    ownerRepo: z.string(),
    wikiUrl: z.string(),
    defaultBranch: z.string(),
    workflowRelPath: z.string(),
    workflowExists: z.boolean(),
    workflowTracked: z.boolean(),
    workflowDirty: z.boolean(),
    uncommittedKnowledgeCount: z.number().int(),
    wikiRepoInitialized: z.boolean().nullable(),
    hasKnowledge: z.boolean(),
    autoPushEnabled: z.boolean(),
    lastPushAt: z.string().nullable(),
    lastPushOk: z.boolean().nullable(),
    lastPushMessage: z.string().nullable(),
    lastPushPages: z.number().int().nullable(),
  }),
});

export const wikiGithubSyncInstallRpc = defineRpc({
  name: "repowiki.github-sync-install",
  input: z.object({
    rootPath: z.string().min(1),
    branches: z.array(z.string()).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    workflowPath: z.string(),
    workflowRelPath: z.string(),
    branches: z.array(z.string()),
    wikiUrl: z.string(),
    message: z.string(),
  }),
});

export const wikiGithubSyncPushRpc = defineRpc({
  name: "repowiki.github-sync-push",
  input: z.object({
    rootPath: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    changed: z.boolean(),
    pages: z.number().int(),
    wikiUrl: z.string(),
    wikiNotInitialized: z.boolean(),
    message: z.string(),
  }),
});

export const wikiGithubSyncAutoPushRpc = defineRpc({
  name: "repowiki.github-sync-autopush",
  input: z.object({
    rootPath: z.string().min(1),
    enabled: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    enabled: z.boolean(),
  }),
});

export const wikiGithubPagesStatusRpc = defineRpc({
  name: "repowiki.github-pages-status",
  input: z.object({
    rootPath: z.string().min(1),
    probeRemote: z.boolean().optional(),
  }),
  output: z.object({
    isGitRepo: z.boolean(),
    remoteUrl: z.string(),
    isGithubRemote: z.boolean(),
    ownerRepo: z.string(),
    defaultBranch: z.string(),
    pagesBranch: z.string(),
    expectedPagesUrl: z.string(),
    pagesEnabled: z.boolean().nullable(),
    pagesUrl: z.string(),
    pagesSourceBranch: z.string().nullable(),
    pagesBuildType: z.string().nullable(),
    ghCliAvailable: z.boolean(),
    ghAuthenticated: z.boolean(),
    hasKnowledge: z.boolean(),
    workflowRelPath: z.string(),
    workflowExists: z.boolean(),
    autoPublishEnabled: z.boolean(),
    lastPublishAt: z.string().nullable(),
    lastPublishOk: z.boolean().nullable(),
    lastPublishUrl: z.string().nullable(),
    lastPublishMessage: z.string().nullable(),
    lastPublishPages: z.number().int().nullable(),
  }),
});

export const wikiGithubPagesPublishRpc = defineRpc({
  name: "repowiki.github-pages-publish",
  input: z.object({
    rootPath: z.string().min(1),
    branch: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    changed: z.boolean(),
    pages: z.number().int(),
    pagesUrl: z.string(),
    apiEnabled: z.boolean(),
    alreadyEnabled: z.boolean(),
    message: z.string(),
  }),
});

export const wikiGithubPagesAutoPublishRpc = defineRpc({
  name: "repowiki.github-pages-autopublish",
  input: z.object({
    rootPath: z.string().min(1),
    enabled: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    enabled: z.boolean(),
  }),
});

export const wikiGithubPagesInstallWorkflowRpc = defineRpc({
  name: "repowiki.github-pages-install-workflow",
  input: z.object({
    rootPath: z.string().min(1),
    branches: z.array(z.string()).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    workflowPath: z.string(),
    workflowRelPath: z.string(),
    branches: z.array(z.string()),
    pagesUrl: z.string(),
    message: z.string(),
  }),
});

export const wikiStatsCategorySchema = z.object({
  id: z.string(),
  label: z.string(),
  articles: z.number().int(),
  chars: z.number().int(),
  bytes: z.number().int(),
});

export const wikiStatsTopArticleSchema = z.object({
  id: z.string(),
  title: z.string(),
  chars: z.number().int(),
  lines: z.number().int(),
  mermaidCount: z.number().int(),
});

export const wikiStatsModelRowSchema = z.object({
  model: z.string(),
  reasoningEffort: z.string(),
  executor: z.string(),
  runs: z.number().int(),
  published: z.number().int(),
  failed: z.number().int(),
  seconds: z.number(),
  promptTokens: z.number().int(),
  cachedTokens: z.number().int(),
  uncachedInputTokens: z.number().int(),
  completionTokens: z.number().int(),
  reasoningTokens: z.number().int(),
  totalTokens: z.number().int(),
  cacheHitRate: z.number().nullable(),
  outputTokensPerSec: z.number().nullable(),
});

export const wikiStatsRunRowSchema = z.object({
  runId: z.string(),
  operation: z.string(),
  status: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  seconds: z.number(),
  executor: z.string(),
  requestedModel: z.string(),
  observedModel: z.string(),
  reasoningEffort: z.string(),
  concurrency: z.number().int(),
  planned: z.number().int(),
  published: z.number().int(),
  failed: z.number().int(),
  promptTokens: z.number().int(),
  cachedTokens: z.number().int(),
  uncachedInputTokens: z.number().int(),
  completionTokens: z.number().int(),
  reasoningTokens: z.number().int(),
  totalTokens: z.number().int(),
  cacheHitRate: z.number().nullable(),
  cacheTelemetry: z.string(),
  innerTurns: z.number().int(),
  toolCalls: z.number().int(),
  outputTokensPerSec: z.number().nullable(),
});

export const wikiStatsRpc = defineRpc({
  name: "repowiki.stats",
  input: z.object({
    rootPath: z.string().min(1),
    language: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    rootPath: z.string(),
    language: z.string(),
    generatedAt: z.string(),
    configured: z.object({
      executor: z.string(),
      model: z.string(),
      reasoningEffort: z.string(),
      concurrency: z.number().int(),
    }),
    content: z.object({
      totalArticles: z.number().int(),
      freshArticles: z.number().int(),
      staleArticles: z.number().int(),
      unknownArticles: z.number().int(),
      invalidArticles: z.number().int(),
      totalChars: z.number().int(),
      totalWords: z.number().int(),
      totalLines: z.number().int(),
      totalBytes: z.number().int(),
      avgCharsPerArticle: z.number().int(),
      mermaidCount: z.number().int(),
      codeBlockCount: z.number().int(),
      citationCount: z.number().int(),
      latestUpdatedAt: z.string().nullable(),
      coverage: z
        .object({
          codeFiles: z.number().int(),
          coveredFiles: z.number().int(),
          percent: z.number().int(),
        })
        .nullable(),
      categories: z.array(wikiStatsCategorySchema),
      topArticles: z.array(wikiStatsTopArticleSchema),
    }),
    tokens: z.object({
      totalRuns: z.number().int(),
      completedRuns: z.number().int(),
      failedRuns: z.number().int(),
      activeRuns: z.number().int(),
      totalPublished: z.number().int(),
      totalFailedTasks: z.number().int(),
      totalSeconds: z.number(),
      totalPromptTokens: z.number().int(),
      totalCachedTokens: z.number().int(),
      totalCacheWriteTokens: z.number().int(),
      totalUncachedInputTokens: z.number().int(),
      totalCompletionTokens: z.number().int(),
      totalReasoningTokens: z.number().int(),
      totalTokens: z.number().int(),
      totalInnerTurns: z.number().int(),
      totalToolCalls: z.number().int(),
      overallCacheHitRate: z.number().nullable(),
      measuredRuns: z.number().int(),
      unmeasuredRuns: z.number().int(),
    }),
    speed: z.object({
      outputTokensPerSec: z.number().nullable(),
      totalTokensPerSec: z.number().nullable(),
      avgSecondsPerArticle: z.number().nullable(),
      articlesPerHour: z.number().nullable(),
      charsPerMinute: z.number().nullable(),
    }),
    models: z.array(wikiStatsModelRowSchema),
    recentRuns: z.array(wikiStatsRunRowSchema),
  }),
});

export type WikiStatsOutput = z.infer<typeof wikiStatsRpc.output>;

// ─── Generic Git Wiki Sync, Branch Hooks, Conflict Resolution & Preview ───

export const gitSyncModeSchema = z.enum(["local", "in-repo", "git-branch"]);
export type GitSyncMode = z.infer<typeof gitSyncModeSchema>;

export const gitSyncTargetTypeSchema = z.enum([
  "same-repo-branch",
  "external-repo",
]);
export type GitSyncTargetType = z.infer<typeof gitSyncTargetTypeSchema>;

export const gitSyncRoleSchema = z.enum(["reader", "maintainer", "publisher"]);
export type GitSyncRole = z.infer<typeof gitSyncRoleSchema>;

export const gitSyncEffectiveConfigSchema = z.object({
  mode: gitSyncModeSchema,
  targetType: gitSyncTargetTypeSchema,
  remote: z.string(),
  remoteUrl: z.string(),
  branch: z.string(),
  sourceBranch: z.string(),
  hookBranches: z.array(z.string()),
  role: gitSyncRoleSchema,
  autoPull: z.boolean(),
  autoUpdate: z.boolean(),
  autoEvolve: z.boolean(),
  autoPush: z.boolean(),
  autoCheckRemote: z.boolean(),
  autoCommitInRepo: z.boolean(),
  excludeLocally: z.boolean(),
});

export type GitSyncEffectiveConfig = z.infer<
  typeof gitSyncEffectiveConfigSchema
>;

export const gitSyncStatusReportSchema = z.object({
  wikiStorage: z.string(),
  wikiRemote: z.string().default(""),
  wikiBranch: z.string().default(""),
  remoteHost: z.string().default(""),
  sourceBranch: z.string().default(""),
  sourceCommit: z.string().default(""),
  currentBranch: z.string().default(""),
  currentCommit: z.string().default(""),
  onSourceBranch: z.boolean().default(true),
  role: z.string().default("maintainer"),
  status: z.string().default("synced"),
  pages: z.number().int().default(0),
  behindCommits: z.number().int().default(0),
  divergedCommits: z.number().int().default(0),
  affectedPages: z.number().int().default(0),
  affectedEntries: z.array(z.string()).default([]),
  newModules: z.number().int().default(0),
  changedFiles: z.array(z.string()).default([]),
  forceRegenerate: z.array(z.string()).default([]),
  previewEntries: z.array(z.string()).default([]),
  localModified: z.boolean().default(false),
  remoteUpdateAvailable: z.boolean().default(false),
  mergeInProgress: z.boolean().default(false),
  conflictedFiles: z.array(z.string()).default([]),
  updating: z.boolean().default(false),
  remoteCommit: z.string().default(""),
  manifestGeneratedAt: z.string().default(""),
  catalogVersion: z.number().int().default(0),
});

export type GitSyncStatusReport = z.infer<typeof gitSyncStatusReportSchema>;

export const gitMergeStatusSchema = z.object({
  currentBranch: z.string().default(""),
  mergeDriverInstalled: z.boolean().default(false),
  gitattributesConfigured: z.boolean().default(false),
  mergeInProgress: z.boolean().default(false),
  conflictedManaged: z.array(z.string()).default([]),
  conflictedUnmanaged: z.array(z.string()).default([]),
  conflictedMetadata: z.array(z.string()).default([]),
  forceRegenerate: z.array(z.string()).default([]),
});

export type GitMergeStatus = z.infer<typeof gitMergeStatusSchema>;

export const gitManualConflictSchema = z.object({
  path: z.string(),
  entryId: z.string().default(""),
  title: z.string().default(""),
  base: z.string().default(""),
  ours: z.string().default(""),
  theirs: z.string().default(""),
  current: z.string().default(""),
});

export type GitManualConflict = z.infer<typeof gitManualConflictSchema>;

export const gitSyncHistoryCommitSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  date: z.string(),
  author: z.string(),
  message: z.string(),
});

export type GitSyncHistoryCommit = z.infer<typeof gitSyncHistoryCommitSchema>;

export const gitSyncMigrationCheckSchema = z.object({
  currentMode: z.string(),
  targetMode: z.string(),
  trackedWikiFiles: z.array(z.string()).default([]),
  dirtyWikiFiles: z.array(z.string()).default([]),
  suggestedCommands: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
  safe: z.boolean(),
});

export type GitSyncMigrationCheck = z.infer<typeof gitSyncMigrationCheckSchema>;

export const wikiGitSyncStatusRpc = defineRpc({
  name: "repowiki.git-sync-status",
  input: z.object({
    rootPath: z.string().min(1),
    checkRemote: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    report: gitSyncStatusReportSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const wikiGitSyncConfigGetRpc = defineRpc({
  name: "repowiki.git-sync-config-get",
  input: z.object({
    rootPath: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    config: gitSyncEffectiveConfigSchema.nullable(),
    remotes: z.array(z.string()).default([]),
    remoteHost: z.string().default(""),
    repoLabel: z.string().default(""),
    currentBranch: z.string().default(""),
    mergeStatus: gitMergeStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const wikiGitSyncConfigSaveRpc = defineRpc({
  name: "repowiki.git-sync-config-save",
  input: z.object({
    rootPath: z.string().min(1),
    config: gitSyncEffectiveConfigSchema,
    applyHooks: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    config: gitSyncEffectiveConfigSchema.nullable(),
    hookWarning: z.string().default(""),
    error: z.string().nullable(),
  }),
});

export const wikiGitSyncTestRpc = defineRpc({
  name: "repowiki.git-sync-test",
  input: z.object({
    rootPath: z.string().min(1),
    mode: gitSyncModeSchema.optional(),
    targetType: gitSyncTargetTypeSchema.optional(),
    remote: z.string().optional(),
    remoteUrl: z.string().optional(),
    branch: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    remoteUrl: z.string().default(""),
    branch: z.string().default(""),
    branchExists: z.boolean().default(false),
    message: z.string(),
  }),
});

export const wikiGitSyncPullRpc = defineRpc({
  name: "repowiki.git-sync-pull",
  input: z.object({
    rootPath: z.string().min(1),
    force: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.string().default(""),
    remoteCommit: z.string().default(""),
    updatedFiles: z.array(z.string()).default([]),
    removedFiles: z.array(z.string()).default([]),
    conflicts: z.array(z.string()).default([]),
    preservedLocal: z.array(z.string()).default([]),
    message: z.string(),
  }),
});

export const wikiGitSyncPushRpc = defineRpc({
  name: "repowiki.git-sync-push",
  input: z.object({
    rootPath: z.string().min(1),
    dryRun: z.boolean().optional(),
    message: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.string().default(""),
    commit: z.string().default(""),
    branch: z.string().default(""),
    filesPushed: z.number().int().default(0),
    preservedRemote: z.array(z.string()).default([]),
    conflicts: z.array(z.string()).default([]),
    message: z.string(),
  }),
});

export const wikiGitSyncRunRpc = defineRpc({
  name: "repowiki.git-sync-run",
  input: z.object({
    rootPath: z.string().min(1),
    dryRun: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.string().default(""),
    role: z.string().default(""),
    message: z.string(),
  }),
});

export const wikiGitSyncHistoryRpc = defineRpc({
  name: "repowiki.git-sync-history",
  input: z.object({
    rootPath: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.string().default(""),
    branch: z.string().default(""),
    commits: z.array(gitSyncHistoryCommitSchema).default([]),
    error: z.string().nullable(),
  }),
});

export const wikiGitSyncMigrateCheckRpc = defineRpc({
  name: "repowiki.git-sync-migrate-check",
  input: z.object({
    rootPath: z.string().min(1),
    targetMode: gitSyncModeSchema,
  }),
  output: z.object({
    ok: z.boolean(),
    check: gitSyncMigrationCheckSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const wikiGitSyncPreviewRpc = defineRpc({
  name: "repowiki.git-sync-preview",
  input: z.object({
    rootPath: z.string().min(1),
    action: z.enum(["status", "generate", "clean"]),
  }),
  output: z.object({
    ok: z.boolean(),
    branch: z.string().default(""),
    sourceBranch: z.string().default(""),
    divergedCommits: z.number().int().default(0),
    affectedEntries: z.array(z.string()).default([]),
    changedFiles: z.array(z.string()).default([]),
    previewEntries: z.array(z.string()).default([]),
    published: z.number().int().default(0),
    message: z.string(),
  }),
});

export const wikiGitMergeStatusRpc = defineRpc({
  name: "repowiki.git-merge-status",
  input: z.object({
    rootPath: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    status: gitMergeStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const wikiGitMergeSetupRpc = defineRpc({
  name: "repowiki.git-merge-setup",
  input: z.object({
    rootPath: z.string().min(1),
    uninstall: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    status: gitMergeStatusSchema.nullable(),
    message: z.string(),
  }),
});

export const wikiGitMergeResolveRpc = defineRpc({
  name: "repowiki.git-merge-resolve",
  input: z.object({
    rootPath: z.string().min(1),
    applyPath: z.string().optional(),
    content: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    resolved: z.array(z.string()).default([]),
    forceRegenerate: z.array(z.string()).default([]),
    manualRequired: z.array(gitManualConflictSchema).default([]),
    needsUpdate: z.boolean().default(false),
    applied: z.string().optional(),
    message: z.string(),
  }),
});
