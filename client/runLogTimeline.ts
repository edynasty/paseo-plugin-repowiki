import type { WikiRunLogEvent } from "../shared/rpc";
import { formatTimeWithSeconds } from "./format";

export interface RunWorkerSummary {
  workerId: string;
  currentTaskId: string;
  status: "running" | "idle" | "stopped";
  eventCount: number;
  turnCount: number;
  toolCount: number;
}

export interface RunOverviewBanner {
  runId: string;
  operation: string;
  status: string;
  executor: string;
  model: string;
  reasoningEffort: string;
  concurrency: number;
  planned: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalOutputTokens: number;
  cacheHitRate: number | null;
}

export interface ToolCallEntry {
  sequence: number;
  timestamp: string;
  toolName: string;
  status: "started" | "completed" | "failed";
  durationMs: number;
  message: string;
}

export interface ToolCallSummary {
  name: string;
  count: number;
  failed: number;
}

export interface RunSystemBannerItem {
  kind: "system-banner";
  id: string;
  sequence: number;
  timestamp: string;
  eventType: string;
  tone: "info" | "success" | "warning" | "danger";
  title: string;
  detail: string;
  metaChips: string[];
}

export interface RunTaskPromptItem {
  kind: "task-prompt";
  id: string;
  sequence: number;
  timestamp: string;
  workerId: string;
  taskId: string;
  executor: string;
  model: string;
  reasoningEffort: string;
  status: "running" | "published" | "completed" | "failed" | "skipped";
}

export interface RunAssistantTurnItem {
  kind: "assistant-turn";
  id: string;
  sequence: number;
  startedAt: string;
  endedAt: string;
  workerId: string;
  taskId: string;
  invocationId: string;
  turnId: string;
  turnNumber: number;
  model: string;
  reasoningEffort: string;
  status: "running" | "completed" | "failed";
  durationMs: number;
  tools: ToolCallEntry[];
  toolSummary: ToolCallSummary[];
  usage: WikiRunLogEvent["usage"];
  cache: WikiRunLogEvent["cache"];
  message: string;
  errorCode: string;
  httpStatus: number;
}

export interface RunTaskResultItem {
  kind: "task-result";
  id: string;
  sequence: number;
  timestamp: string;
  workerId: string;
  taskId: string;
  status: "published" | "completed" | "failed" | "rejected" | "skipped";
  validationStatus: "" | "running" | "passed" | "failed";
  published: boolean;
  durationMs: number;
  usage: WikiRunLogEvent["usage"];
  cache: WikiRunLogEvent["cache"];
  message: string;
  errorCode: string;
}

export interface RunSystemEventItem {
  kind: "system-event";
  id: string;
  sequence: number;
  timestamp: string;
  workerId: string;
  taskId: string;
  eventType: string;
  status: string;
  message: string;
}

export type RunChatItem =
  | RunSystemBannerItem
  | RunTaskPromptItem
  | RunAssistantTurnItem
  | RunTaskResultItem
  | RunSystemEventItem;

export interface BuildRunChatTimelineOptions {
  workerFilter?: string;
  showSystemDetails?: boolean;
}

export interface RunChatTimelineResult {
  items: RunChatItem[];
  workers: RunWorkerSummary[];
  runSummary: RunOverviewBanner;
}

function taskKeyOf(ev: WikiRunLogEvent): string {
  return `${ev.workerId || "_"}::${ev.taskId || "_"}`;
}

function invocationKeyOf(ev: WikiRunLogEvent): string {
  if (ev.invocationId) return `inv:${ev.invocationId}`;
  return `task:${ev.workerId || "_"}::${ev.taskId || "_"}::${ev.sessionId || "_"}`;
}

