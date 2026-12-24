import test from "node:test";
import assert from "node:assert/strict";
import type { WikiRunLogEvent } from "../shared/rpc";
import {
  formatDateTimeWithSeconds,
  formatDurationMs,
  formatTimeWithSeconds,
  getLocalTimezoneLabel,
} from "./format";
import {
  buildRunChatTimeline,
  formatRunLogEventRawLine,
} from "./runLogTimeline";

function ev(
  partial: Partial<WikiRunLogEvent> & Pick<WikiRunLogEvent, "sequence" | "type">,
): WikiRunLogEvent {
  return {
    sequence: partial.sequence,
    timestamp: partial.timestamp ?? "2026-12-23T12:03:34.000Z",
    type: partial.type,
    runId: partial.runId ?? "run-1",
    taskId: partial.taskId ?? "",
    workerId: partial.workerId ?? "",
    sessionId: partial.sessionId ?? "",
    requestId: partial.requestId ?? "",
    invocationId: partial.invocationId ?? "",
    turnId: partial.turnId ?? "",
    executor: partial.executor ?? "agent:paseo-default",
    requestedModel: partial.requestedModel ?? "local/combo/deepseek-v4.1-flash",
    observedModel: partial.observedModel ?? "combo/deepseek-v4.1-flash",
    reasoningEffort: partial.reasoningEffort ?? "max",
    status: partial.status ?? "",
    durationMs: partial.durationMs ?? 0,
    errorCode: partial.errorCode ?? "",
    httpStatus: partial.httpStatus ?? 0,
    message: partial.message ?? "",
    toolName: partial.toolName ?? "",
    usage: partial.usage ?? null,
    cache: partial.cache ?? null,
    meta: partial.meta,
  };
}

function makeUsage(input: number, cached: number, output: number) {
  return {
    inputTokens: input,
    cachedInputTokens: cached,
    uncachedInputTokens: Math.max(0, input - cached),
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
    outputTokens: output,
    reasoningTokens: 0,
    totalTokens: input + output,
    tokenMetering: "observed",
    estimated: false,
  };
}

function makeCache(hitRate: number, cacheRead: number, uncached: number) {
  return {
    telemetry: "measured",
    coldStart: false,
    hitRate,
    cacheRead,
    cacheWrite: 0,
    uncached,
    anomaly: false,
  };
}

test("groups 11 tool.completed events + turn boundaries + usage into one assistant-turn card", () => {
  const events: WikiRunLogEvent[] = [
    ev({
      sequence: 204,
      timestamp: "2026-12-23T12:03:34Z",
      type: "task.started",
      workerId: "W4",
      taskId: "overview",
      status: "running",
    }),
    ev({
      sequence: 205,
      timestamp: "2026-12-23T12:03:34Z",
      type: "session.started",
      workerId: "W4",
      taskId: "overview",
      status: "started",
    }),
    ev({
      sequence: 208,
      timestamp: "2026-12-23T12:03:53Z",
      type: "agent.turn.started",
      workerId: "W4",
      taskId: "overview",
      invocationId: "inv-1",
      turnId: "turn-1",
      status: "started",
    }),
    ...Array.from({ length: 11 }, (_, idx) =>
      ev({
        sequence: 209 + idx,
        timestamp: "2026-12-23T12:04:20Z",
        type: "tool.completed",
        workerId: "W4",
        taskId: "overview",
        invocationId: "inv-1",
        toolName: "agent_tool_call",
        status: "completed",
      }),
    ),
    ev({
      sequence: 220,
      timestamp: "2026-12-23T12:04:20Z",
      type: "agent.turn.completed",
      workerId: "W4",
      taskId: "overview",
      invocationId: "inv-1",
      turnId: "turn-1",
      status: "completed",
    }),
    ev({
      sequence: 221,
      timestamp: "2026-12-23T12:04:20Z",
      type: "agent.usage.observed",
      workerId: "W4",
      taskId: "overview",
      invocationId: "inv-1",
      status: "observed",
      usage: makeUsage(12254, 6144, 1600),
      cache: makeCache(50.1, 6144, 6110),
    }),
  ];

  const timeline = buildRunChatTimeline(events, {
    workerFilter: "",
    showSystemDetails: false,
  });

  assert.equal(timeline.items.length, 2);
  assert.equal(timeline.items[0].kind, "task-prompt");
  assert.equal(timeline.items[1].kind, "assistant-turn");
  const turn = timeline.items[1];
  assert.equal(turn.kind, "assistant-turn");
  if (turn.kind === "assistant-turn") {
    assert.equal(turn.turnNumber, 1);
    assert.equal(turn.status, "completed");
    assert.equal(turn.tools.length, 11);
    assert.deepEqual(turn.toolSummary, [
      { name: "agent_tool_call", count: 11, failed: 0 },
    ]);
    assert.equal(turn.usage?.inputTokens, 12254);
    assert.equal(turn.usage?.cachedInputTokens, 6144);
    assert.equal(turn.usage?.outputTokens, 1600);
    assert.equal(turn.cache?.hitRate, 50.1);
    assert.equal(turn.durationMs, 27000);
  }
  assert.equal(timeline.workers.length, 1);
  assert.equal(timeline.workers[0].toolCount, 11);
  assert.equal(timeline.workers[0].turnCount, 1);
});

