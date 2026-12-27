import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type {
  PluginHandlerContext,
  PluginSettings,
} from "@getpaseo/plugin/server";
import {
  PASEO_PROVIDER_TO_RWIKI,
  type repowikiSettingsSchema,
  type RepoWikiSettingsValues,
} from "../shared/settings";
import type {
  PaseoProviderEntry,
  ProjectWikiSummary,
  wikiCancelJobRpc,
  wikiConfigInspectRpc,
  wikiConfigSyncRpc,
  wikiCustomProjectsRemoveRpc,
  wikiCustomProjectsUpsertRpc,
  wikiExportConfigGetRpc,
  wikiExportConfigSaveRpc,
  wikiExportRpc,
  wikiGithubPagesAutoPublishRpc,
  wikiGithubPagesInstallWorkflowRpc,
  wikiGithubPagesPublishRpc,
  wikiGithubPagesStatusRpc,
  wikiGithubSyncAutoPushRpc,
  wikiGithubSyncInstallRpc,
  wikiGithubSyncPushRpc,
  wikiGithubSyncStatusRpc,
  wikiGitMergeResolveRpc,
  wikiGitMergeSetupRpc,
  wikiGitMergeStatusRpc,
  wikiGitSyncConfigGetRpc,
  wikiGitSyncConfigSaveRpc,
  wikiGitSyncHistoryRpc,
  wikiGitSyncMigrateCheckRpc,
  wikiGitSyncPreviewRpc,
  wikiGitSyncPullRpc,
  wikiGitSyncPushRpc,
  wikiGitSyncRunRpc,
  wikiGitSyncStatusRpc,
  wikiGitSyncTestRpc,
  wikiHooksToggleRpc,
  wikiIgnoredWorkspacesSetRpc,
  wikiInstallRwikiRpc,
  wikiJobStatusRpc,
  wikiOverviewRpc,
  wikiPaseoProvidersRpc,
  wikiProjectSpacesRemoveCompositeRpc,
  wikiProjectSpacesRemoveFolderRpc,
  wikiProjectSpacesSetActiveRpc,
  wikiProjectSpacesUpsertCompositeRpc,
  wikiProjectSpacesUpsertFoldersRpc,
  wikiProjectsSummaryRpc,
  wikiReadRpc,
  wikiRegistryGetRpc,
  wikiRunActionRpc,
  WikiRunLogEvent,
  wikiRwikiStatusRpc,
  wikiScanDirectoriesRpc,
  wikiSearchRpc,
  wikiStatsRpc,
  wikiTriggerAutoUpdateRpc,
  wikiTriggerHistoryRpc,
  wikiVerifyRpc,
} from "../shared/rpc";
import { listAntigravityAccounts } from "./agy-accounts";
import type { HookAutoSyncWatcher } from "./auto-sync-watcher";
import {
  prepareCompositeForRun,
  removeCompositeSpace,
  upsertCompositeSpace,
} from "./composite-workspace";
import {
  assertSafeTargetDirRoot,
  resolveExportTargetDir,
  runWikiExport,
  validateExportTargetDir,
} from "./export-engine";
import {
  inspectGithubPagesSync,
  installGithubPagesWorkflow,
  publishGithubPagesNow,
} from "./github-pages-sync";
import {
  inspectGithubWikiSync,
  installGithubWikiSyncWorkflow,
  pushGithubWikiNow,
} from "./github-wiki-sync";
import {
  checkGitSyncMigration,
  getGitMergeStatus,
  getGitSyncConfig,
  getGitSyncHistory,
  getGitSyncStatus,
  resolveGitMergeConflicts,
  runGitSyncOrchestrate,
  runGitSyncPreview,
  runGitSyncPull,
  runGitSyncPush,
  saveGitSyncConfig,
  setupGitMergeDriver,
  testGitSyncConnection,
} from "./git-sync";
import { computeWikiStats } from "./stats";
import {
  getSecondaryLangWorkspaceDir,
  listAvailableLanguages,
  makeJobKey,
  prepareSecondaryLangWorkspace,
  resolveWikiTarget,
} from "./lang-workspace";
import {
  buildAugmentedEnv,
  checkLatestRwikiRelease,
  entryExistsOnDisk,
  execRwiki,
  getDefaultSettings,
  getRwikiConfigPath,
  getRwikiStatus,
  inspectRwikiCatalogAndPlan,
  installRwikiBinary,
  isRwikiUpdateAvailable,
  parseJsonSafe,
  redactSecrets,
  resolveEffectiveLastAutoOk,
  resolveRelatedEntries,
  resolveRwikiBinary,
  scanKnowledgeEntryMeta,
  syncSettingsToRwikiConfig,
  type WikiJobManager,
} from "./rwiki";
import {
  findCompositeByRootPath,
  getCustomGenerationPrompt,
  getGithubWikiSyncRecord,
  getPushHistory,
  getSpaceExportConfig,
  readWorkspaceRegistry,
  removeCustomProject,
  removeProjectSpaceFolder,
  saveSpaceExportConfig,
  scanDirectories,
  setCustomGenerationPrompt,
  setGithubPagesAutoPublish,
  setGithubWikiAutoPush,
  setProjectActiveSpace,
  setWorkspaceIgnored,
  upsertCustomProjects,
  upsertProjectSpaceFolders,
} from "./workspace-registry";

const EMPTY_COUNTS = {
  total: 0,
  fresh: 0,
  stale: 0,
  unknown: 0,
  invalid: 0,
};

async function readCurrentSettings(
  settingsHandle: PluginSettings<typeof repowikiSettingsSchema>,
): Promise<RepoWikiSettingsValues> {
  const state = await settingsHandle.read();
  if (state.status === "ready") {
    return state.values;
  }
  return getDefaultSettings();
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export function validateEntryId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Entry ID cannot be empty");
  }
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.includes("\0") ||
    trimmed.includes("\\")
  ) {
    throw new Error(`Invalid entry ID: ${raw}`);
  }
  const parts = trimmed.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      throw new Error(`Invalid entry ID segment: ${raw}`);
    }
  }
  return trimmed;
}

export function validateLanguageParam(raw?: string): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,8})*$/.test(trimmed)) {
    throw new Error(`Invalid language tag: ${raw}`);
  }
  return trimmed;
}

async function getLatestWikiUpdatedAt(rootPath: string): Promise<string | null> {
  const candidates = [
    path.join(rootPath, ".rwiki", "knowledge"),
    path.join(rootPath, ".rwiki"),
  ];
  let latestMs = 0;

  const scanDir = async (dir: string, depth: number) => {
    if (depth > 3) return;
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await scanDir(full, depth + 1);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          const st = await fs.lstat(full);
          if (!st.isSymbolicLink() && st.isFile() && st.mtimeMs > latestMs) {
            latestMs = st.mtimeMs;
          }
        }
      }
    } catch {
      // ignore unreadable directories
    }
  };

  for (const dir of candidates) {
    try {
      const st = await fs.lstat(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
      if (dir.endsWith("knowledge")) {
        await scanDir(dir, 0);
      }
    } catch {
      // ignore missing/unreadable directories
    }
  }

  return latestMs > 0 ? new Date(latestMs).toISOString() : null;
}

interface RawCounts {
  total?: number;
  fresh?: number;
  stale?: number;
  unknown?: number;
  invalid?: number;
}

function normalizeCounts(raw?: RawCounts | null) {
  return {
    total: Number(raw?.total ?? 0),
    fresh: Number(raw?.fresh ?? 0),
    stale: Number(raw?.stale ?? 0),
    unknown: Number(raw?.unknown ?? 0),
    invalid: Number(raw?.invalid ?? 0),
  };
}

interface RawRunSummaryTask {
  id?: string;
  status?: string;
  error?: string;
  errorCode?: string;
}

interface RawRunSummaryFile {
  executor?: string;
  requestedModel?: string;
  observedModel?: string;
  seconds?: number;
  tasks?: RawRunSummaryTask[];
}

const SAFE_RUN_ID_RE = /^[A-Za-z0-9._-]+$/;