function parseMs(iso: string): number {
  if (!iso) return Number.NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function pickModel(ev: WikiRunLogEvent): string {
  return ev.observedModel || ev.requestedModel || "";
}

function readMetaNumber(
  meta: Record<string, unknown> | undefined,
  key: string,
): number {
  if (!meta) return 0;
  const val = Number(meta[key]);
  return Number.isFinite(val) ? val : 0;
}

function readMetaString(
  meta: Record<string, unknown> | undefined,
  key: string,
): string {
  if (!meta) return "";
  const val = meta[key];
  return typeof val === "string" ? val : "";
}

function rebuildToolSummary(tools: ToolCallEntry[]): ToolCallSummary[] {
  const counts = new Map<string, ToolCallSummary>();
  for (const t of tools) {
    const name = t.toolName || "agent_tool_call";
    const existing = counts.get(name);
    if (existing) {
      existing.count += 1;
      if (t.status === "failed") existing.failed += 1;
    } else {
      counts.set(name, {
        name,
        count: 1,
        failed: t.status === "failed" ? 1 : 0,
      });
    }
  }
  return Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

function computeRunSummaryAndWorkers(events: WikiRunLogEvent[]): {
  workers: RunWorkerSummary[];
  runSummary: RunOverviewBanner;
} {
  const workerMap = new Map<string, RunWorkerSummary>();
  const latestUsageByInv = new Map<
    string,
    { input: number; cached: number; output: number; cacheMeasured: boolean }
  >();

  const summary: RunOverviewBanner = {
    runId: "",
    operation: "",
    status: "",
    executor: "",
    model: "",
    reasoningEffort: "",
    concurrency: 0,
    planned: 0,
    startedAt: "",
    finishedAt: "",
    durationMs: 0,
    totalInputTokens: 0,
    totalCachedTokens: 0,
    totalOutputTokens: 0,
    cacheHitRate: null,
  };

  for (const ev of events) {
    if (!summary.runId && ev.runId) summary.runId = ev.runId;
    if (!summary.executor && ev.executor) summary.executor = ev.executor;
    const model = pickModel(ev);
    if (model) summary.model = model;
    if (!summary.reasoningEffort && ev.reasoningEffort) {
      summary.reasoningEffort = ev.reasoningEffort;
    }

    if (ev.type === "run.started") {
      summary.startedAt = ev.timestamp;
      summary.status = ev.status || "running";
      summary.operation = readMetaString(ev.meta, "operation") || summary.operation;
      summary.concurrency =
        readMetaNumber(ev.meta, "concurrency") || summary.concurrency;
      summary.planned = readMetaNumber(ev.meta, "planned") || summary.planned;
    } else if (
      ev.type === "run.completed" ||
      ev.type === "run.failed" ||
      ev.type === "run.interrupted"
    ) {
      summary.finishedAt = ev.timestamp;
      summary.status =
        ev.status ||
        (ev.type === "run.completed"
          ? "completed"
          : ev.type === "run.failed"
            ? "failed"
            : "interrupted");
      if (ev.durationMs > 0) summary.durationMs = ev.durationMs;
    }

    if (ev.usage && (ev.usage.inputTokens > 0 || ev.usage.outputTokens > 0)) {
      const cached =
        ev.usage.cacheReadTokens > 0
          ? ev.usage.cacheReadTokens
          : ev.usage.cachedInputTokens;
      const cacheMeasured =
        ev.cache?.telemetry === "measured" ||
        ev.cache?.hitRate !== null ||
        cached > 0;
      latestUsageByInv.set(invocationKeyOf(ev), {
        input: ev.usage.inputTokens,
        cached,
        output: ev.usage.outputTokens,
        cacheMeasured: Boolean(cacheMeasured),
      });
    }

    if (ev.workerId) {
      let w = workerMap.get(ev.workerId);
      if (!w) {
        w = {
          workerId: ev.workerId,
          currentTaskId: "",
          status: "running",
          eventCount: 0,
          turnCount: 0,
          toolCount: 0,
        };
        workerMap.set(ev.workerId, w);
      }
      w.eventCount += 1;
      if (ev.taskId) {
        w.currentTaskId = ev.taskId;
      }
      if (ev.type === "worker.idle") {
        w.status = "idle";
        if (!ev.taskId) w.currentTaskId = "";
      } else if (ev.type === "worker.stopped") {
        w.status = "stopped";
      } else if (
        ev.type === "task.started" ||
        ev.type === "agent.turn.started" ||
        ev.type === "tool.started" ||
        ev.type === "tool.completed"
      ) {
        w.status = "running";
      }
      if (ev.type === "agent.turn.started") w.turnCount += 1;
      if (ev.type === "tool.completed" || ev.type === "tool.failed") {
        w.toolCount += 1;
      }
    }
  }

  let measuredInput = 0;
  let measuredCached = 0;
  for (const snap of latestUsageByInv.values()) {
    summary.totalInputTokens += snap.input;
    summary.totalCachedTokens += snap.cached;
    summary.totalOutputTokens += snap.output;
    if (snap.cacheMeasured && snap.input > 0) {
      measuredInput += snap.input;
      measuredCached += snap.cached;
    }
  }
  if (measuredInput > 0) {
    summary.cacheHitRate = (measuredCached / measuredInput) * 100;
  }

  if (summary.durationMs <= 0 && summary.startedAt && summary.finishedAt) {
    const startMs = parseMs(summary.startedAt);
    const endMs = parseMs(summary.finishedAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      summary.durationMs = Math.round(endMs - startMs);
    }
  }

  const workers = Array.from(workerMap.values()).sort((a, b) =>
    a.workerId.localeCompare(b.workerId, undefined, { numeric: true }),
  );
  return { workers, runSummary: summary };
}

function isRunLevelBanner(type: string): boolean {
  return (
    type === "run.started" ||
    type === "run.completed" ||
    type === "run.failed" ||
    type === "run.interrupted" ||
    type === "log.gap" ||
    type === "log.truncated" ||
    type === "budget.exhausted" ||
    type === "context.compacted" ||
    type === "context.epoch_reset"
  );
}

function isNoisyLifecycleEvent(type: string): boolean {
  return (
    type === "worker.started" ||
    type === "worker.idle" ||
    type === "worker.stopped" ||
    type === "task.queued" ||
    type === "session.started" ||
    type === "session.reused" ||
    type === "session.completed" ||
    type === "agent.invocation.started" ||
    type === "budget.updated"
  );
}

export function buildRunChatTimeline(
  events: WikiRunLogEvent[],
  options: BuildRunChatTimelineOptions = {},
): RunChatTimelineResult {
  const workerFilter = (options.workerFilter ?? "").trim().toUpperCase();
  const showSystemDetails = Boolean(options.showSystemDetails);

  const { workers, runSummary } = computeRunSummaryAndWorkers(events);

  const filtered = workerFilter
    ? events.filter(
        (ev) => !ev.workerId || ev.workerId.toUpperCase() === workerFilter,
      )
    : events;

  const items: RunChatItem[] = [];
  const turnCounterByTask = new Map<string, number>();
  const activeTurnByKey = new Map<string, RunAssistantTurnItem>();
  const lastTurnByKey = new Map<string, RunAssistantTurnItem>();
  const activePromptByKey = new Map<string, RunTaskPromptItem>();
  const activeResultByKey = new Map<string, RunTaskResultItem>();

  const nextTurnNumber = (key: string): number => {
    const next = (turnCounterByTask.get(key) ?? 0) + 1;
    turnCounterByTask.set(key, next);
    return next;
  };

  const ensureOpenTurn = (ev: WikiRunLogEvent): RunAssistantTurnItem => {
    const key = taskKeyOf(ev);
    const open = activeTurnByKey.get(key);
    if (open) return open;

    const turn: RunAssistantTurnItem = {
      kind: "assistant-turn",
      id: `turn-${ev.sequence}`,
      sequence: ev.sequence,
      startedAt: ev.timestamp,
      endedAt: "",
      workerId: ev.workerId,
      taskId: ev.taskId,
      invocationId: ev.invocationId,
      turnId: ev.turnId,
      turnNumber: nextTurnNumber(key),
      model: pickModel(ev),
      reasoningEffort: ev.reasoningEffort,
      status: "running",
      durationMs: 0,
      tools: [],
      toolSummary: [],
      usage: null,
      cache: null,
      message: "",
      errorCode: "",
      httpStatus: 0,
    };
    items.push(turn);
    activeTurnByKey.set(key, turn);
    return turn;
  };

  const ensureTaskResult = (ev: WikiRunLogEvent): RunTaskResultItem => {
    const key = taskKeyOf(ev);
    const existing = activeResultByKey.get(key);
    if (existing) return existing;

    const card: RunTaskResultItem = {
      kind: "task-result",
      id: `result-${ev.sequence}`,
      sequence: ev.sequence,
      timestamp: ev.timestamp,
      workerId: ev.workerId,
      taskId: ev.taskId,
      status: "completed",
      validationStatus: "",
      published: false,
      durationMs: 0,
      usage: null,
      cache: null,
      message: "",
      errorCode: "",
    };
    items.push(card);
    activeResultByKey.set(key, card);
    return card;
  };

  const closeTurn = (
    turn: RunAssistantTurnItem,
    key: string,
    ev: WikiRunLogEvent,
    status: "completed" | "failed",
  ) => {
    turn.status = status;
    turn.endedAt = ev.timestamp;
    if (ev.durationMs > 0) {
      turn.durationMs = ev.durationMs;
    } else if (turn.startedAt && turn.endedAt) {
      const startMs = parseMs(turn.startedAt);
      const endMs = parseMs(turn.endedAt);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        turn.durationMs = Math.round(endMs - startMs);
      }
    }
    const model = pickModel(ev);
    if (model) turn.model = model;
    if (ev.reasoningEffort) turn.reasoningEffort = ev.reasoningEffort;
    if (ev.message) turn.message = ev.message;
    if (ev.errorCode) turn.errorCode = ev.errorCode;
    if (ev.httpStatus > 0) turn.httpStatus = ev.httpStatus;
    if (ev.usage) turn.usage = ev.usage;
    if (ev.cache) turn.cache = ev.cache;
    activeTurnByKey.delete(key);
    lastTurnByKey.set(key, turn);
  };

  for (const ev of filtered) {
    const key = taskKeyOf(ev);

    if (isRunLevelBanner(ev.type)) {
      let tone: RunSystemBannerItem["tone"] = "info";
      let title = ev.type;
      const metaChips: string[] = [];

      if (ev.type === "run.started") {
        tone = "info";
        const op = readMetaString(ev.meta, "operation");
        title = op ? `run.started:${op}` : "run.started";
        const planned = readMetaNumber(ev.meta, "planned");
        const conc = readMetaNumber(ev.meta, "concurrency");
        const model = pickModel(ev);
        if (model) metaChips.push(model);
        if (ev.reasoningEffort) metaChips.push(ev.reasoningEffort);
        if (planned > 0) metaChips.push(`planned:${planned}`);
        if (conc > 0) metaChips.push(`concurrency:${conc}`);
      } else if (ev.type === "run.completed") {
        tone = "success";
        title = "run.completed";
      } else if (ev.type === "run.failed") {
        tone = "danger";
        title = "run.failed";
      } else if (ev.type === "run.interrupted") {
        tone = "warning";
        title = "run.interrupted";
      } else if (
        ev.type === "log.gap" ||
        ev.type === "log.truncated" ||
        ev.type === "budget.exhausted"
      ) {
        tone = "warning";
      } else if (
        ev.type === "context.compacted" ||
        ev.type === "context.epoch_reset"
      ) {
        tone = "info";
      }

      if (ev.durationMs > 0) metaChips.push(`dur:${ev.durationMs}`);
      if (ev.errorCode) metaChips.push(ev.errorCode);

      items.push({
        kind: "system-banner",
        id: `banner-${ev.sequence}`,
        sequence: ev.sequence,
        timestamp: ev.timestamp,
        eventType: ev.type,
        tone,
        title,
        detail: ev.message,
        metaChips,
      });
      continue;
    }

    if (ev.type === "task.started") {
      // Starting a new task resets prior turn/result grouping for this (worker, task) slot.
      activeTurnByKey.delete(key);
      lastTurnByKey.delete(key);
      activeResultByKey.delete(key);

      const prompt: RunTaskPromptItem = {
        kind: "task-prompt",
        id: `task-${ev.sequence}`,
        sequence: ev.sequence,
        timestamp: ev.timestamp,
        workerId: ev.workerId,
        taskId: ev.taskId,
        executor: ev.executor,
        model: pickModel(ev),
        reasoningEffort: ev.reasoningEffort,
        status: "running",
      };
      items.push(prompt);
      activePromptByKey.set(key, prompt);
      continue;
    }

    if (ev.type === "agent.invocation.started") {
      const prompt = activePromptByKey.get(key);
      if (prompt) {
        const model = pickModel(ev);
        if (model) prompt.model = model;
        if (ev.reasoningEffort) prompt.reasoningEffort = ev.reasoningEffort;
      }
      if (showSystemDetails) {
        items.push({
          kind: "system-event",
          id: `sys-${ev.sequence}`,
          sequence: ev.sequence,
          timestamp: ev.timestamp,
          workerId: ev.workerId,
          taskId: ev.taskId,
          eventType: ev.type,
          status: ev.status,
          message: ev.message,
        });
      }
      continue;
    }

    if (ev.type === "agent.turn.started" || ev.type === "request.started") {
      const existing = activeTurnByKey.get(key);
      // If a new turnId explicitly starts while a stale open turn had a different turnId, open a fresh turn.
      if (
        existing &&
        (!ev.turnId || !existing.turnId || ev.turnId === existing.turnId) &&
        (!ev.requestId || !existing.turnId)
      ) {
        if (ev.turnId) existing.turnId = ev.turnId;
        const model = pickModel(ev);
        if (model) existing.model = model;
        if (ev.reasoningEffort) existing.reasoningEffort = ev.reasoningEffort;
      } else {
        const turn: RunAssistantTurnItem = {
          kind: "assistant-turn",
          id: `turn-${ev.sequence}`,
          sequence: ev.sequence,
          startedAt: ev.timestamp,
          endedAt: "",
          workerId: ev.workerId,
          taskId: ev.taskId,
          invocationId: ev.invocationId,
          turnId: ev.turnId || ev.requestId,
          turnNumber: nextTurnNumber(key),
          model: pickModel(ev),
          reasoningEffort: ev.reasoningEffort,
          status: "running",
          durationMs: 0,
          tools: [],
          toolSummary: [],
          usage: null,
          cache: null,
          message: "",
          errorCode: "",
          httpStatus: 0,
        };
        items.push(turn);
        activeTurnByKey.set(key, turn);
      }
      continue;
    }

    if (
      ev.type === "tool.started" ||
      ev.type === "tool.completed" ||
      ev.type === "tool.failed"
    ) {
      const turn = ensureOpenTurn(ev);
      const model = pickModel(ev);
      if (model && !turn.model) turn.model = model;
      if (ev.reasoningEffort && !turn.reasoningEffort) {
        turn.reasoningEffort = ev.reasoningEffort;
      }
      turn.tools.push({
        sequence: ev.sequence,
        timestamp: ev.timestamp,
        toolName: ev.toolName || "agent_tool_call",
        status:
          ev.type === "tool.failed"
            ? "failed"
            : ev.type === "tool.started"
              ? "started"
              : "completed",
        durationMs: ev.durationMs,
        message: ev.message,
      });
      turn.toolSummary = rebuildToolSummary(turn.tools);
      continue;
    }

    if (
      ev.type === "agent.turn.completed" ||
      ev.type === "request.completed"
    ) {
      const turn = ensureOpenTurn(ev);
      closeTurn(turn, key, ev, "completed");
      continue;
    }

    if (
      ev.type === "agent.turn.failed" ||
      ev.type === "request.failed"
    ) {
      const turn = ensureOpenTurn(ev);
      closeTurn(turn, key, ev, "failed");
      continue;
    }

    if (ev.type === "agent.usage.observed" || ev.type === "cache.observed") {
      const target = activeTurnByKey.get(key) ?? lastTurnByKey.get(key);
      if (target) {
        if (ev.usage) target.usage = ev.usage;
        if (ev.cache) target.cache = ev.cache;
        const model = pickModel(ev);
        if (model) target.model = model;
      } else {
        // Window started mid-invocation with an orphaned usage observation.
        const turn = ensureOpenTurn(ev);
        closeTurn(turn, key, ev, "completed");
      }
      continue;
    }

    if (ev.type === "agent.invocation.completed") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      if (ev.durationMs > 0) card.durationMs = Math.max(card.durationMs, ev.durationMs);
      if (ev.usage) card.usage = ev.usage;
      if (ev.cache) card.cache = ev.cache;
      if (ev.message && !card.message) card.message = ev.message;
      continue;
    }

    if (ev.type === "agent.invocation.failed") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.status = "failed";
      if (ev.durationMs > 0) card.durationMs = Math.max(card.durationMs, ev.durationMs);
      if (ev.usage) card.usage = ev.usage;
      if (ev.cache) card.cache = ev.cache;
      if (ev.message) card.message = ev.message;
      if (ev.errorCode) card.errorCode = ev.errorCode;
      const prompt = activePromptByKey.get(key);
      if (prompt) prompt.status = "failed";
      continue;
    }

    if (ev.type === "validation.started") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.validationStatus = "running";
      continue;
    }

    if (ev.type === "validation.completed") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.validationStatus =
        ev.status === "failed" || ev.status === "error" ? "failed" : "passed";
      if (ev.message && !card.message) card.message = ev.message;
      continue;
    }

    if (ev.type === "publication.completed") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.published = true;
      card.status = "published";
      const prompt = activePromptByKey.get(key);
      if (prompt) prompt.status = "published";
      continue;
    }

    if (ev.type === "task.completed") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      if (ev.durationMs > 0) card.durationMs = Math.max(card.durationMs, ev.durationMs);
      if (ev.status === "published" || card.published) {
        card.published = true;
        card.status = "published";
      } else {
        card.status = "completed";
      }
      if (ev.message && !card.message) card.message = ev.message;
      const prompt = activePromptByKey.get(key);
      if (prompt) prompt.status = card.status;
      activeResultByKey.delete(key);
      continue;
    }

    if (ev.type === "task.failed" || ev.type === "task.rejected") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.status = ev.type === "task.rejected" ? "rejected" : "failed";
      if (ev.durationMs > 0) card.durationMs = Math.max(card.durationMs, ev.durationMs);
      if (ev.message) card.message = ev.message;
      if (ev.errorCode) card.errorCode = ev.errorCode;
      const prompt = activePromptByKey.get(key);
      if (prompt) prompt.status = "failed";
      activeResultByKey.delete(key);
      continue;
    }

    if (ev.type === "task.skipped") {
      const card = ensureTaskResult(ev);
      card.timestamp = ev.timestamp;
      card.status = "skipped";
      if (ev.message) card.message = ev.message;
      const prompt = activePromptByKey.get(key);
      if (prompt) prompt.status = "skipped";
      activeResultByKey.delete(key);
      continue;
    }

    if (showSystemDetails || !isNoisyLifecycleEvent(ev.type)) {
      items.push({
        kind: "system-event",
        id: `sys-${ev.sequence}`,
        sequence: ev.sequence,
        timestamp: ev.timestamp,
        workerId: ev.workerId,
        taskId: ev.taskId,
        eventType: ev.type,
        status: ev.status,
        message: ev.message,
      });
    }
  }

  return { items, workers, runSummary };
}