test("keeps interleaved W3 and W4 turns separated and filterable by workerFilter", () => {
  const events: WikiRunLogEvent[] = [
    ev({
      sequence: 1,
      type: "run.started",
      status: "running",
      meta: { operation: "update", concurrency: 4, planned: 11 },
    }),
    ev({ sequence: 2, type: "agent.turn.started", workerId: "W3", taskId: "task-a", turnId: "t-a1" }),
    ev({ sequence: 3, type: "agent.turn.started", workerId: "W4", taskId: "task-b", turnId: "t-b1" }),
    ev({ sequence: 4, type: "tool.completed", workerId: "W3", taskId: "task-a", toolName: "read" }),
    ev({ sequence: 5, type: "tool.completed", workerId: "W4", taskId: "task-b", toolName: "grep" }),
    ev({ sequence: 6, type: "agent.turn.completed", workerId: "W3", taskId: "task-a", turnId: "t-a1", status: "completed" }),
    ev({
      sequence: 7,
      type: "agent.usage.observed",
      workerId: "W3",
      taskId: "task-a",
      usage: makeUsage(2000, 1000, 200),
      cache: makeCache(50, 1000, 1000),
    }),
    ev({ sequence: 8, type: "agent.turn.completed", workerId: "W4", taskId: "task-b", turnId: "t-b1", status: "completed" }),
    ev({
      sequence: 9,
      type: "agent.usage.observed",
      workerId: "W4",
      taskId: "task-b",
      usage: makeUsage(5000, 4000, 500),
      cache: makeCache(80, 4000, 1000),
    }),
  ];

  const all = buildRunChatTimeline(events, { workerFilter: "", showSystemDetails: false });
  assert.equal(all.workers.length, 2);
  const turns = all.items.filter((i) => i.kind === "assistant-turn");
  assert.equal(turns.length, 2);
  assert.equal(turns[0].kind === "assistant-turn" ? turns[0].usage?.inputTokens : 0, 2000);
  assert.equal(turns[1].kind === "assistant-turn" ? turns[1].usage?.inputTokens : 0, 5000);

  const onlyW4 = buildRunChatTimeline(events, { workerFilter: "W4", showSystemDetails: false });
  assert.equal(onlyW4.workers.length, 2); // stable worker list across all events
  assert.equal(onlyW4.items[0].kind, "system-banner");
  const w4Turns = onlyW4.items.filter((i) => i.kind === "assistant-turn");
  assert.equal(w4Turns.length, 1);
  assert.equal(w4Turns[0].kind === "assistant-turn" ? w4Turns[0].workerId : "", "W4");
  assert.equal(onlyW4.runSummary.totalInputTokens, 7000);
  assert.equal(onlyW4.runSummary.totalCachedTokens, 5000);
});

