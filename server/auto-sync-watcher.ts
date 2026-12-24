import * as fs from "node:fs/promises";
import * as path from "node:path";
import { publishGithubPagesNow } from "./github-pages-sync";
import { pushGithubWikiNow } from "./github-wiki-sync";
import { runGitSyncOrchestrate, runGitSyncPull } from "./git-sync";
import { resolveRwikiStateDir } from "./stats";
import {
  isWorkspaceIgnored,
  markGithubPagesAutoPublishRun,
  markGithubWikiAutoPushRun,
  readWorkspaceRegistry,
} from "./workspace-registry";

const MAX_AUTO_JSON_BYTES = 64 * 1024;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_INITIAL_DELAY_MS = 1_500;
const DEFAULT_GENERIC_GIT_SYNC_INTERVAL_MS = 60_000;

interface ParsedAutoResult {
  runId: string;
  ok: boolean;
  published: number;
  completedAtMs: number;
}

export interface HookAutoSyncWatcherOptions {
  pushWiki?: (
    rootPath: string,
    meta?: { runId?: string },
  ) => Promise<{ ok: boolean; message: string }>;
  publishPages?: (
    rootPath: string,
    meta?: { runId?: string },
  ) => Promise<{ ok: boolean; message: string }>;
  gitSyncPull?: (rootPath: string) => Promise<{ ok: boolean; message: string }>;
  gitSyncOrchestrate?: (
    rootPath: string,
  ) => Promise<{ ok: boolean; message: string }>;
  pollIntervalMs?: number;
  initialDelayMs?: number;
  genericGitSyncIntervalMs?: number;
}