function padRight(value: string, width: number): string {
  if (value.length >= width) return value.slice(0, width - 1) + "…";
  return value + " ".repeat(width - value.length);
}

export function formatRunLogEventRawLine(
  ev: WikiRunLogEvent,
  utcOffsetMinutes?: number,
): string {
  const ts = formatTimeWithSeconds(ev.timestamp, utcOffsetMinutes) || "--:--:--";
  const seq = `#${String(ev.sequence).padEnd(4)}`;
  const type = padRight(ev.type, 24);
  const worker = (ev.workerId || "-").padEnd(4);
  const task = padRight(ev.taskId || "-", 26);

  const detail: string[] = [];
  if (ev.status) detail.push(`status=${ev.status}`);
  if (ev.toolName) detail.push(`tool=${ev.toolName}`);
  if (ev.durationMs > 0) detail.push(`dur=${ev.durationMs}ms`);
  if (ev.usage && (ev.usage.inputTokens > 0 || ev.usage.outputTokens > 0)) {
    const cached =
      ev.usage.cacheReadTokens > 0
        ? ev.usage.cacheReadTokens
        : ev.usage.cachedInputTokens;
    detail.push(
      `in=${ev.usage.inputTokens} cached=${cached} out=${ev.usage.outputTokens}`,
    );
  }
  if (ev.cache && typeof ev.cache.hitRate === "number") {
    detail.push(`hit=${ev.cache.hitRate.toFixed(1)}%`);
  }
  if (ev.errorCode) detail.push(`err=${ev.errorCode}`);
  if (ev.message) detail.push(ev.message);

  return `${ts} ${seq} ${type} ${worker} ${task} ${detail.join(" ")}`.trimEnd();
}