test("combines validation, publication, invocation completion, and task completion into one task-result card", () => {
  const events: WikiRunLogEvent[] = [
    ev({ sequence: 200, type: "task.started", workerId: "W3", taskId: "generation-and-runtime", status: "running" }),
    ev({
      sequence: 225,
      type: "agent.invocation.completed",
      workerId: "W3",
      taskId: "generation-and-runtime",
      durationMs: 189461,
      status: "completed",
      usage: makeUsage(228939, 194560, 33400),
      cache: makeCache(85, 194560, 34379),
    }),
    ev({ sequence: 226, type: "validation.started", workerId: "W3", taskId: "generation-and-runtime", status: "validating" }),
    ev({ sequence: 227, type: "validation.completed", workerId: "W3", taskId: "generation-and-runtime", status: "passed" }),
    ev({ sequence: 228, type: "publication.completed", workerId: "W3", taskId: "generation-and-runtime", status: "published" }),
    ev({ sequence: 229, type: "session.completed", workerId: "W3", taskId: "generation-and-runtime", durationMs: 189788, status: "published" }),
    ev({ sequence: 230, type: "task.completed", workerId: "W3", taskId: "generation-and-runtime", durationMs: 189788, status: "published" }),
  ];

  const timeline = buildRunChatTimeline(events, { workerFilter: "", showSystemDetails: false });
  assert.equal(timeline.items.length, 2);
  assert.equal(timeline.items[0].kind, "task-prompt");
  assert.equal(timeline.items[0].kind === "task-prompt" ? timeline.items[0].status : "", "published");

  const result = timeline.items[1];
  assert.equal(result.kind, "task-result");
  if (result.kind === "task-result") {
    assert.equal(result.status, "published");
    assert.equal(result.validationStatus, "passed");
    assert.equal(result.published, true);
    assert.equal(result.durationMs, 189788);
    assert.equal(result.usage?.inputTokens, 228939);
    assert.equal(result.cache?.hitRate, 85);
  }
});

test("creates a synthetic assistant-turn when window starts mid-turn without turn.started", () => {
  const events: WikiRunLogEvent[] = [
    ev({ sequence: 50, type: "tool.completed", workerId: "W2", taskId: "cli/help", toolName: "read", status: "completed" }),
    ev({ sequence: 51, type: "tool.completed", workerId: "W2", taskId: "cli/help", toolName: "grep", status: "completed" }),
    ev({ sequence: 52, type: "agent.turn.completed", workerId: "W2", taskId: "cli/help", status: "completed" }),
  ];

  const timeline = buildRunChatTimeline(events, { workerFilter: "", showSystemDetails: false });
  assert.equal(timeline.items.length, 1);
  assert.equal(timeline.items[0].kind, "assistant-turn");
  if (timeline.items[0].kind === "assistant-turn") {
    assert.equal(timeline.items[0].tools.length, 2);
    assert.equal(timeline.items[0].status, "completed");
    assert.equal(timeline.items[0].turnNumber, 1);
  }
});

test("formats raw log lines and helper times using explicit server UTC offset or local Date time", () => {
  const iso = "2026-12-23T12:03:34.123Z";
  assert.equal(formatTimeWithSeconds(iso, 0), "12:03:34");
  assert.equal(formatTimeWithSeconds(iso, 480), "20:03:34");
  assert.equal(
    formatDateTimeWithSeconds(iso, "zh-CN", 0),
    "2026年12月23日 12:03:34",
  );
  const expected = formatTimeWithSeconds(iso);
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  assert.equal(
    expected,
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
  );
  assert.equal(formatDurationMs(189788), "3m 09s");
  assert.match(getLocalTimezoneLabel(), /^UTC([+-]\d+(:\d{2})?)?$/);

  const line = formatRunLogEventRawLine(
    ev({
      sequence: 221,
      timestamp: iso,
      type: "agent.usage.observed",
      workerId: "W4",
      taskId: "overview",
      status: "observed",
      usage: makeUsage(12254, 6144, 1600),
      cache: makeCache(50.1, 6144, 6110),
    }),
    0,
  );
  assert.ok(line.startsWith("12:03:34 #221"));
  assert.ok(line.includes("hit=50.1%"));
  assert.ok(line.includes("in=12254 cached=6144 out=1600"));
});
