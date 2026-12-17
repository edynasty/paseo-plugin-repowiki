import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { WikiStatsOutput } from "../shared/rpc";
import type { RepoWikiSettingsValues } from "../shared/settings";
import { execRwiki, parseJsonSafe, resolveRwikiBinary } from "./rwiki";

function sanitizeWorktreeSlug(name: string): string {
  let out = "";
  for (const ch of name) {
    if (
      (ch >= "a" && ch <= "z") ||
      (ch >= "A" && ch <= "Z") ||
      (ch >= "0" && ch <= "9") ||
      ch === "-" ||
      ch === "_" ||
      ch === "."
    ) {
      out += ch;
    } else {
      out += "_";
    }
  }
  return out || "project";
}

function getRwikiStateHome(): string {
  if (process.env.RWIKI_HOME?.trim()) {
    return path.resolve(process.env.RWIKI_HOME.trim());
  }
  if (process.platform === "win32" && process.env.LocalAppData?.trim()) {
    return path.join(process.env.LocalAppData.trim(), "rwiki");
  }
  if (
    process.env.XDG_STATE_HOME?.trim() &&
    path.isAbsolute(process.env.XDG_STATE_HOME.trim())
  ) {
    return path.join(process.env.XDG_STATE_HOME.trim(), "rwiki");
  }
  return path.join(os.homedir(), ".local", "state", "rwiki");
}

export async function resolveRwikiStateDir(workRoot: string): Promise<string> {
  const home = getRwikiStateHome();
  let canonical = path.resolve(workRoot);
  try {
    canonical = await fs.realpath(workRoot);
  } catch {
    // ignore realpath error
  }
  const candidates = new Set<string>([canonical, path.resolve(workRoot)]);
  for (const cand of candidates) {
    const hash = crypto
      .createHash("sha256")
      .update(cand)
      .digest("hex")
      .slice(0, 12);
    const dir = path.join(
      home,
      "worktrees",
      `${sanitizeWorktreeSlug(path.basename(cand))}-${hash}`,
    );
    try {
      const st = await fs.lstat(dir);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        return dir;
      }
    } catch {
      // try next candidate
    }
  }
  const hash = crypto
    .createHash("sha256")
    .update(canonical)
    .digest("hex")
    .slice(0, 12);
  return path.join(
    home,
    "worktrees",
    `${sanitizeWorktreeSlug(path.basename(canonical))}-${hash}`,
  );
}

function stripFrontmatter(raw: string): { title: string; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  let title = "";
  let body = normalized;
  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const fm = normalized.slice(4, endIdx);
      for (const line of fm.split("\n")) {
        const m = line.match(/^title:\s*(.+)$/);
        if (m) {
          title = m[1].trim().replace(/^["']|["']$/g, "");
          break;
        }
      }
      body = normalized.slice(endIdx + 5);
    }
  }
  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) title = h1[1].trim();
  }
  return { title, body };
}

function countBodyMetrics(body: string): {
  chars: number;
  words: number;
  lines: number;
  mermaidCount: number;
  codeBlockCount: number;
  citationCount: number;
} {
  // Visible non-whitespace characters (standard Chinese/mixed article "字数")
  const chars = body.replace(/\s+/g, "").length;
  // CJK characters count as 1 word each + contiguous Latin/digit sequences count as 1 word each
  const cjkMatches = body.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  const latinMatches = body.match(/[A-Za-z0-9_]+/g);
  const words = (cjkMatches?.length ?? 0) + (latinMatches?.length ?? 0);
  const lines = body ? body.split("\n").length : 0;

  const mermaidMatches = body.match(/```[ \t]*mermaid\b/gi);
  const mermaidCount = mermaidMatches?.length ?? 0;

  const fenceMatches = body.match(/^```/gm);
  const codeBlockCount = Math.floor((fenceMatches?.length ?? 0) / 2);

  // Citations like `path/to/file.go:12-34` or `file.ts:42`
  const citationMatches = body.match(
    /`[A-Za-z0-9_./-]+\.[A-Za-z0-9]+:\d+(?:-\d+)?`/g,
  );
  const citationCount = citationMatches?.length ?? 0;

  return { chars, words, lines, mermaidCount, codeBlockCount, citationCount };
}