async function readAutoResult(rootPath: string): Promise<ParsedAutoResult | null> {
  try {
    const stateDir = await resolveRwikiStateDir(rootPath);
    const autoPath = path.join(stateDir, "auto.json");
    const st = await fs.lstat(autoPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_AUTO_JSON_BYTES) {
      return null;
    }
    const raw = await fs.readFile(autoPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const runId = typeof parsed.run === "string" ? parsed.run.trim() : "";
    if (!runId || runId.length > 128) {
      return null;
    }
    const ok = parsed.ok === true;
    const published =
      typeof parsed.published === "number" && Number.isFinite(parsed.published)
        ? Math.max(0, Math.round(parsed.published))
        : 0;
    const startMs =
      typeof parsed.time === "string" ? Date.parse(parsed.time) : Number.NaN;
    const durationMs =
      typeof parsed.durationSeconds === "number" &&
      Number.isFinite(parsed.durationSeconds) &&
      parsed.durationSeconds >= 0
        ? parsed.durationSeconds * 1000
        : 0;
    const completedAtMs = Number.isFinite(startMs)
      ? startMs + durationMs
      : st.mtimeMs;
    return { runId, ok, published, completedAtMs };
  } catch {
    return null;
  }
}

function decideAutoSyncAction(
  runId: string,
  completedAtMs: number,
  lastAutoRunId: string | null,
  lastSyncAt: string | null,
): "skip" | "baseline" | "trigger" {
  if (lastAutoRunId === runId) {
    return "skip";
  }
  // On first observation (upgrading from an older plugin or first-time tracking),
  // baseline an older auto.json already covered by lastPushAt / lastPagesAt so
  // startup does not re-push stale runs.
  if (lastAutoRunId === null) {
    const lastSyncMs = lastSyncAt ? Date.parse(lastSyncAt) : Number.NaN;
    if (Number.isFinite(lastSyncMs) && completedAtMs <= lastSyncMs) {
      return "baseline";
    }
    return "trigger";
  }
  // Once an auto-update run ID has been observed, any distinct run ID
  // represents a newer hook completion and must trigger without relying on
  // wall-clock comparisons (which can race with slow pushes or clock skew).
  return "trigger";
}

async function isExistingDir(dirPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Watches `rwiki` hook `auto.json` state for repositories that have opted into
 * GitHub Wiki auto-push or GitHub Pages auto-publish, so background Git-hook
 * updates (`rwiki hook auto-update`) trigger publishing just like manual Paseo
 * UI generation/update jobs.
 */
export class HookAutoSyncWatcher {
  private readonly pushWiki: (
    rootPath: string,
    meta?: { runId?: string },
  ) => Promise<{ ok: boolean; message: string }>;
  private readonly publishPages: (
    rootPath: string,
    meta?: { runId?: string },
  ) => Promise<{ ok: boolean; message: string }>;
  private readonly gitSyncPull: (
    rootPath: string,
  ) => Promise<{ ok: boolean; message: string }>;
  private readonly gitSyncOrchestrate: (
    rootPath: string,
  ) => Promise<{ ok: boolean; message: string }>;
  private readonly pollIntervalMs: number;
  private readonly initialDelayMs: number;
  private readonly genericGitSyncIntervalMs: number;

  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private scanning = false;
  private stopped = false;
  private readonly inFlight = new Set<string>();
  private readonly activeTasks = new Set<Promise<void>>();
  private readonly lastGenericSyncAt = new Map<string, number>();

  constructor(options?: HookAutoSyncWatcherOptions) {
    this.pushWiki =
      options?.pushWiki ??
      ((rootPath, meta) =>
        pushGithubWikiNow(rootPath, {
          trigger: "auto-hook",
          runId: meta?.runId ?? null,
        }));
    this.publishPages =
      options?.publishPages ??
      ((rootPath, meta) =>
        publishGithubPagesNow(rootPath, {
          trigger: "auto-hook",
          runId: meta?.runId ?? null,
        }));
    this.gitSyncPull =
      options?.gitSyncPull ?? ((rootPath) => runGitSyncPull(rootPath));
    this.gitSyncOrchestrate =
      options?.gitSyncOrchestrate ??
      ((rootPath) =>
        runGitSyncOrchestrate(rootPath, { trigger: "auto-sync" }));
    this.pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.initialDelayMs = options?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.genericGitSyncIntervalMs =
      options?.genericGitSyncIntervalMs ?? DEFAULT_GENERIC_GIT_SYNC_INTERVAL_MS;
  }

  start(): void {
    this.stopped = false;
    if (this.initialTimer || this.intervalTimer) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.scanOnce();
    }, this.initialDelayMs);
    this.initialTimer.unref?.();

    this.intervalTimer = setInterval(() => {
      void this.scanOnce();
    }, this.pollIntervalMs);
    this.intervalTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    if (this.activeTasks.size > 0) {
      await Promise.allSettled([...this.activeTasks]);
    }
  }

  /**
   * Records any already-completed `auto.json` run ID when a user freshly
   * enables auto-push / auto-publish, so flipping the switch does not
   * retroactively push an older run while still catching the very next update.
   */
  async baselineCurrentAutoRun(
    rootPath: string,
    target: "wiki" | "pages",
  ): Promise<void> {
    const auto = await readAutoResult(rootPath);
    if (!auto) return;
    if (target === "wiki") {
      await markGithubWikiAutoPushRun(rootPath, auto.runId);
    } else {
      await markGithubPagesAutoPublishRun(rootPath, auto.runId);
    }
  }

  async scanOnce(): Promise<void> {
    if (this.stopped || this.scanning) return;
    this.scanning = true;
    const triggered: Promise<void>[] = [];
    try {
      const reg = await readWorkspaceRegistry();
      const entries = Object.entries(reg.githubWikiSync);
      for (const [rootPath, rec] of entries) {
        if (this.stopped) break;
        if (!rec.autoPush && !rec.autoPublishPages) continue;
        if (await isWorkspaceIgnored(rootPath)) continue;
        if (!(await isExistingDir(rootPath))) continue;

        const auto = await readAutoResult(rootPath);
        if (!auto || !auto.ok || auto.published <= 0) continue;

        if (rec.autoPush) {
          const action = decideAutoSyncAction(
            auto.runId,
            auto.completedAtMs,
            rec.lastAutoPushRunId,
            rec.lastPushAt,
          );
          if (action === "baseline") {
            await markGithubWikiAutoPushRun(rootPath, auto.runId);
          } else if (action === "trigger") {
            const key = `${rootPath}::wiki`;
            if (!this.inFlight.has(key)) {
              const task = this.runTarget(key, rootPath, auto.runId, "wiki");
              triggered.push(task);
            }
          }
        }

        if (rec.autoPublishPages) {
          const action = decideAutoSyncAction(
            auto.runId,
            auto.completedAtMs,
            rec.lastAutoPagesRunId,
            rec.lastPagesAt,
          );
          if (action === "baseline") {
            await markGithubPagesAutoPublishRun(rootPath, auto.runId);
          } else if (action === "trigger") {
            const key = `${rootPath}::pages`;
            if (!this.inFlight.has(key)) {
              const task = this.runTarget(key, rootPath, auto.runId, "pages");
              triggered.push(task);
            }
          }
        }
      }
      const now = Date.now();
      for (const [rootPath, gRec] of Object.entries(reg.gitSyncRoots ?? {})) {
        if (this.stopped) break;
        if (gRec.mode === "local") continue;
        const shouldCheckRemote =
          gRec.role === "publisher" && gRec.autoCheckRemote;
        const shouldAutoPull =
          !shouldCheckRemote && gRec.autoPull && gRec.mode === "git-branch";
        if (!shouldCheckRemote && !shouldAutoPull) continue;
        if (await isWorkspaceIgnored(rootPath)) continue;
        if (!(await isExistingDir(rootPath))) continue;

        const lastAt = this.lastGenericSyncAt.get(rootPath) ?? 0;
        if (now - lastAt < this.genericGitSyncIntervalMs) continue;

        const key = `${rootPath}::git-sync`;
        if (this.inFlight.has(key)) continue;
        this.lastGenericSyncAt.set(rootPath, now);
        const task = this.runGenericGitSync(
          key,
          rootPath,
          shouldCheckRemote ? "orchestrate" : "pull",
        );
        triggered.push(task);
      }
      if (triggered.length > 0) {
        await Promise.allSettled(triggered);
      }
    } catch (err) {
      console.error(
        `[paseo-plugin-repowiki] hook auto-sync scan failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.scanning = false;
    }
  }

  private runTarget(
    key: string,
    rootPath: string,
    runId: string,
    target: "wiki" | "pages",
  ): Promise<void> {
    this.inFlight.add(key);
    const p = (async () => {
      try {
        if (target === "wiki") {
          const res = await this.pushWiki(rootPath, { runId });
          if (!res.ok) {
            console.error(
              `[paseo-plugin-repowiki] GitHub Wiki hook auto-push failed (${rootPath}, run=${runId}): ${res.message}`,
            );
          }
          await markGithubWikiAutoPushRun(rootPath, runId);
        } else {
          const res = await this.publishPages(rootPath, { runId });
          if (!res.ok) {
            console.error(
              `[paseo-plugin-repowiki] GitHub Pages hook auto-publish failed (${rootPath}, run=${runId}): ${res.message}`,
            );
          }
          await markGithubPagesAutoPublishRun(rootPath, runId);
        }
      } catch (err) {
        console.error(
          `[paseo-plugin-repowiki] hook auto-sync (${target}) error (${rootPath}, run=${runId}): ${err instanceof Error ? err.message : String(err)}`,
        );
        if (target === "wiki") {
          await markGithubWikiAutoPushRun(rootPath, runId).catch(() => {});
        } else {
          await markGithubPagesAutoPublishRun(rootPath, runId).catch(() => {});
        }
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.activeTasks.add(p);
    void p.finally(() => this.activeTasks.delete(p));
    return p;
  }

  private runGenericGitSync(
    key: string,
    rootPath: string,
    kind: "orchestrate" | "pull",
  ): Promise<void> {
    this.inFlight.add(key);
    const p = (async () => {
      try {
        if (kind === "orchestrate") {
          const res = await this.gitSyncOrchestrate(rootPath);
          if (!res.ok) {
            console.error(
              `[paseo-plugin-repowiki] generic Git auto-check sync failed (${rootPath}): ${res.message}`,
            );
          }
        } else {
          const res = await this.gitSyncPull(rootPath);
          if (!res.ok) {
            console.error(
              `[paseo-plugin-repowiki] generic Git auto-pull failed (${rootPath}): ${res.message}`,
            );
          }
        }
      } catch (err) {
        console.error(
          `[paseo-plugin-repowiki] generic Git background sync (${kind}) error (${rootPath}): ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.activeTasks.add(p);
    void p.finally(() => this.activeTasks.delete(p));
    return p;
  }
}
