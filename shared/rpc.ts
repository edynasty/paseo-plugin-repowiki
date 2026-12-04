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
    intro: z.array(wikiCatalogEntrySchema),
    catalog: z.array(wikiCatalogGroupSchema),
    runs: z.array(wikiRunSummarySchema),
    activeRunId: z.string(),
    hooksMode: z.string(),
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
  status: z.enum(["idle", "running", "succeeded", "failed", "cancelled"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  summary: z.string(),
  outputTail: z.string(),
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
    autoGenerate: z.boolean().optional(),
  }),
  output: wikiJobSnapshotSchema,
});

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

export const wikiJobStatusRpc = defineRpc({
  name: "repowiki.job-status",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
    includeRunLogs: z.boolean().optional(),
  }),
  output: z.object({
    job: wikiJobSnapshotSchema.nullable(),
    progress: wikiProgressSnapshotSchema.nullable(),
    catalogOrder: z.record(z.string(), z.number().int()).optional(),
    latestRunLogs: z.array(z.string()),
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
  }),
  output: z.object({
    rwikiAvailable: z.boolean(),
    rwikiPath: z.string(),
    rwikiVersion: z.string(),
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

export const wikiExportRpc = defineRpc({
  name: "repowiki.export",
  input: z.object({
    rootPath: z.string(),
    language: z.string().optional(),
    targetDir: z.string().optional(),
    format: z.enum(["markdown", "json"]).default("markdown"),
  }),
  output: z.object({
    ok: z.boolean(),
    targetDir: z.string(),
    message: z.string(),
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
    method: z.enum(["auto", "release", "go"]).default("auto"),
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

export const wikiPaseoProvidersRpc = defineRpc({
  name: "repowiki.paseo-providers",
  input: z.object({
    providerId: z.string().optional(),
  }),
  output: z.object({
    providers: z.array(paseoProviderEntrySchema),
    error: z.string().nullable(),
  }),
});