async function readRunSummarySafe(
  stateDir: string,
  runId: string,
): Promise<RawRunSummaryFile | null> {
  if (!stateDir || !runId || !SAFE_RUN_ID_RE.test(runId)) return null;
  try {
    const runsBase = await fs.realpath(path.join(stateDir, "runs"));
    const summaryPath = path.resolve(runsBase, runId, "summary.json");
    const rel = path.relative(runsBase, summaryPath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const st = await fs.lstat(summaryPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) {
      return null;
    }
    const raw = await fs.readFile(summaryPath, "utf8");
    return parseJsonSafe<RawRunSummaryFile>(raw);
  } catch {
    return null;
  }
}

export function createHandlers(
  settingsHandle: PluginSettings<typeof repowikiSettingsSchema>,
  jobManager: WikiJobManager,
  autoSyncWatcher?: HookAutoSyncWatcher,
) {
  return {
    async projectsSummary(
      input: RpcInput<typeof wikiProjectsSummaryRpc>,
    ): Promise<RpcOutput<typeof wikiProjectsSummaryRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      const summaries: Record<string, ProjectWikiSummary> = {};
      const uniqueRoots = [...new Set(input.roots.filter(Boolean))];

      const readActiveProgress = async (
        effectiveRoot: string,
      ): Promise<{
        active: boolean;
        language: string;
        completed: number;
        total: number;
        stage: string;
      } | null> => {
        if (!bin.available) return null;
        if (!(await pathExists(path.join(effectiveRoot, ".rwiki")))) return null;
        try {
          const progRes = await execRwiki(
            bin.path,
            ["-C", effectiveRoot, "--json", "progress"],
            { timeoutMs: 2_500, allowNonZero: true },
          );
          if (progRes.exitCode !== 0 || !progRes.stdout.trim()) return null;
          const parsed = parseJsonSafe<{
            progress?: {
              active?: boolean;
              language?: string;
              completed?: number;
              total?: number;
              stage?: string;
            } | null;
          }>(progRes.stdout);
          const p = parsed?.progress;
          if (!p) return null;
          return {
            active: Boolean(p.active),
            language: String(p.language ?? ""),
            completed: Number(p.completed ?? 0),
            total: Number(p.total ?? 0),
            stage: String(p.stage ?? ""),
          };
        } catch {
          return null;
        }
      };

      const detectActiveGeneration = async (
        rootPath: string,
      ): Promise<{
        generating: boolean;
        generatingLanguage: string | null;
        generatingCompleted: number;
        generatingTotal: number;
        generatingStage: string;
      }> => {
        const runningJobs = jobManager.getActiveJobsForRoot(rootPath);
        if (runningJobs.length > 0) {
          const activeJob = runningJobs[0]!;
          const prog = await readActiveProgress(activeJob.effectiveRoot);
          return {
            generating: true,
            generatingLanguage: prog?.language || activeJob.language || null,
            generatingCompleted: prog?.completed ?? 0,
            generatingTotal: prog?.total ?? 0,
            generatingStage: prog?.stage || "initializing",
          };
        }

        if (!bin.available) {
          return {
            generating: false,
            generatingLanguage: null,
            generatingCompleted: 0,
            generatingTotal: 0,
            generatingStage: "",
          };
        }

        const { primaryLanguage, availableLanguages } =
          await listAvailableLanguages(rootPath);
        for (const lang of availableLanguages) {
          const effectiveRoot =
            lang === primaryLanguage
              ? rootPath
              : await getSecondaryLangWorkspaceDir(rootPath, lang);
          const prog = await readActiveProgress(effectiveRoot);
          if (prog?.active) {
            return {
              generating: true,
              generatingLanguage: prog.language || lang,
              generatingCompleted: prog.completed,
              generatingTotal: prog.total,
              generatingStage: prog.stage || "generating",
            };
          }
        }

        return {
          generating: false,
          generatingLanguage: null,
          generatingCompleted: 0,
          generatingTotal: 0,
          generatingStage: "",
        };
      };

      await Promise.all(
        uniqueRoots.map(async (rootPath) => {
          const exists = await pathExists(rootPath);
          if (!exists) {
            summaries[rootPath] = {
              rootPath,
              exists: false,
              initialized: false,
              counts: { ...EMPTY_COUNTS },
              plan: null,
              updatedAt: null,
              error: null,
              generating: false,
              generatingLanguage: null,
              generatingCompleted: 0,
              generatingTotal: 0,
              generatingStage: "",
            };
            return;
          }

          const [hasRwikiDir, genState] = await Promise.all([
            pathExists(path.join(rootPath, ".rwiki")),
            detectActiveGeneration(rootPath),
          ]);
          if (!hasRwikiDir) {
            summaries[rootPath] = {
              rootPath,
              exists: true,
              initialized: false,
              counts: { ...EMPTY_COUNTS },
              plan: null,
              updatedAt: null,
              error: null,
              ...genState,
            };
            return;
          }

          const updatedAt = await getLatestWikiUpdatedAt(rootPath);

          if (!bin.available) {
            summaries[rootPath] = {
              rootPath,
              exists: true,
              initialized: true,
              counts: { ...EMPTY_COUNTS },
              plan: null,
              updatedAt,
              error: "rwiki binary not found",
              ...genState,
            };
            return;
          }

          try {
            const res = await execRwiki(
              bin.path,
              ["-C", rootPath, "--json", "overview"],
              { timeoutMs: 8_000, allowNonZero: true },
            );
            const parsed = parseJsonSafe<{
              project?: { initialized?: boolean };
              knowledge?: RawCounts;
            }>(res.stdout);

            if (!parsed) {
              summaries[rootPath] = {
                rootPath,
                exists: true,
                initialized: hasRwikiDir,
                counts: { ...EMPTY_COUNTS },
                plan: null,
                updatedAt,
                error: (res.stderr || res.stdout).trim() || "Failed to parse rwiki overview",
                ...genState,
              };
              return;
            }

            summaries[rootPath] = {
              rootPath,
              exists: true,
              initialized: Boolean(parsed.project?.initialized ?? hasRwikiDir),
              counts: normalizeCounts(parsed.knowledge),
              plan: null,
              updatedAt,
              error: null,
              ...genState,
            };
          } catch (err) {
            summaries[rootPath] = {
              rootPath,
              exists: true,
              initialized: hasRwikiDir,
              counts: { ...EMPTY_COUNTS },
              plan: null,
              updatedAt,
              error: err instanceof Error ? err.message : String(err),
              ...genState,
            };
          }
        }),
      );

      return {
        rwikiAvailable: bin.available,
        rwikiPath: bin.path,
        rwikiVersion: bin.version,
        summaries,
      };
    },

    async overview(
      input: RpcInput<typeof wikiOverviewRpc>,
    ): Promise<RpcOutput<typeof wikiOverviewRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      const fallbackName = path.basename(input.rootPath) || input.rootPath;

      if (!bin.available) {
        return {
          rwikiAvailable: false,
          rwikiVersion: "",
          rootPath: input.rootPath,
          projectName: fallbackName,
          branch: "",
          head: "",
          language: input.language || settings.defaultLanguage || "zh-CN",
          primaryLanguage: null,
          availableLanguages: [],
          isSecondaryLanguage: false,
          initialized: false,
          counts: { ...EMPTY_COUNTS },
          plan: null,
          intro: [],
          catalog: [],
          runs: [],
          activeRunId: "",
          hooksMode: "none",
          updatedAt: null,
          error: `rwiki binary not found (${bin.path}). Configure rwiki path in Settings > Plugins > RepoWiki.`,
        };
      }

      if (!(await pathExists(input.rootPath))) {
        return {
          rwikiAvailable: true,
          rwikiVersion: bin.version,
          rootPath: input.rootPath,
          projectName: fallbackName,
          branch: "",
          head: "",
          language: input.language || settings.defaultLanguage || "zh-CN",
          primaryLanguage: null,
          availableLanguages: [],
          isSecondaryLanguage: false,
          initialized: false,
          counts: { ...EMPTY_COUNTS },
          plan: null,
          intro: [],
          catalog: [],
          runs: [],
          activeRunId: "",
          hooksMode: "none",
          updatedAt: null,
          error: `Directory not found: ${input.rootPath}`,
        };
      }

      const target = await resolveWikiTarget(input.rootPath, input.language);

      // Start git hooks inspection & saved custom prompt lookup in parallel with overview/runs
      const hooksPromise = execRwiki(
        bin.path,
        ["-C", input.rootPath, "--json", "hooks", "status"],
        { timeoutMs: 6_000, allowNonZero: true },
      );
      const customPromptPromise = getCustomGenerationPrompt(
        input.rootPath,
        target.effectiveLanguage,
      ).catch(() => null);

      // If user switched to a secondary language that has NOT been generated yet,
      // return an empty uninitialized overview for that language immediately!
      if (target.isSecondary && !target.initialized) {
        const [hooksRes, customPrompt] = await Promise.all([
          hooksPromise,
          customPromptPromise,
        ]);
        const hooksJson = parseJsonSafe<{
          summary?: {
            mode?: string;
            lastAuto?: { ok?: boolean; time?: string };
            lastUpdate?: { time?: string };
          };
          autoUpdateConfigured?: boolean;
          autoRunning?: boolean;
          pendingEvents?: number;
        }>(hooksRes.stdout);
        return {
          rwikiAvailable: true,
          rwikiVersion: bin.version,
          rootPath: input.rootPath,
          projectName: fallbackName,
          branch: "",
          head: "",
          language: target.effectiveLanguage,
          primaryLanguage: target.primaryLanguage,
          availableLanguages: target.availableLanguages,
          isSecondaryLanguage: true,
          initialized: false,
          counts: { ...EMPTY_COUNTS },
          plan: null,
          intro: [],
          catalog: [],
          runs: [],
          activeRunId: "",
          hooksMode: hooksJson?.summary?.mode || "none",
          hooksAutoConfigured: Boolean(hooksJson?.autoUpdateConfigured),
          hooksAutoRunning: Boolean(hooksJson?.autoRunning),
          hooksPendingEvents:
            typeof hooksJson?.pendingEvents === "number"
              ? hooksJson.pendingEvents
              : 0,
          lastAutoOk: resolveEffectiveLastAutoOk(hooksJson),
          lastAutoAt: hooksJson?.summary?.lastAuto?.time ?? null,
          customPrompt,
          updatedAt: null,
          error: null,
        };
      }

      const effectiveRoot = target.effectiveRoot;
      const [hooksRes, customPrompt, overviewRes, runsRes, planRes, updatedAt] =
        await Promise.all([
          hooksPromise,
          customPromptPromise,
          execRwiki(
            bin.path,
            ["-C", effectiveRoot, "--json", "overview", "--budget", "-1"],
            {
              timeoutMs: 10_000,
              allowNonZero: true,
            },
          ),
          execRwiki(bin.path, ["-C", effectiveRoot, "--json", "runs"], {
            timeoutMs: 8_000,
            allowNonZero: true,
          }),
          execRwiki(bin.path, ["-C", effectiveRoot, "--json", "plan"], {
            timeoutMs: 6_000,
            allowNonZero: true,
          }).catch(() => null),
          getLatestWikiUpdatedAt(effectiveRoot),
        ]);

      const hooksJson = parseJsonSafe<{
        summary?: {
          mode?: string;
          lastAuto?: { ok?: boolean; time?: string };
          lastUpdate?: { time?: string };
        };
        autoUpdateConfigured?: boolean;
        autoRunning?: boolean;
        pendingEvents?: number;
      }>(hooksRes.stdout);
      const hooksMode = hooksJson?.summary?.mode || "none";
      const hooksAutoConfigured = Boolean(hooksJson?.autoUpdateConfigured);
      const hooksAutoRunning = Boolean(hooksJson?.autoRunning);
      const hooksPendingEvents =
        typeof hooksJson?.pendingEvents === "number"
          ? hooksJson.pendingEvents
          : 0;
      const lastAutoOk = resolveEffectiveLastAutoOk(hooksJson);
      const lastAutoAt = hooksJson?.summary?.lastAuto?.time ?? null;

      const overviewJson = parseJsonSafe<{
        project?: {
          name?: string;
          language?: string;
          initialized?: boolean;
          branch?: string;
          head?: string;
        };
        knowledge?: RawCounts;
        intro?: Array<{
          id?: string;
          kind?: string;
          title?: string;
          summary?: string;
          basis?: string;
          freshness?: string;
        }>;
        catalog?: Array<{
          kind?: string;
          entries?: Array<{
            id?: string;
            kind?: string;
            title?: string;
            summary?: string;
            basis?: string;
            freshness?: string;
          }>;
        }>;
      }>(overviewRes.stdout);

      const runsJson = parseJsonSafe<{
        active?: string;
        runs?: Array<{
          id?: string;
          command?: string;
          status?: string;
          startedAt?: string;
          finishedAt?: string;
          executor?: string;
          model?: string;
        }>;
      }>(runsRes.stdout);

      const planJson =
        planRes && planRes.exitCode === 0 && planRes.stdout.trim()
          ? parseJsonSafe<{
              tasks?: Array<{ action?: string }>;
              has_progressive_catalog?: boolean;
              catalog_drift?: {
                uncovered_modules?: Array<{
                  id?: string;
                  dir?: string;
                  files?: number;
                }>;
                obsolete_nodes?: string[];
                uncovered_files?: number;
                total_code_files?: number;
                uncovered_percent?: number;
              };
            }>(planRes.stdout)
          : null;

      let planCounts: RpcOutput<typeof wikiOverviewRpc>["plan"] = null;
      if (planJson?.tasks) {
        let missing = 0;
        let stale = 0;
        let drifted = 0;
        for (const t of planJson.tasks) {
          if (t.action === "create") missing++;
          else if (t.action === "refresh") stale++;
          else if (t.action === "extend") drifted++;
        }
        planCounts = { missing, stale, drifted };
      }

      const rawDrift = planJson?.catalog_drift;
      const catalogDrift = rawDrift
        ? {
            uncoveredModules: (rawDrift.uncovered_modules ?? [])
              .filter((m) => Boolean(m.id))
              .map((m) => ({
                id: String(m.id),
                dir: String(m.dir ?? ""),
                files: Number(m.files ?? 0),
              })),
            obsoleteNodes: (rawDrift.obsolete_nodes ?? []).filter(Boolean),
            uncoveredFiles: Number(rawDrift.uncovered_files ?? 0),
            totalCodeFiles: Number(rawDrift.total_code_files ?? 0),
            uncoveredPercent: Number(rawDrift.uncovered_percent ?? 0),
          }
        : null;
      const hasProgressiveCatalog = Boolean(planJson?.has_progressive_catalog);

      const proj = overviewJson?.project;
      const initialized = Boolean(
        proj?.initialized ?? (await pathExists(path.join(effectiveRoot, ".rwiki", "config.yaml"))),
      );

      const intro = (overviewJson?.intro ?? [])
        .filter((e) => Boolean(e.id))
        .map((e) => ({
          id: String(e.id),
          kind: String(e.kind ?? "overview"),
          title: String(e.title ?? e.id),
          summary: e.summary,
          basis: e.basis,
          freshness: e.freshness,
          preview: Boolean((e as { preview?: unknown }).preview) || undefined,
        }));

      const catalog = (overviewJson?.catalog ?? []).map((group) => ({
        kind: String(group.kind ?? "other"),
        entries: (group.entries ?? [])
          .filter((e) => Boolean(e.id))
          .map((e) => ({
            id: String(e.id),
            kind: String(e.kind ?? group.kind ?? "entry"),
            title: String(e.title ?? e.id),
            summary: e.summary,
            basis: e.basis,
            freshness: e.freshness,
            preview: Boolean((e as { preview?: unknown }).preview) || undefined,
          })),
      }));

      const runs = (runsJson?.runs ?? [])
        .filter((r) => Boolean(r.id))
        .slice(0, 12)
        .map((r) => ({
          id: String(r.id),
          command: r.command,
          status: r.status,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          executor: r.executor,
          model: r.model,
        }));

      const parseErr = !overviewJson
        ? (overviewRes.stderr || overviewRes.stdout).trim() || null
        : null;

      return {
        rwikiAvailable: true,
        rwikiVersion: bin.version,
        rootPath: input.rootPath,
        projectName: proj?.name || fallbackName,
        branch: proj?.branch || "",
        head: proj?.head || "",
        language: proj?.language || target.effectiveLanguage,
        primaryLanguage: target.primaryLanguage,
        availableLanguages: target.availableLanguages,
        isSecondaryLanguage: target.isSecondary,
        initialized,
        counts: normalizeCounts(overviewJson?.knowledge),
        plan: planCounts,
        hasProgressiveCatalog,
        catalogDrift,
        intro,
        catalog,
        runs,
        activeRunId: runsJson?.active ?? "",
        hooksMode,
        hooksAutoConfigured,
        hooksAutoRunning,
        hooksPendingEvents,
        lastAutoOk,
        lastAutoAt,
        customPrompt,
        updatedAt,
        error: initialized ? parseErr : null,
      };
    },

    async read(
      input: RpcInput<typeof wikiReadRpc>,
    ): Promise<RpcOutput<typeof wikiReadRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        throw new Error(`rwiki binary not found (${bin.path})`);
      }

      const safeEntryId = validateEntryId(input.entryId);
      const safeLanguage = validateLanguageParam(input.language);
      const target = await resolveWikiTarget(input.rootPath, safeLanguage);
      if (!target.initialized) {
        throw new Error(`当前语言 (${target.effectiveLanguage}) 尚未生成 Wiki`);
      }

      let readRes = await execRwiki(
        bin.path,
        ["-C", target.effectiveRoot, "--json", "read", "--no-drift", "--", safeEntryId],
        { timeoutMs: 12_000, allowNonZero: true },
      );
      if (
        readRes.exitCode !== 0 &&
        `${readRes.stderr}\n${readRes.stdout}`.includes("no-drift")
      ) {
        readRes = await execRwiki(
          bin.path,
          ["-C", target.effectiveRoot, "--json", "read", "--", safeEntryId],
          { timeoutMs: 12_000 },
        );
      } else if (readRes.exitCode !== 0) {
        throw new Error(
          (readRes.stderr || readRes.stdout).trim() ||
            `Failed to read entry "${input.entryId}"`,
        );
      }

      const readJson = parseJsonSafe<{
        id?: string;
        kind?: string;
        title?: string;
        summary?: string;
        basis?: string;
        freshness?: string;
        managed?: boolean;
        tags?: string[];
        related?: string[];
        origin?: { by?: string; commit?: string; at?: string };
        sections?: Array<{
          anchor?: string;
          heading?: string;
          level?: number;
          tokens?: number;
        }>;
        content?: string;
        sources?: Array<{
          ref?: string;
          path?: string;
          state?: string;
          lines?: string;
          current?: string;
        }>;
      }>(readRes.stdout);

      if (!readJson) {
        throw new Error(`Failed to parse rwiki read output for "${input.entryId}"`);
      }

      // Newer rwiki builds return `sources` directly inside `read --json`,
      // avoiding a second full `rwiki sources` subprocess invocation.
      let rawSources = readJson.sources;
      if (rawSources === undefined) {
        const sourcesRes = await execRwiki(
          bin.path,
          ["-C", target.effectiveRoot, "--json", "sources", "--", safeEntryId],
          { timeoutMs: 12_000, allowNonZero: true },
        );
        const sourcesJson = parseJsonSafe<{
          sources?: Array<{
            ref?: string;
            path?: string;
            state?: string;
            lines?: string;
            current?: string;
          }>;
        }>(sourcesRes.stdout);
        rawSources = sourcesJson?.sources ?? [];
      }

      const relatedIds = readJson.related ?? [];
      let relatedItems: RpcOutput<typeof wikiReadRpc>["relatedItems"] = [];
      if (relatedIds.length > 0) {
        const existenceFlags = await Promise.all(
          relatedIds.map((relId) => entryExistsOnDisk(target.effectiveRoot, relId)),
        );
        const hasMissing = existenceFlags.some((exists) => !exists);
        if (!hasMissing) {
          relatedItems = relatedIds.map((id) => ({ id, status: "existing" as const }));
        } else {
          const inspection = await inspectRwikiCatalogAndPlan(
            bin.path,
            target.effectiveRoot,
          );
          if (!inspection.inspected) {
            relatedItems = undefined;
          } else {
            const createTaskIds = new Set(
              inspection.planTasks
                .filter((t) => t.action === "create")
                .map((t) => t.id),
            );
            const hasProgressiveCatalog =
              Boolean(inspection.catalogOrder) &&
              Object.keys(inspection.catalogOrder!).length > 0;
            const needsScopeScan = relatedIds.some(
              (relId, idx) =>
                !existenceFlags[idx] &&
                !(
                  inspection.catalogOrder &&
                  Object.prototype.hasOwnProperty.call(
                    inspection.catalogOrder,
                    relId,
                  )
                ) &&
                (hasProgressiveCatalog || !createTaskIds.has(relId)),
            );
            const existingEntries = needsScopeScan
              ? await scanKnowledgeEntryMeta(target.effectiveRoot)
              : relatedIds
                  .filter((_, idx) => existenceFlags[idx])
                  .map((id) => ({ id, kind: "entry", title: id, scope: [] }));
            relatedItems = resolveRelatedEntries({
              currentEntryId: readJson.id ?? input.entryId,
              relatedIds,
              existingEntries,
              catalogOrder: inspection.catalogOrder,
              planTasks: inspection.planTasks,
              planModules: inspection.planModules,
            });
          }
        }
      }

      return {
        id: readJson.id ?? input.entryId,
        kind: readJson.kind ?? "entry",
        title: readJson.title ?? input.entryId,
        summary: readJson.summary ?? "",
        basis: readJson.basis ?? "",
        freshness: readJson.freshness ?? "unknown",
        managed: Boolean(readJson.managed),
        tags: readJson.tags ?? [],
        related: relatedIds,
        relatedItems,
        origin: readJson.origin ?? null,
        sections: (readJson.sections ?? []).map((s) => ({
          anchor: String(s.anchor ?? ""),
          heading: String(s.heading ?? ""),
          level: Number(s.level ?? 2),
          tokens: s.tokens,
        })),
        content: readJson.content ?? "",
        sources: (rawSources ?? []).map((s) => ({
          ref: String(s.ref ?? s.path ?? ""),
          path: String(s.path ?? ""),
          state: String(s.state ?? "unknown"),
          lines: s.lines,
          current: s.current,
        })),
      };
    },

    async search(
      input: RpcInput<typeof wikiSearchRpc>,
    ): Promise<RpcOutput<typeof wikiSearchRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        throw new Error(`rwiki binary not found (${bin.path})`);
      }

      const trimmed = input.query.trim();
      if (!trimmed) {
        return { query: "", hits: [] };
      }

      const safeLanguage = validateLanguageParam(input.language);
      const target = await resolveWikiTarget(input.rootPath, safeLanguage);
      if (!target.initialized) {
        return { query: trimmed, hits: [] };
      }

      const res = await execRwiki(
        bin.path,
        ["-C", target.effectiveRoot, "--json", "search", "--", trimmed],
        { timeoutMs: 12_000, allowNonZero: true },
      );

      const parsed = parseJsonSafe<{
        query?: string;
        hits?: Array<{
          id?: string;
          kind?: string;
          title?: string;
          summary?: string;
          freshness?: string;
          score?: number;
          sections?: Array<{ heading?: string; snippet?: string }>;
        }>;
      }>(res.stdout);

      return {
        query: parsed?.query ?? trimmed,
        hits: (parsed?.hits ?? [])
          .filter((h) => Boolean(h.id))
          .map((h) => ({
            id: String(h.id),
            kind: String(h.kind ?? "entry"),
            title: String(h.title ?? h.id),
            summary: String(h.summary ?? ""),
            freshness: String(h.freshness ?? "unknown"),
            score: Number(h.score ?? 0),
            snippets: (h.sections ?? []).slice(0, 3).map((s) => ({
              heading: String(s.heading ?? ""),
              snippet: String(s.snippet ?? ""),
            })),
          })),
      };
    },

    async verify(
      input: RpcInput<typeof wikiVerifyRpc>,
    ): Promise<RpcOutput<typeof wikiVerifyRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        throw new Error(`rwiki binary not found (${bin.path})`);
      }

      await prepareCompositeForRun(input.rootPath);
      const target = await resolveWikiTarget(input.rootPath, input.language);
      if (!target.initialized) {
        throw new Error(`当前语言 (${target.effectiveLanguage}) 尚未生成 Wiki`);
      }
      if (target.isSecondary) {
        await prepareSecondaryLangWorkspace(input.rootPath, target.effectiveRoot, "sync");
      }

      const args = ["-C", target.effectiveRoot, "--json", "verify"];
      if (input.strict) {
        args.push("--strict");
      }

      const res = await execRwiki(bin.path, args, {
        timeoutMs: 25_000,
        allowNonZero: true,
      });

      const parsed = parseJsonSafe<{
        checked?: number;
        errors?: number;
        warnings?: number;
        counts?: RawCounts;
      }>(res.stdout);

      return {
        ok: res.exitCode === 0,
        checked: Number(parsed?.checked ?? 0),
        errors: Number(parsed?.errors ?? (res.exitCode === 0 ? 0 : 1)),
        warnings: Number(parsed?.warnings ?? 0),
        counts: normalizeCounts(parsed?.counts),
        details: (res.stdout || res.stderr).trim().slice(0, 4000),
      };
    },

    async runAction(
      input: RpcInput<typeof wikiRunActionRpc>,
    ): Promise<RpcOutput<typeof wikiRunActionRpc>> {
      const safeLanguage = validateLanguageParam(input.language);
      const safeOnly = input.only?.trim() ? validateEntryId(input.only) : undefined;
      const settings = await readCurrentSettings(settingsHandle);
      // Sync composite space config or incremental mirror before init/generate/update
      const comp = await prepareCompositeForRun(input.rootPath, {
        createConfigIfMissing: false,
        defaultLanguage: safeLanguage || settings.defaultLanguage,
      });
      const target = await resolveWikiTarget(input.rootPath, safeLanguage);
      const jobKey = makeJobKey(input.rootPath, target.effectiveLanguage);

      if (target.isSecondary) {
        await prepareSecondaryLangWorkspace(
          input.rootPath,
          target.effectiveRoot,
          input.action === "init" ? "init" : "sync",
        );
      }

      let effectiveCustomPrompt: string | undefined;
      if (input.customPrompt !== undefined) {
        const trimmed = input.customPrompt.trim();
        await setCustomGenerationPrompt(
          input.rootPath,
          target.effectiveLanguage,
          trimmed,
        ).catch(() => {});
        effectiveCustomPrompt = trimmed || undefined;
      } else if (
        input.action === "init" ||
        input.action === "generate" ||
        input.action === "update"
      ) {
        const saved = await getCustomGenerationPrompt(
          input.rootPath,
          target.effectiveLanguage,
        ).catch(() => null);
        effectiveCustomPrompt = saved || undefined;
      }

      const snap = await jobManager.startAction(settings, {
        ...input,
        only: safeOnly,
        language: target.effectiveLanguage,
        effectiveRoot: target.effectiveRoot,
        jobKey,
        customPrompt: effectiveCustomPrompt,
        privateMode:
          target.isSecondary || comp.composite?.mode === "composite-mirror"
            ? true
            : input.privateMode,
      });

      // After `init` succeeds on a composite space, immediately write its `modules:` & `exclude:`
      if (comp.isComposite && input.action === "init" && snap.status !== "failed") {
        await prepareCompositeForRun(input.rootPath, {
          syncMirrorIfInitialized: false,
          createConfigIfMissing: false,
        }).catch(() => {});
      }

      return snap;
    },

    async jobStatus(
      input: RpcInput<typeof wikiJobStatusRpc>,
    ): Promise<RpcOutput<typeof wikiJobStatusRpc>> {
      const target = await resolveWikiTarget(input.rootPath, input.language);
      const jobKey = makeJobKey(input.rootPath, target.effectiveLanguage);
      const job = jobManager.getJob(jobKey);
      let latestRunLogs: string[] = [];
      let latestRunId: string | undefined;
      let latestRunEvents: WikiRunLogEvent[] | undefined;
      let latestRunTotalEvents: number | undefined;
      let progress: RpcOutput<typeof wikiJobStatusRpc>["progress"] = null;
      let catalogOrder: Record<string, number> | undefined;

      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      const hasRwiki =
        bin.available && (await pathExists(path.join(target.effectiveRoot, ".rwiki")));

      if (hasRwiki) {
        const progRes = await execRwiki(
          bin.path,
          ["-C", target.effectiveRoot, "--json", "progress"],
          { timeoutMs: 4_000, allowNonZero: true },
        );
        if (progRes.exitCode === 0 && progRes.stdout.trim()) {
          const parsed = parseJsonSafe<{
            progress?: {
              run_id?: string;
              operation?: string;
              stage?: string;
              message?: string;
              catalog_depth?: number;
              catalog_max_depth?: number;
              catalog_planned?: number;
              executor?: string;
              model?: string;
              language?: string;
              commit?: string;
              branch?: string;
              active?: boolean;
              started?: string;
              updated?: string;
              finished?: string | null;
              total?: number;
              completed?: number;
              running?: number;
              failed?: number;
              skipped?: number;
              pending?: number;
              percent?: number;
              input_tokens?: number;
              cached_tokens?: number;
              output_tokens?: number;
              cache_hit_rate?: number | null;
              stopped?: string;
              tasks?: Array<{
                id?: string;
                title?: string;
                kind?: string;
                action?: string;
                phase?: number;
                parent_id?: string;
                level?: number;
                order?: number;
                scope?: string[];
                read?: string[];
                status?: string;
                worker_id?: string;
                duration_ms?: number;
                error?: string;
              }>;
            } | null;
            catalog_order?: Record<string, number>;
          }>(progRes.stdout);

          if (parsed?.catalog_order && typeof parsed.catalog_order === "object") {
            const cleaned: Record<string, number> = {};
            for (const [k, v] of Object.entries(parsed.catalog_order)) {
              const n = Number(v);
              if (k && Number.isFinite(n) && n > 0) {
                cleaned[k] = Math.trunc(n);
              }
            }
            if (Object.keys(cleaned).length > 0) {
              catalogOrder = cleaned;
            }
          }

          const raw = parsed?.progress;
          if (raw) {
            progress = {
              runId: String(raw.run_id ?? ""),
              operation: String(raw.operation ?? ""),
              stage: String(raw.stage ?? "idle"),
              message: String(raw.message ?? ""),
              catalogDepth: Number(raw.catalog_depth ?? 0),
              catalogMaxDepth: Number(raw.catalog_max_depth ?? 0),
              catalogPlanned: Number(raw.catalog_planned ?? 0),
              executor: String(raw.executor ?? ""),
              model: String(raw.model ?? ""),
              language: String(raw.language ?? ""),
              commit: String(raw.commit ?? ""),
              branch: String(raw.branch ?? ""),
              active: Boolean(raw.active),
              started: raw.started ?? null,
              updated: raw.updated ?? null,
              finished: raw.finished ?? null,
              total: Number(raw.total ?? 0),
              completed: Number(raw.completed ?? 0),
              running: Number(raw.running ?? 0),
              failed: Number(raw.failed ?? 0),
              skipped: Number(raw.skipped ?? 0),
              pending: Number(raw.pending ?? 0),
              percent: Number(raw.percent ?? 0),
              inputTokens: Number(raw.input_tokens ?? 0),
              cachedTokens: Number(raw.cached_tokens ?? 0),
              outputTokens: Number(raw.output_tokens ?? 0),
              cacheHitRate:
                typeof raw.cache_hit_rate === "number" ? raw.cache_hit_rate : null,
              stopped: String(raw.stopped ?? ""),
              tasks: (raw.tasks ?? []).map((t) => ({
                id: String(t.id ?? ""),
                title: String(t.title ?? t.id ?? ""),
                kind: String(t.kind ?? "module"),
                action: String(t.action ?? "create"),
                phase: Number(t.phase ?? 1),
                parentId: String(t.parent_id ?? ""),
                level: Number(t.level ?? 0),
                order: Number(t.order ?? 0),
                scope: t.scope ?? [],
                read: t.read ?? [],
                status: String(t.status ?? "pending"),
                workerId: String(t.worker_id ?? ""),
                durationMs: Number(t.duration_ms ?? 0),
                error: String(t.error ?? ""),
              })),
            };
          }
        }
      }

      if (input.includeRunLogs && hasRwiki) {
        const requestedRunId = (input.logRunId ?? "").trim();
        const safeRunId =
          requestedRunId === "latest" || /^[A-Za-z0-9._-]+$/.test(requestedRunId)
            ? requestedRunId
            : "latest";
        const secrets = settings.apiKey.trim() ? [settings.apiKey.trim()] : [];
        const redact = (value: string) =>
          secrets.length > 0 ? redactSecrets(value, secrets) : value;
        const toInt = (v: unknown): number => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.round(n) : 0;
        };
        const toNumOrNull = (v: unknown): number | null => {
          if (v === null || v === undefined) return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };

        const jsonRes = await execRwiki(
          bin.path,
          [
            "-C",
            target.effectiveRoot,
            "logs",
            "--run",
            safeRunId,
            "--limit",
            "400",
            "--json",
          ],
          { timeoutMs: 6_000, allowNonZero: true },
        );
        const parsed =
          jsonRes.exitCode === 0 && jsonRes.stdout.trim()
            ? parseJsonSafe<{
                runId?: string;
                diagnostics?: { valid_lines?: number };
                events?: Array<Record<string, unknown>> | null;
              }>(jsonRes.stdout)
            : null;

        const hasStructuredPayload =
          parsed !== null &&
          typeof parsed === "object" &&
          (Array.isArray(parsed.events) ||
            parsed.events === null ||
            (parsed.events === undefined && Boolean(parsed.runId)));

        if (hasStructuredPayload) {
          const rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
          const mapped: WikiRunLogEvent[] = rawEvents.map((ev) => {
            const rawUsage =
              ev.usage && typeof ev.usage === "object"
                ? (ev.usage as Record<string, unknown>)
                : null;
            const rawCache =
              ev.cache && typeof ev.cache === "object"
                ? (ev.cache as Record<string, unknown>)
                : null;
            const rawMeta =
              ev.meta && typeof ev.meta === "object" && !Array.isArray(ev.meta)
                ? (ev.meta as Record<string, unknown>)
                : undefined;
            const meta = rawMeta
              ? Object.fromEntries(
                  Object.entries(rawMeta).map(([k, v]) => [
                    k,
                    typeof v === "string" ? redact(v) : v,
                  ]),
                )
              : undefined;
            return {
              sequence: toInt(ev.sequence),
              timestamp: String(ev.timestamp ?? ""),
              type: String(ev.type ?? ""),
              runId: String(ev.run_id ?? ""),
              taskId: redact(String(ev.task_id ?? "")),
              workerId: String(ev.worker_id ?? ""),
              sessionId: String(ev.session_id ?? ""),
              requestId: String(ev.request_id ?? ""),
              invocationId: String(ev.invocation_id ?? ""),
              turnId: String(ev.turn_id ?? ""),
              executor: String(ev.executor ?? ""),
              requestedModel: String(ev.requested_model ?? ""),
              observedModel: String(ev.observed_model ?? ""),
              reasoningEffort: String(ev.reasoning_effort ?? ""),
              status: String(ev.status ?? ""),
              durationMs: toInt(ev.duration_ms),
              errorCode: redact(String(ev.error_code ?? "")),
              httpStatus: toInt(ev.http_status),
              message: redact(String(ev.message ?? "")),
              toolName: String(ev.tool_name ?? ""),
              usage: rawUsage
                ? {
                    inputTokens: toInt(rawUsage.input_tokens),
                    cachedInputTokens: toInt(rawUsage.cached_input_tokens),
                    uncachedInputTokens: toInt(rawUsage.uncached_input_tokens),
                    cacheReadTokens: toInt(rawUsage.cache_read_tokens),
                    cacheWriteTokens: toInt(rawUsage.cache_write_tokens),
                    outputTokens: toInt(rawUsage.output_tokens),
                    reasoningTokens: toInt(rawUsage.reasoning_tokens),
                    totalTokens: toInt(rawUsage.total_tokens),
                    tokenMetering: String(rawUsage.token_metering ?? ""),
                    estimated: Boolean(rawUsage.estimated),
                  }
                : null,
              cache: rawCache
                ? {
                    telemetry: String(rawCache.telemetry ?? ""),
                    coldStart: Boolean(rawCache.cold_start),
                    hitRate: toNumOrNull(rawCache.hit_rate),
                    cacheRead: toInt(rawCache.cache_read),
                    cacheWrite: toInt(rawCache.cache_write),
                    uncached: toInt(rawCache.uncached),
                    anomaly: Boolean(rawCache.anomaly),
                  }
                : null,
              ...(meta ? { meta } : {}),
            };
          });
          latestRunId = String(parsed.runId ?? "").trim() || undefined;
          latestRunEvents = mapped;
          latestRunTotalEvents =
            typeof parsed.diagnostics?.valid_lines === "number" &&
            Number.isFinite(parsed.diagnostics.valid_lines)
              ? Math.round(parsed.diagnostics.valid_lines)
              : mapped.length;
        } else {
          const res = await execRwiki(
            bin.path,
            [
              "-C",
              target.effectiveRoot,
              "logs",
              "--run",
              safeRunId,
              "--limit",
              "100",
            ],
            { timeoutMs: 6_000, allowNonZero: true },
          );
          if (res.exitCode === 0 && res.stdout.trim()) {
            latestRunLogs = res.stdout
              .trim()
              .split(/\r?\n/)
              .slice(-100)
              .map((line) => redact(line));
          }
        }
      }

      const queuedEntries = jobManager.getQueuedEntries(jobKey);
      const lastCompletedAt = jobManager.getLastCompletedAt(jobKey);
      const rawOffset = -new Date().getTimezoneOffset();
      const serverUtcOffsetMinutes = rawOffset === 0 ? 0 : rawOffset;
      return {
        job,
        progress,
        catalogOrder,
        latestRunLogs,
        ...(latestRunId !== undefined ? { latestRunId } : {}),
        ...(latestRunEvents !== undefined ? { latestRunEvents } : {}),
        ...(latestRunTotalEvents !== undefined ? { latestRunTotalEvents } : {}),
        serverUtcOffsetMinutes,
        queuedEntries,
        lastCompletedAt,
      };
    },

    async cancelJob(
      input: RpcInput<typeof wikiCancelJobRpc>,
    ): Promise<RpcOutput<typeof wikiCancelJobRpc>> {
      const target = await resolveWikiTarget(input.rootPath, input.language);
      const jobKey = makeJobKey(input.rootPath, target.effectiveLanguage);
      const cancelled = await jobManager.cancelJob(jobKey);
      return { cancelled };
    },

    async rwikiStatus(
      input: RpcInput<typeof wikiRwikiStatusRpc>,
    ): Promise<RpcOutput<typeof wikiRwikiStatusRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const overridePath = input.rwikiPathOverride ?? settings.rwikiPath;
      return getRwikiStatus({
        overridePath,
        forceCheck: Boolean(input.forceCheck),
        bypassBinaryCache: Boolean(input.forceCheck),
      });
    },

    async configInspect(
      input: RpcInput<typeof wikiConfigInspectRpc>,
    ): Promise<RpcOutput<typeof wikiConfigInspectRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const binOverride = input.rwikiPathOverride ?? settings.rwikiPath;
      const keyEnvName = (input.apiKeyEnvOverride ?? settings.apiKeyEnv).trim();
      const env = buildAugmentedEnv();
      const envKeyPresent = Boolean(
        keyEnvName && env[keyEnvName] && env[keyEnvName]!.trim().length > 0,
      );

      const [bin, latest] = await Promise.all([
        resolveRwikiBinary(binOverride, {
          bypassCache: Boolean(input.forceCheck),
        }),
        checkLatestRwikiRelease({ force: Boolean(input.forceCheck) }),
      ]);
      const updateAvailable =
        bin.available && isRwikiUpdateAvailable(bin.version, latest.latestTag);
      if (!bin.available) {
        return {
          rwikiAvailable: false,
          rwikiPath: bin.path,
          rwikiVersion: "",
          rwikiLatestTag: latest.latestTag,
          rwikiLatestVersion: latest.latestVersion,
          rwikiReleaseUrl: latest.releaseUrl,
          rwikiUpdateAvailable: false,
          rwikiCheckFromFallback: latest.fromFallback,
          configPath: "",
          configExists: false,
          defaultExecutor: "",
          configuredExecutors: [],
          detectedAgents: [],
          envKeyName: keyEnvName,
          envKeyPresentInDaemon: envKeyPresent,
          rawError: `rwiki binary not found at "${bin.path}"`,
        };
      }

      let configPath = "";
      try {
        configPath = await getRwikiConfigPath(bin.path);
      } catch {
        configPath = "";
      }
      const configExists = configPath ? await pathExists(configPath) : false;

      const showRes = await execRwiki(bin.path, ["--json", "config", "show"], {
        timeoutMs: 8_000,
        allowNonZero: true,
      });

      const parsed = parseJsonSafe<{
        defaultExecutor?: string;
        executor?: string;
        executors?: Array<{ name?: string } | string>;
        agents?: Array<{ name?: string; command?: string; available?: string }>;
        path?: string;
      }>(showRes.stdout);

      const configuredExecutors = (parsed?.executors ?? [])
        .map((e) => (typeof e === "string" ? e : e.name ?? ""))
        .filter(Boolean);

      const detectedAgents = (parsed?.agents ?? []).map((a) => ({
        name: String(a.name ?? ""),
        command: String(a.command ?? ""),
        available: String(a.available ?? "unknown"),
      }));

      return {
        rwikiAvailable: true,
        rwikiPath: bin.path,
        rwikiVersion: bin.version,
        rwikiLatestTag: latest.latestTag,
        rwikiLatestVersion: latest.latestVersion,
        rwikiReleaseUrl: latest.releaseUrl,
        rwikiUpdateAvailable: updateAvailable,
        rwikiCheckFromFallback: latest.fromFallback,
        configPath: parsed?.path || configPath,
        configExists,
        defaultExecutor: parsed?.defaultExecutor || parsed?.executor || "",
        configuredExecutors,
        detectedAgents,
        envKeyName: keyEnvName,
        envKeyPresentInDaemon: envKeyPresent,
        rawError:
          showRes.exitCode === 0
            ? null
            : (showRes.stderr || showRes.stdout).trim() || null,
      };
    },

    async configSync(
      input: RpcInput<typeof wikiConfigSyncRpc>,
    ): Promise<RpcOutput<typeof wikiConfigSyncRpc>> {
      return syncSettingsToRwikiConfig(input.settings);
    },

    async exportWiki(
      input: RpcInput<typeof wikiExportRpc>,
    ): Promise<RpcOutput<typeof wikiExportRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        return {
          ok: false,
          targetDir: "",
          message: `rwiki binary not found (${bin.path})`,
        };
      }
      const target = await resolveWikiTarget(input.rootPath, input.language);
      if (!target.initialized) {
        return {
          ok: false,
          targetDir: "",
          message: `当前语言 (${target.effectiveLanguage}) 尚未生成 Wiki`,
        };
      }
      return runWikiExport({
        rwikiBinPath: bin.path,
        rootPath: input.rootPath,
        effectiveRoot: target.effectiveRoot,
        effectiveLanguage: target.effectiveLanguage,
        mode: input.mode ?? "whole",
        targetDirOverride: input.targetDir,
        formatOverride: input.format,
        splitByLanguageOverride: input.splitByLanguage,
        moduleRuleIds: input.moduleRuleIds,
        allowOverwrite: Boolean(input.allowOverwrite),
      });
    },

    async hooksToggle(
      input: RpcInput<typeof wikiHooksToggleRpc>,
    ): Promise<RpcOutput<typeof wikiHooksToggleRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        return {
          ok: false,
          mode: "none",
          message: `未检测到 rwiki CLI (${bin.path})，请先点击「一键安装 rwiki」`,
        };
      }

      // If turning ON auto-update before repo has been initialized, auto-init .rwiki first.
      if (
        input.enabled &&
        !(await pathExists(path.join(input.rootPath, ".rwiki", "config.yaml")))
      ) {
        const initLang = input.language || settings.defaultLanguage || "zh-CN";
        const initRes = await execRwiki(
          bin.path,
          ["-C", input.rootPath, "init", "--language", initLang],
          { timeoutMs: 15_000, allowNonZero: true },
        );
        if (initRes.exitCode !== 0) {
          return {
            ok: false,
            mode: "none",
            message:
              (initRes.stderr || initRes.stdout).trim() ||
              "自动初始化 .rwiki 失败",
          };
        }
      }

      if (
        input.enabled &&
        settings.syncToRwikiConfig &&
        settings.executorMode !== "rwiki-config"
      ) {
        await syncSettingsToRwikiConfig(settings).catch(() => {});
      }

      const args = input.enabled
        ? ["-C", input.rootPath, "hooks", "install", "--mode", input.mode ?? "auto"]
        : ["-C", input.rootPath, "hooks", "uninstall"];
      let res = await execRwiki(bin.path, args, {
        timeoutMs: 10_000,
        allowNonZero: true,
      });

      // If auto mode complains about missing default_executor, auto-sync plugin settings once and retry.
      if (
        res.exitCode !== 0 &&
        input.enabled &&
        settings.syncToRwikiConfig &&
        settings.executorMode !== "rwiki-config" &&
        `${res.stderr}\n${res.stdout}`.includes("default executor")
      ) {
        const synced = await syncSettingsToRwikiConfig(settings);
        if (synced.ok) {
          res = await execRwiki(bin.path, args, {
            timeoutMs: 10_000,
            allowNonZero: true,
          });
        }
      }

      if (res.exitCode !== 0) {
        const rawErr = (res.stderr || res.stdout).trim() || "切换自动更新失败";
        const friendly = rawErr.includes("default executor")
          ? "自动更新需要先配置默认执行器：请点击「Provider 设置」选择 Paseo Provider 或 API 模型并保存配置。"
          : rawErr;
        return {
          ok: false,
          mode: "none",
          message: friendly,
        };
      }
      return {
        ok: true,
        mode: input.enabled ? input.mode ?? "auto" : "none",
        message: input.enabled
          ? `已开启自动更新（git hooks: ${input.mode ?? "auto"}）`
          : "已关闭自动更新（已移除 rwiki git hooks）",
      };
    },

    async triggerHistory(
      input: RpcInput<typeof wikiTriggerHistoryRpc>,
    ): Promise<RpcOutput<typeof wikiTriggerHistoryRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const secrets = settings.apiKey ? [settings.apiKey] : [];
      const rawPushHistory = await getPushHistory(input.rootPath).catch(() => []);
      const pushHistory = rawPushHistory.map((item) => ({
        ...item,
        message: redactSecrets(item.message, secrets),
      }));
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        return {
          ok: false,
          error: `rwiki binary not found (${bin.path})`,
          hooksMode: "none",
          complete: false,
          coversProject: false,
          autoUpdateConfigured: false,
          autoRunning: false,
          pendingEvents: 0,
          hooksDir: "",
          stateDir: "",
          lastUpdateMark: null,
          events: [],
          autoHistory: [],
          pushHistory,
          logTail: "",
        };
      }

      const res = await execRwiki(
        bin.path,
        ["-C", input.rootPath, "--json", "hooks", "status"],
        { timeoutMs: 8_000, allowNonZero: true },
      );

      interface RawHooksStatus {
        summary?: {
          mode?: string;
          complete?: boolean;
          coversProject?: boolean;
          dir?: string;
          lastUpdate?: {
            seq?: number;
            head?: string;
            time?: string;
            by?: string;
          };
          lastAuto?: {
            time?: string;
            ok?: boolean;
            run?: string;
            published?: number;
            failed?: number;
            stopped?: string;
            error?: string;
            triggerEvent?: string;
            head?: string;
            branch?: string;
            durationSeconds?: number;
            executor?: string;
            model?: string;
            failedTasks?: string[];
          };
        };
        pendingEvents?: number;
        autoRunning?: boolean;
        autoUpdateConfigured?: boolean;
        stateDir?: string;
        events?: Array<{
          seq?: number;
          time?: string;
          event?: string;
          head?: string;
          prev?: string;
          branch?: string;
          detail?: string;
        }>;
        autoHistory?: Array<{
          time?: string;
          ok?: boolean;
          run?: string;
          published?: number;
          failed?: number;
          stopped?: string;
          error?: string;
          triggerEvent?: string;
          head?: string;
          branch?: string;
          durationSeconds?: number;
          executor?: string;
          model?: string;
          failedTasks?: string[];
        }>;
        logTail?: string;
      }

      const parsed = parseJsonSafe<RawHooksStatus>(res.stdout);
      if (!parsed) {
        const errMsg =
          (res.stderr || res.stdout).trim() ||
          "无法获取 Git Hooks 触发历史（当前目录可能不是 Git 仓库）";
        return {
          ok: false,
          error: errMsg,
          hooksMode: "none",
          complete: false,
          coversProject: false,
          autoUpdateConfigured: false,
          autoRunning: false,
          pendingEvents: 0,
          hooksDir: "",
          stateDir: "",
          lastUpdateMark: null,
          events: [],
          autoHistory: [],
          pushHistory,
          logTail: "",
        };
      }

      const sum = parsed.summary;
      const markSeq = sum?.lastUpdate?.seq ?? 0;
      const stateDir = parsed.stateDir ?? "";

      const events = (parsed.events ?? [])
        .filter((e) => typeof e.seq === "number" && Boolean(e.event))
        .map((e) => ({
          seq: e.seq!,
          time: e.time ?? "",
          event: e.event!,
          head: e.head,
          prev: e.prev,
          branch: e.branch,
          detail: e.detail,
          covered: markSeq > 0 && e.seq! <= markSeq,
        }))
        .reverse();

      const rawAutoList =
        parsed.autoHistory && parsed.autoHistory.length > 0
          ? parsed.autoHistory
          : sum?.lastAuto
            ? [sum.lastAuto]
            : [];

      const autoHistory = await Promise.all(
        [...rawAutoList].reverse().map(async (item) => {
          let failedTasks = Array.isArray(item.failedTasks)
            ? [...item.failedTasks]
            : [];
          let executor = item.executor;
          let model = item.model;
          let durationSeconds = item.durationSeconds;

          // Enrich legacy autoHistory records from <stateDir>/runs/<run>/summary.json
          if (
            item.run &&
            stateDir &&
            (failedTasks.length === 0 || !executor || !model)
          ) {
            const runSum = await readRunSummarySafe(stateDir, item.run);
            if (runSum) {
              if (!executor && runSum.executor) executor = runSum.executor;
              if (!model) {
                model = runSum.observedModel || runSum.requestedModel || undefined;
              }
              if (durationSeconds === undefined && typeof runSum.seconds === "number") {
                durationSeconds = Math.round(runSum.seconds * 10) / 10;
              }
              if (failedTasks.length === 0 && Array.isArray(runSum.tasks)) {
                failedTasks = runSum.tasks
                  .filter((t) => t.status === "failed" || t.status === "rejected")
                  .map((t) => {
                    const detail = t.error || t.errorCode || t.status || "failed";
                    return `${t.id ?? "task"}: ${detail}`;
                  });
              }
            }
          }

          return {
            time: item.time ?? "",
            ok: Boolean(item.ok),
            run: item.run,
            published: item.published ?? 0,
            failed: item.failed ?? 0,
            stopped: item.stopped,
            error: item.error,
            triggerEvent: item.triggerEvent,
            head: item.head,
            branch: item.branch,
            durationSeconds,
            executor,
            model,
            failedTasks,
          };
        }),
      );

      const logTail = redactSecrets(parsed.logTail ?? "", secrets);

      return {
        ok: true,
        error: null,
        hooksMode: sum?.mode || "none",
        complete: Boolean(sum?.complete),
        coversProject: Boolean(sum?.coversProject),
        autoUpdateConfigured: Boolean(parsed.autoUpdateConfigured),
        autoRunning: Boolean(parsed.autoRunning),
        pendingEvents: parsed.pendingEvents ?? 0,
        hooksDir: sum?.dir ?? "",
        stateDir,
        lastUpdateMark:
          sum?.lastUpdate && typeof sum.lastUpdate.seq === "number"
            ? {
                seq: sum.lastUpdate.seq,
                head: sum.lastUpdate.head,
                time: sum.lastUpdate.time ?? "",
                by: sum.lastUpdate.by ?? "",
              }
            : null,
        events,
        autoHistory,
        pushHistory,
        logTail,
      };
    },

    async triggerAutoUpdate(
      input: RpcInput<typeof wikiTriggerAutoUpdateRpc>,
    ): Promise<RpcOutput<typeof wikiTriggerAutoUpdateRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const bin = await resolveRwikiBinary(settings.rwikiPath);
      if (!bin.available) {
        return {
          ok: false,
          triggered: false,
          alreadyRunning: false,
          message: `未检测到 rwiki CLI (${bin.path})`,
        };
      }

      if (
        settings.syncToRwikiConfig &&
        settings.executorMode !== "rwiki-config"
      ) {
        await syncSettingsToRwikiConfig(settings).catch(() => {});
      }

      const args = ["-C", input.rootPath, "--json", "hooks", "trigger"];
      let res = await execRwiki(bin.path, args, {
        timeoutMs: 10_000,
        allowNonZero: true,
      });

      if (
        res.exitCode !== 0 &&
        settings.syncToRwikiConfig &&
        settings.executorMode !== "rwiki-config" &&
        `${res.stderr}\n${res.stdout}`.includes("default executor")
      ) {
        const synced = await syncSettingsToRwikiConfig(settings);
        if (synced.ok) {
          res = await execRwiki(bin.path, args, {
            timeoutMs: 10_000,
            allowNonZero: true,
          });
        }
      }

      if (res.exitCode !== 0) {
        const rawErr = (res.stderr || res.stdout).trim() || "触发自动更新失败";
        return {
          ok: false,
          triggered: false,
          alreadyRunning: false,
          message: rawErr,
        };
      }

      const parsed = parseJsonSafe<{
        triggered?: boolean;
        alreadyRunning?: boolean;
      }>(res.stdout);
      const alreadyRunning = Boolean(parsed?.alreadyRunning);
      const triggered = Boolean(parsed?.triggered);
      return {
        ok: true,
        triggered,
        alreadyRunning,
        message: alreadyRunning
          ? "已记录手动触发事件，后台自动更新正在运行并会自动处理"
          : "已触发后台自动更新，请稍后刷新查看最新执行记录",
      };
    },

    async installRwiki(
      input: RpcInput<typeof wikiInstallRwikiRpc>,
    ): Promise<RpcOutput<typeof wikiInstallRwikiRpc>> {
      const settings = await readCurrentSettings(settingsHandle);
      const currentBin = await resolveRwikiBinary(settings.rwikiPath, {
        bypassCache: true,
      });
      const res = await installRwikiBinary(input.method ?? "release", {
        currentBinPath: currentBin.available ? currentBin.path : undefined,
      });
      if (res.ok && res.rwikiPath) {
        const postBin = await resolveRwikiBinary(settings.rwikiPath, {
          bypassCache: true,
        });
        if (
          postBin.available &&
          path.resolve(postBin.path) !== path.resolve(res.rwikiPath)
        ) {
          return {
            ...res,
            message: `${res.message}（注意：PATH 中 ${postBin.path} 优先级更高，可在设置中将 rwiki 路径指向 ${res.rwikiPath}）`,
          };
        }
      }
      return res;
    },

    async paseoProviders(
      input: RpcInput<typeof wikiPaseoProvidersRpc>,
      context: PluginHandlerContext,
    ): Promise<RpcOutput<typeof wikiPaseoProvidersRpc>> {
      try {
        const [snapshot, agySnapshot] = await Promise.all([
          context.paseo.providers.snapshot(),
          listAntigravityAccounts().catch(() => ({
            installed: false,
            defaultAccountId: "default",
            resolvedDefaultAccountId: "default",
            accounts: [],
          })),
        ]);
        const entries = snapshot.entries ?? [];

        const providers: PaseoProviderEntry[] = await Promise.all(
          entries.map(async (entry) => {
            const id = entry.provider;
            const mapping = PASEO_PROVIDER_TO_RWIKI[id.toLowerCase()] ?? null;
            const status = String(entry.status ?? "unknown");
            let rawModels = entry.models ?? [];

            const shouldFetchModels =
              rawModels.length === 0 &&
              Boolean(mapping?.supportsModel) &&
              (status === "available" || input.providerId === id);

            if (shouldFetchModels) {
              try {
                const listed = await context.paseo.providers.listModels(id);
                rawModels = listed.models ?? [];
              } catch {
                // Keep empty model list if provider does not support dynamic listing
              }
            }

            const models = rawModels
              .filter((m) => m.isSelectable !== false)
              .map((m) => ({
                id: m.id,
                label: m.label || m.id,
                isDefault: Boolean(m.isDefault),
                thinkingOptions: (m.thinkingOptions ?? []).map((t) => ({
                  id: t.id,
                  label: t.label || t.id,
                })),
              }));

            return {
              id,
              label: entry.label || id,
              description: entry.description || "",
              enabled: Boolean(entry.enabled),
              status,
              rwikiPreset: mapping?.rwikiPreset ?? null,
              supportsModel: Boolean(mapping?.supportsModel),
              supportsReasoning: Boolean(mapping?.supportsReasoning),
              models,
            };
          }),
        );

        // Sort: available + rwiki-supported first, then other rwiki-supported, then available, then others.
        providers.sort((a, b) => {
          const score = (p: PaseoProviderEntry) => {
            const avail = p.status === "available" ? 2 : 0;
            const compat = p.rwikiPreset ? 4 : 0;
            return -(avail + compat);
          };
          const diff = score(a) - score(b);
          if (diff !== 0) return diff;
          return a.label.localeCompare(b.label);
        });

        return {
          providers,
          agyAccountsInstalled: agySnapshot.installed,
          agyDefaultAccountId: agySnapshot.resolvedDefaultAccountId,
          agyAccounts: agySnapshot.accounts,
          error: null,
        };
      } catch (err) {
        const agyFallback = await listAntigravityAccounts().catch(() => ({
          installed: false,
          defaultAccountId: "default",
          resolvedDefaultAccountId: "default",
          accounts: [],
        }));
        return {
          providers: [],
          agyAccountsInstalled: agyFallback.installed,
          agyDefaultAccountId: agyFallback.resolvedDefaultAccountId,
          agyAccounts: agyFallback.accounts,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async registryGet(
      _input: RpcInput<typeof wikiRegistryGetRpc>,
    ): Promise<RpcOutput<typeof wikiRegistryGetRpc>> {
      const reg = await readWorkspaceRegistry();
      return {
        customProjects: reg.customProjects,
        ignoredWorkspaces: reg.ignoredWorkspaces,
        projectSpaces: reg.projectSpaces,
        exportConfigs: reg.exportConfigs,
      };
    },

    async ignoredWorkspacesSet(
      input: RpcInput<typeof wikiIgnoredWorkspacesSetRpc>,
    ): Promise<RpcOutput<typeof wikiIgnoredWorkspacesSetRpc>> {
      return setWorkspaceIgnored(input.rootPath, input.ignored);
    },

    async customProjectsUpsert(
      input: RpcInput<typeof wikiCustomProjectsUpsertRpc>,
    ): Promise<RpcOutput<typeof wikiCustomProjectsUpsertRpc>> {
      const res = await upsertCustomProjects(input.projects);
      return {
        ok: res.errors.length === 0 || res.added.length > 0,
        added: res.added,
        errors: res.errors,
        customProjects: res.customProjects,
      };
    },

    async customProjectsRemove(
      input: RpcInput<typeof wikiCustomProjectsRemoveRpc>,
    ): Promise<RpcOutput<typeof wikiCustomProjectsRemoveRpc>> {
      return removeCustomProject(input.id);
    },

    async scanDirectories(
      input: RpcInput<typeof wikiScanDirectoriesRpc>,
    ): Promise<RpcOutput<typeof wikiScanDirectoriesRpc>> {
      return scanDirectories({
        paths: input.paths,
        maxDepth: input.maxDepth,
        includeNonGitDirectChildren: input.includeNonGitDirectChildren,
      });
    },

    async projectSpacesUpsertFolders(
      input: RpcInput<typeof wikiProjectSpacesUpsertFoldersRpc>,
    ): Promise<RpcOutput<typeof wikiProjectSpacesUpsertFoldersRpc>> {
      const res = await upsertProjectSpaceFolders(
        input.projectRootPath,
        input.folders,
      );
      return {
        ok: res.errors.length === 0,
        errors: res.errors,
        spaces: res.spaces,
      };
    },

    async projectSpacesRemoveFolder(
      input: RpcInput<typeof wikiProjectSpacesRemoveFolderRpc>,
    ): Promise<RpcOutput<typeof wikiProjectSpacesRemoveFolderRpc>> {
      const spaces = await removeProjectSpaceFolder(
        input.projectRootPath,
        input.folderId,
      );
      return { ok: true, spaces };
    },

    async projectSpacesUpsertComposite(
      input: RpcInput<typeof wikiProjectSpacesUpsertCompositeRpc>,
    ): Promise<RpcOutput<typeof wikiProjectSpacesUpsertCompositeRpc>> {
      return upsertCompositeSpace(input);
    },

    async projectSpacesRemoveComposite(
      input: RpcInput<typeof wikiProjectSpacesRemoveCompositeRpc>,
    ): Promise<RpcOutput<typeof wikiProjectSpacesRemoveCompositeRpc>> {
      const spaces = await removeCompositeSpace(input);
      return { ok: true, spaces };
    },

    async projectSpacesSetActive(
      input: RpcInput<typeof wikiProjectSpacesSetActiveRpc>,
    ): Promise<RpcOutput<typeof wikiProjectSpacesSetActiveRpc>> {
      await setProjectActiveSpace(input.projectRootPath, input.activeRootPath);
      return { ok: true };
    },

    async exportConfigGet(
      input: RpcInput<typeof wikiExportConfigGetRpc>,
    ): Promise<RpcOutput<typeof wikiExportConfigGetRpc>> {
      const config = await getSpaceExportConfig(input.rootPath);
      const resolvedDefaultDir = resolveExportTargetDir(
        input.rootPath,
        config.defaultDir,
      );
      return { config, resolvedDefaultDir };
    },

    async exportConfigSave(
      input: RpcInput<typeof wikiExportConfigSaveRpc>,
    ): Promise<RpcOutput<typeof wikiExportConfigSaveRpc>> {
      const comp = await findCompositeByRootPath(input.rootPath);
      const protectedRoots = [
        input.rootPath,
        ...(comp?.composite.members.map((m) => m.sourcePath) ?? []),
      ];

      const resolvedDefault = resolveExportTargetDir(
        input.rootPath,
        input.config.defaultDir,
      );
      const err =
        (await validateExportTargetDir(resolvedDefault, protectedRoots)) ??
        (await assertSafeTargetDirRoot(resolvedDefault, {
          baseRoot: input.rootPath,
          rawTargetDir: input.config.defaultDir,
        }));
      if (err) {
        return {
          ok: false,
          error: err,
          config: await getSpaceExportConfig(input.rootPath),
        };
      }
      for (const rule of input.config.moduleExports ?? []) {
        if (!rule.targetDir.trim()) continue;
        const cleanPrefix = rule.entryPrefix.trim().replace(/^\/+|\/+$/g, "");
        const matchingMember = comp?.composite.members.find(
          (m) => m.moduleName === cleanPrefix,
        );
        const baseForRule = matchingMember?.sourcePath || input.rootPath;
        const resolvedRuleDir = resolveExportTargetDir(baseForRule, rule.targetDir);
        const ruleErr =
          (await validateExportTargetDir(resolvedRuleDir, protectedRoots)) ??
          (await assertSafeTargetDirRoot(resolvedRuleDir, {
            baseRoot: baseForRule,
            rawTargetDir: rule.targetDir,
          }));
        if (ruleErr) {
          return {
            ok: false,
            error: `模块「${rule.label || rule.entryPrefix}」: ${ruleErr}`,
            config: await getSpaceExportConfig(input.rootPath),
          };
        }
      }
      const saved = await saveSpaceExportConfig(input.rootPath, input.config);
      return { ok: true, error: null, config: saved };
    },

    async githubSyncStatus(
      input: RpcInput<typeof wikiGithubSyncStatusRpc>,
    ): Promise<RpcOutput<typeof wikiGithubSyncStatusRpc>> {
      return inspectGithubWikiSync(input.rootPath, {
        probeRemote: input.probeRemote,
      });
    },

    async githubSyncInstall(
      input: RpcInput<typeof wikiGithubSyncInstallRpc>,
    ): Promise<RpcOutput<typeof wikiGithubSyncInstallRpc>> {
      return installGithubWikiSyncWorkflow(input.rootPath, input.branches);
    },

    async githubSyncPush(
      input: RpcInput<typeof wikiGithubSyncPushRpc>,
    ): Promise<RpcOutput<typeof wikiGithubSyncPushRpc>> {
      return pushGithubWikiNow(input.rootPath, { trigger: "manual" });
    },

    async githubSyncAutoPush(
      input: RpcInput<typeof wikiGithubSyncAutoPushRpc>,
    ): Promise<RpcOutput<typeof wikiGithubSyncAutoPushRpc>> {
      const prev = await getGithubWikiSyncRecord(input.rootPath);
      const enabled = await setGithubWikiAutoPush(input.rootPath, input.enabled);
      if (!prev.autoPush && enabled) {
        await autoSyncWatcher?.baselineCurrentAutoRun(input.rootPath, "wiki");
      }
      return { ok: true, enabled };
    },

    async githubPagesStatus(
      input: RpcInput<typeof wikiGithubPagesStatusRpc>,
    ): Promise<RpcOutput<typeof wikiGithubPagesStatusRpc>> {
      return inspectGithubPagesSync(input.rootPath, {
        probeRemote: input.probeRemote,
      });
    },

    async githubPagesPublish(
      input: RpcInput<typeof wikiGithubPagesPublishRpc>,
    ): Promise<RpcOutput<typeof wikiGithubPagesPublishRpc>> {
      return publishGithubPagesNow(input.rootPath, {
        branch: input.branch,
        trigger: "manual",
      });
    },

    async githubPagesAutoPublish(
      input: RpcInput<typeof wikiGithubPagesAutoPublishRpc>,
    ): Promise<RpcOutput<typeof wikiGithubPagesAutoPublishRpc>> {
      const prev = await getGithubWikiSyncRecord(input.rootPath);
      const enabled = await setGithubPagesAutoPublish(
        input.rootPath,
        input.enabled,
      );
      if (!prev.autoPublishPages && enabled) {
        await autoSyncWatcher?.baselineCurrentAutoRun(input.rootPath, "pages");
      }
      return { ok: true, enabled };
    },

    async githubPagesInstallWorkflow(
      input: RpcInput<typeof wikiGithubPagesInstallWorkflowRpc>,
    ): Promise<RpcOutput<typeof wikiGithubPagesInstallWorkflowRpc>> {
      return installGithubPagesWorkflow(input.rootPath, input.branches);
    },

    async stats(
      input: RpcInput<typeof wikiStatsRpc>,
    ): Promise<RpcOutput<typeof wikiStatsRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      const lang = validateLanguageParam(input.language);
      const target = await resolveWikiTarget(input.rootPath, lang);
      return computeWikiStats(
        target.effectiveRoot,
        target.effectiveLanguage || currentSettings.defaultLanguage || "zh-CN",
        currentSettings,
      );
    },

    async gitSyncStatus(
      input: RpcInput<typeof wikiGitSyncStatusRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncStatusRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return getGitSyncStatus(input.rootPath, {
        checkRemote: input.checkRemote,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncConfigGet(
      input: RpcInput<typeof wikiGitSyncConfigGetRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncConfigGetRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return getGitSyncConfig(input.rootPath, {
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncConfigSave(
      input: RpcInput<typeof wikiGitSyncConfigSaveRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncConfigSaveRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      if (
        input.applyHooks !== false &&
        currentSettings.syncToRwikiConfig &&
        currentSettings.executorMode !== "rwiki-config"
      ) {
        await syncSettingsToRwikiConfig(currentSettings).catch(() => {});
      }
      return saveGitSyncConfig(input.rootPath, input.config, {
        applyHooks: input.applyHooks,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncTest(
      input: RpcInput<typeof wikiGitSyncTestRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncTestRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return testGitSyncConnection(input.rootPath, {
        mode: input.mode,
        targetType: input.targetType,
        remote: input.remote,
        remoteUrl: input.remoteUrl,
        branch: input.branch,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncPull(
      input: RpcInput<typeof wikiGitSyncPullRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncPullRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return runGitSyncPull(input.rootPath, {
        force: input.force,
        dryRun: input.dryRun,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncPush(
      input: RpcInput<typeof wikiGitSyncPushRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncPushRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return runGitSyncPush(input.rootPath, {
        dryRun: input.dryRun,
        message: input.message,
        rwikiPath: currentSettings.rwikiPath,
        trigger: "manual",
      });
    },

    async gitSyncRun(
      input: RpcInput<typeof wikiGitSyncRunRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncRunRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      if (
        !input.dryRun &&
        currentSettings.syncToRwikiConfig &&
        currentSettings.executorMode !== "rwiki-config"
      ) {
        await syncSettingsToRwikiConfig(currentSettings).catch(() => {});
      }
      return runGitSyncOrchestrate(input.rootPath, {
        dryRun: input.dryRun,
        rwikiPath: currentSettings.rwikiPath,
        trigger: "manual",
      });
    },

    async gitSyncHistory(
      input: RpcInput<typeof wikiGitSyncHistoryRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncHistoryRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return getGitSyncHistory(input.rootPath, {
        limit: input.limit,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncMigrateCheck(
      input: RpcInput<typeof wikiGitSyncMigrateCheckRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncMigrateCheckRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return checkGitSyncMigration(input.rootPath, input.targetMode, {
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitSyncPreview(
      input: RpcInput<typeof wikiGitSyncPreviewRpc>,
    ): Promise<RpcOutput<typeof wikiGitSyncPreviewRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      if (
        input.action === "generate" &&
        currentSettings.syncToRwikiConfig &&
        currentSettings.executorMode !== "rwiki-config"
      ) {
        await syncSettingsToRwikiConfig(currentSettings).catch(() => {});
      }
      return runGitSyncPreview(input.rootPath, input.action, {
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitMergeStatus(
      input: RpcInput<typeof wikiGitMergeStatusRpc>,
    ): Promise<RpcOutput<typeof wikiGitMergeStatusRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return getGitMergeStatus(input.rootPath, {
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitMergeSetup(
      input: RpcInput<typeof wikiGitMergeSetupRpc>,
    ): Promise<RpcOutput<typeof wikiGitMergeSetupRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return setupGitMergeDriver(input.rootPath, {
        uninstall: input.uninstall,
        rwikiPath: currentSettings.rwikiPath,
      });
    },

    async gitMergeResolve(
      input: RpcInput<typeof wikiGitMergeResolveRpc>,
    ): Promise<RpcOutput<typeof wikiGitMergeResolveRpc>> {
      const currentSettings = await readCurrentSettings(settingsHandle);
      return resolveGitMergeConflicts(input.rootPath, {
        applyPath: input.applyPath,
        content: input.content,
        rwikiPath: currentSettings.rwikiPath,
      });
    },
  };
}