interface RawRunJson {
  run_id?: string;
  operation?: string;
  executor?: string;
  requested_model?: string;
  observed_model?: string;
  requested_reasoning_effort?: string;
  concurrency?: number;
  status?: string;
  pid?: number;
  started?: string;
  finished?: string;
  seconds?: number;
  planned?: number;
  published?: number;
  failed?: number;
  cache_hit_rate?: number;
  cache_telemetry?: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

interface RawSummaryJson {
  run?: string;
  operation?: string;
  executor?: string;
  requestedModel?: string;
  observedModel?: string;
  requestedReasoningEffort?: string;
  started?: string;
  seconds?: number;
  planned?: number;
  published?: number;
  failed?: number;
  coverage?: {
    codeFiles?: number;
    coveredFiles?: number;
    percent?: number;
  };
  usage?: {
    promptTokens?: number;
    cachedTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    uncachedInputTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    observedModelRequests?: number;
    toolCalls?: number;
    cacheTelemetry?: string;
    measuredCacheHitRate?: number;
  };
}

function describeConfigured(settings: RepoWikiSettingsValues): {
  executor: string;
  model: string;
  reasoningEffort: string;
  concurrency: number;
} {
  const concurrency = settings.concurrency > 0 ? settings.concurrency : 2;
  if (settings.executorMode === "paseo") {
    return {
      executor: `paseo (${settings.paseoProvider || "codex"})`,
      model: settings.paseoModel || "default",
      reasoningEffort: settings.paseoReasoningEffort || "default",
      concurrency,
    };
  }
  if (settings.executorMode === "agent") {
    return {
      executor: `agent:${settings.agentPreset || "codex"}`,
      model: settings.agentModel || "default",
      reasoningEffort: settings.agentReasoningEffort || "default",
      concurrency,
    };
  }
  if (settings.executorMode === "api") {
    return {
      executor: `api:${settings.providerPreset || "custom"}`,
      model: settings.model || "default",
      reasoningEffort: settings.reasoningEffort || "default",
      concurrency,
    };
  }
  return {
    executor: "rwiki-config",
    model: "from config.yaml",
    reasoningEffort: "default",
    concurrency,
  };
}

export async function computeWikiStats(
  workRoot: string,
  language: string,
  settings: RepoWikiSettingsValues,
): Promise<WikiStatsOutput> {
  const generatedAt = new Date().toISOString();
  const configured = describeConfigured(settings);

  // 1. Scan .rwiki/knowledge markdown entries
  const knowledgeDir = path.join(workRoot, ".rwiki", "knowledge");
  let totalArticles = 0;
  let totalChars = 0;
  let totalWords = 0;
  let totalLines = 0;
  let totalBytes = 0;
  let mermaidCount = 0;
  let codeBlockCount = 0;
  let citationCount = 0;
  let latestMs = 0;

  const categoryMap = new Map<
    string,
    { id: string; label: string; articles: number; chars: number; bytes: number }
  >();
  const articleList: Array<{
    id: string;
    title: string;
    chars: number;
    lines: number;
    mermaidCount: number;
  }> = [];

  const walkKnowledge = async (dir: string, relPrefix: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkKnowledge(
          full,
          relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
          depth + 1,
        );
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        try {
          const st = await fs.lstat(full);
          if (st.isSymbolicLink() || !st.isFile() || st.size > 4 * 1024 * 1024) {
            continue;
          }
          if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
          const raw = await fs.readFile(full, "utf8");
          const id = (
            relPrefix ? `${relPrefix}/${entry.name}` : entry.name
          ).replace(/\.md$/i, "");
          const { title, body } = stripFrontmatter(raw);
          const m = countBodyMetrics(body);

          totalArticles += 1;
          totalChars += m.chars;
          totalWords += m.words;
          totalLines += m.lines;
          totalBytes += st.size;
          mermaidCount += m.mermaidCount;
          codeBlockCount += m.codeBlockCount;
          citationCount += m.citationCount;

          const topSeg = id.includes("/") ? id.split("/")[0] : "_root";
          const catLabel = topSeg === "_root" ? "总览 / 顶层" : topSeg;
          const prev = categoryMap.get(topSeg) ?? {
            id: topSeg,
            label: catLabel,
            articles: 0,
            chars: 0,
            bytes: 0,
          };
          prev.articles += 1;
          prev.chars += m.chars;
          prev.bytes += st.size;
          categoryMap.set(topSeg, prev);

          articleList.push({
            id,
            title: title || id,
            chars: m.chars,
            lines: m.lines,
            mermaidCount: m.mermaidCount,
          });
        } catch {
          // ignore unreadable entry
        }
      }
    }
  };

  try {
    const kStat = await fs.lstat(knowledgeDir);
    if (!kStat.isSymbolicLink() && kStat.isDirectory()) {
      await walkKnowledge(knowledgeDir, "", 0);
    }
  } catch {
    // knowledge dir may not exist yet
  }

  // 2. Fetch freshness counts from rwiki status --json (best effort, fast)
  let freshArticles = 0;
  let staleArticles = 0;
  let unknownArticles = 0;
  let invalidArticles = 0;
  try {
    const bin = await resolveRwikiBinary(settings.rwikiPath);
    if (bin.available) {
      const { stdout } = await execRwiki(bin.path, ["status", "--json"], {
        cwd: workRoot,
        timeoutMs: 8_000,
      });
      const st = parseJsonSafe<{
        knowledge?: {
          fresh?: number;
          stale?: number;
          unknown?: number;
          invalid?: number;
        };
        counts?: {
          fresh?: number;
          stale?: number;
          unknown?: number;
          invalid?: number;
        };
      }>(stdout);
      const counts = st?.knowledge ?? st?.counts;
      if (counts) {
        freshArticles = Number(counts.fresh ?? 0);
        staleArticles = Number(counts.stale ?? 0);
        unknownArticles = Number(counts.unknown ?? 0);
        invalidArticles = Number(counts.invalid ?? 0);
      }
    }
  } catch {
    // non-fatal
  }

  // 3. Scan stateDir/runs/*/run.json + summary.json for tokens, cache, speed, model, effort
  const stateDir = await resolveRwikiStateDir(workRoot);
  const runsDir = path.join(stateDir, "runs");
  const recentRuns: WikiStatsOutput["recentRuns"] = [];
  let latestCoverage: WikiStatsOutput["content"]["coverage"] = null;

  let runNames: string[] = [];
  try {
    const entries = await fs.readdir(runsDir, { withFileTypes: true });
    runNames = entries
      .filter((e) => !e.isSymbolicLink() && e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 60);
  } catch {
    runNames = [];
  }

  let totalRuns = 0;
  let completedRuns = 0;
  let failedRuns = 0;
  let activeRuns = 0;
  let totalPublished = 0;
  let totalFailedTasks = 0;
  let totalSeconds = 0;

  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalUncachedInputTokens = 0;
  let totalCompletionTokens = 0;
  let totalReasoningTokens = 0;
  let totalInnerTurns = 0;
  let totalToolCalls = 0;

  let measuredPromptForCache = 0;
  let measuredCachedForCache = 0;
  let measuredRuns = 0;
  let unmeasuredRuns = 0;

  let speedCompletionTokens = 0;
  let speedTotalTokens = 0;
  let speedSeconds = 0;
  let publishedArticlesWithDur = 0;
  let publishedDurationSec = 0;

  const modelAggMap = new Map<
    string,
    {
      model: string;
      reasoningEffort: string;
      executor: string;
      runs: number;
      published: number;
      failed: number;
      seconds: number;
      promptTokens: number;
      cachedTokens: number;
      uncachedInputTokens: number;
      completionTokens: number;
      reasoningTokens: number;
      measuredPrompt: number;
      measuredCached: number;
      speedCompletion: number;
      speedSec: number;
    }
  >();

  for (const runId of runNames) {
    const runPath = path.join(runsDir, runId);
    let runMeta: RawRunJson | null = null;
    let summary: RawSummaryJson | null = null;

    try {
      const runJsonPath = path.join(runPath, "run.json");
      const st = await fs.lstat(runJsonPath);
      if (!st.isSymbolicLink() && st.isFile() && st.size <= 4 * 1024 * 1024) {
        const raw = await fs.readFile(runJsonPath, "utf8");
        runMeta = parseJsonSafe<RawRunJson>(raw);
      }
    } catch {
      // ignore missing run.json
    }
    try {
      const summaryJsonPath = path.join(runPath, "summary.json");
      const st = await fs.lstat(summaryJsonPath);
      if (!st.isSymbolicLink() && st.isFile() && st.size <= 4 * 1024 * 1024) {
        const raw = await fs.readFile(summaryJsonPath, "utf8");
        summary = parseJsonSafe<RawSummaryJson>(raw);
      }
    } catch {
      // running or interrupted run may lack summary.json
    }

    if (!runMeta && !summary) continue;

    if (!latestCoverage && summary?.coverage && (summary.coverage.codeFiles ?? 0) > 0) {
      latestCoverage = {
        codeFiles: Number(summary.coverage.codeFiles ?? 0),
        coveredFiles: Number(summary.coverage.coveredFiles ?? 0),
        percent: Number(summary.coverage.percent ?? 0),
      };
    }

    const operation = runMeta?.operation || summary?.operation || "generate";
    let status = runMeta?.status || ((summary?.failed ?? 0) > 0 ? "failed" : "completed");
    if (status === "running" && runMeta?.pid && !isPidAlive(runMeta.pid)) {
      status = "interrupted";
    }
    const startedAt = runMeta?.started || summary?.started || "";
    const finishedAt = runMeta?.finished ?? null;
    const seconds = Number(runMeta?.seconds ?? summary?.seconds ?? 0);
    const executor = runMeta?.executor || summary?.executor || "";
    const requestedModel = runMeta?.requested_model || summary?.requestedModel || "";
    const observedModel = runMeta?.observed_model || summary?.observedModel || "";
    const reasoningEffort =
      runMeta?.requested_reasoning_effort || summary?.requestedReasoningEffort || "";
    const concurrency = Number(runMeta?.concurrency ?? 0);
    const planned = Number(runMeta?.planned ?? summary?.planned ?? 0);
    const published = Number(runMeta?.published ?? summary?.published ?? 0);
    const failed = Number(runMeta?.failed ?? summary?.failed ?? 0);

    const u = summary?.usage;
    const promptTokens = Number(u?.promptTokens ?? 0);
    const cachedTokens = Number(u?.cacheReadTokens ?? u?.cachedTokens ?? 0);
    const cacheWriteTokens = Number(u?.cacheWriteTokens ?? 0);
    const uncachedInputTokens = Number(
      u?.uncachedInputTokens ?? Math.max(promptTokens - cachedTokens, 0),
    );
    const completionTokens = Number(u?.completionTokens ?? 0);
    const reasoningTokens = Number(u?.reasoningTokens ?? 0);
    const runTotalTokens = promptTokens + completionTokens;
    const innerTurns = Number(u?.observedModelRequests ?? 0);
    const toolCalls = Number(u?.toolCalls ?? 0);
    const cacheTelemetry =
      u?.cacheTelemetry || runMeta?.cache_telemetry || "unmeasured";

    let cacheHitRate: number | null = null;
    if (typeof u?.measuredCacheHitRate === "number" && Number.isFinite(u.measuredCacheHitRate)) {
      cacheHitRate = Number(u.measuredCacheHitRate.toFixed(2));
    } else if (
      typeof runMeta?.cache_hit_rate === "number" &&
      Number.isFinite(runMeta.cache_hit_rate)
    ) {
      cacheHitRate = Number(runMeta.cache_hit_rate.toFixed(2));
    } else if (cacheTelemetry === "measured" && promptTokens > 0) {
      cacheHitRate = Number(((cachedTokens / promptTokens) * 100).toFixed(2));
    }

    const outputTokensPerSec =
      completionTokens > 0 && seconds > 0
        ? Number((completionTokens / seconds).toFixed(1))
        : null;

    totalRuns += 1;
    if (status === "completed") completedRuns += 1;
    else if (status === "running") activeRuns += 1;
    else failedRuns += 1;

    totalPublished += published;
    totalFailedTasks += failed;
    if (seconds > 0) totalSeconds += seconds;

    totalPromptTokens += promptTokens;
    totalCachedTokens += cachedTokens;
    totalCacheWriteTokens += cacheWriteTokens;
    totalUncachedInputTokens += uncachedInputTokens;
    totalCompletionTokens += completionTokens;
    totalReasoningTokens += reasoningTokens;
    totalInnerTurns += innerTurns;
    totalToolCalls += toolCalls;

    if (cacheTelemetry === "measured" && promptTokens > 0) {
      measuredRuns += 1;
      measuredPromptForCache += promptTokens;
      measuredCachedForCache += cachedTokens;
    } else if (status !== "running") {
      unmeasuredRuns += 1;
    }

    if (completionTokens > 0 && seconds > 0) {
      speedCompletionTokens += completionTokens;
      speedTotalTokens += runTotalTokens;
      speedSeconds += seconds;
    }
    if (published > 0 && seconds > 0) {
      publishedArticlesWithDur += published;
      publishedDurationSec += seconds;
    }

    const effectiveModel = observedModel || requestedModel || "unknown";
    const effectiveEffort = reasoningEffort || "default";
    const mKey = `${effectiveModel}::${effectiveEffort}::${executor}`;
    const mRow = modelAggMap.get(mKey) ?? {
      model: effectiveModel,
      reasoningEffort: effectiveEffort,
      executor: executor || "default",
      runs: 0,
      published: 0,
      failed: 0,
      seconds: 0,
      promptTokens: 0,
      cachedTokens: 0,
      uncachedInputTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      measuredPrompt: 0,
      measuredCached: 0,
      speedCompletion: 0,
      speedSec: 0,
    };
    mRow.runs += 1;
    mRow.published += published;
    mRow.failed += failed;
    if (seconds > 0) mRow.seconds += seconds;
    mRow.promptTokens += promptTokens;
    mRow.cachedTokens += cachedTokens;
    mRow.uncachedInputTokens += uncachedInputTokens;
    mRow.completionTokens += completionTokens;
    mRow.reasoningTokens += reasoningTokens;
    if (cacheTelemetry === "measured" && promptTokens > 0) {
      mRow.measuredPrompt += promptTokens;
      mRow.measuredCached += cachedTokens;
    }
    if (completionTokens > 0 && seconds > 0) {
      mRow.speedCompletion += completionTokens;
      mRow.speedSec += seconds;
    }
    modelAggMap.set(mKey, mRow);

    if (recentRuns.length < 20) {
      recentRuns.push({
        runId: runMeta?.run_id || summary?.run || runId,
        operation,
        status,
        startedAt,
        finishedAt,
        seconds: Number(seconds.toFixed(1)),
        executor,
        requestedModel,
        observedModel,
        reasoningEffort,
        concurrency,
        planned,
        published,
        failed,
        promptTokens,
        cachedTokens,
        uncachedInputTokens,
        completionTokens,
        reasoningTokens,
        totalTokens: runTotalTokens,
        cacheHitRate,
        cacheTelemetry,
        innerTurns,
        toolCalls,
        outputTokensPerSec,
      });
    }
  }

  const avgCharsPerArticle =
    totalArticles > 0 ? Math.round(totalChars / totalArticles) : 0;
  const overallCacheHitRate =
    measuredPromptForCache > 0
      ? Number(((measuredCachedForCache / measuredPromptForCache) * 100).toFixed(2))
      : null;

  const outputTokensPerSec =
    speedSeconds > 0 ? Number((speedCompletionTokens / speedSeconds).toFixed(1)) : null;
  const totalTokensPerSec =
    speedSeconds > 0 ? Number((speedTotalTokens / speedSeconds).toFixed(1)) : null;
  const avgSecondsPerArticle =
    publishedArticlesWithDur > 0
      ? Number((publishedDurationSec / publishedArticlesWithDur).toFixed(1))
      : null;
  const articlesPerHour =
    avgSecondsPerArticle && avgSecondsPerArticle > 0
      ? Number((3600 / avgSecondsPerArticle).toFixed(1))
      : null;
  const charsPerMinute =
    avgSecondsPerArticle && avgSecondsPerArticle > 0 && avgCharsPerArticle > 0
      ? Math.round((avgCharsPerArticle / avgSecondsPerArticle) * 60)
      : null;

  const categories = Array.from(categoryMap.values()).sort(
    (a, b) => b.chars - a.chars,
  );
  const topArticles = articleList
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 8);

  const models = Array.from(modelAggMap.values())
    .sort((a, b) => b.runs - a.runs || b.promptTokens + b.completionTokens - (a.promptTokens + a.completionTokens))
    .map((m) => ({
      model: m.model,
      reasoningEffort: m.reasoningEffort,
      executor: m.executor,
      runs: m.runs,
      published: m.published,
      failed: m.failed,
      seconds: Number(m.seconds.toFixed(1)),
      promptTokens: m.promptTokens,
      cachedTokens: m.cachedTokens,
      uncachedInputTokens: m.uncachedInputTokens,
      completionTokens: m.completionTokens,
      reasoningTokens: m.reasoningTokens,
      totalTokens: m.promptTokens + m.completionTokens,
      cacheHitRate:
        m.measuredPrompt > 0
          ? Number(((m.measuredCached / m.measuredPrompt) * 100).toFixed(2))
          : null,
      outputTokensPerSec:
        m.speedSec > 0 ? Number((m.speedCompletion / m.speedSec).toFixed(1)) : null,
    }));

  return {
    ok: true,
    rootPath: workRoot,
    language,
    generatedAt,
    configured,
    content: {
      totalArticles,
      freshArticles,
      staleArticles,
      unknownArticles,
      invalidArticles,
      totalChars,
      totalWords,
      totalLines,
      totalBytes,
      avgCharsPerArticle,
      mermaidCount,
      codeBlockCount,
      citationCount,
      latestUpdatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
      coverage: latestCoverage,
      categories,
      topArticles,
    },
    tokens: {
      totalRuns,
      completedRuns,
      failedRuns,
      activeRuns,
      totalPublished,
      totalFailedTasks,
      totalSeconds: Number(totalSeconds.toFixed(1)),
      totalPromptTokens,
      totalCachedTokens,
      totalCacheWriteTokens,
      totalUncachedInputTokens,
      totalCompletionTokens,
      totalReasoningTokens,
      totalTokens: totalPromptTokens + totalCompletionTokens,
      totalInnerTurns,
      totalToolCalls,
      overallCacheHitRate,
      measuredRuns,
      unmeasuredRuns,
    },
    speed: {
      outputTokensPerSec,
      totalTokensPerSec,
      avgSecondsPerArticle,
      articlesPerHour,
      charsPerMinute,
    },
    models,
    recentRuns,
  };
}
