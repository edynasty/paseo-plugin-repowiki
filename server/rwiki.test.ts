import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildRwikiConfigYaml,
  compareRwikiSemver,
  decideSingleEntryPlanStrategy,
  getDefaultSettings,
  isPaseoManagedRwikiConfig,
  isRwikiNoopOutput,
  isRwikiUpdateAvailable,
  parseEntryFrontmatterMeta,
  parseRwikiSemver,
  resolveEffectiveLastAutoOk,
  resolveRelatedEntries,
  resolveReleaseInstallTarget,
  WikiJobManager,
} from "./rwiki";

test("buildRwikiConfigYaml writes max_tokens: -1 for paseo/agent mode when maxTokens is 0", () => {
  const paseoSettings = {
    ...getDefaultSettings(),
    executorMode: "paseo" as const,
    paseoProvider: "antigravity" as const,
    maxTokens: 0,
    maxRequests: 0,
  };
  const paseoYaml = buildRwikiConfigYaml(paseoSettings);
  assert.match(paseoYaml, /^budget:\n  max_tokens: -1$/m);

  const agentSettings = {
    ...getDefaultSettings(),
    executorMode: "agent" as const,
    agentPreset: "agy" as const,
    maxTokens: 0,
    maxRequests: 0,
  };
  const agentYaml = buildRwikiConfigYaml(agentSettings);
  assert.match(agentYaml, /^budget:\n  max_tokens: -1$/m);
});

test("buildRwikiConfigYaml preserves explicit maxTokens and leaves Direct API default untouched", () => {
  const explicitAgent = {
    ...getDefaultSettings(),
    executorMode: "agent" as const,
    agentPreset: "agy" as const,
    maxTokens: 5_000_000,
    maxRequests: 100,
  };
  const explicitYaml = buildRwikiConfigYaml(explicitAgent);
  assert.match(explicitYaml, /max_requests: 100/);
  assert.match(explicitYaml, /max_tokens: 5000000/);

  const apiDefault = {
    ...getDefaultSettings(),
    executorMode: "api" as const,
    baseUrl: "https://api.example.com/v1",
    model: "test-model",
    maxTokens: 0,
    maxRequests: 0,
  };
  const apiYaml = buildRwikiConfigYaml(apiDefault);
  assert.doesNotMatch(apiYaml, /^budget:/m);
  assert.doesNotMatch(apiYaml, /max_tokens:/);
});

test("isPaseoManagedRwikiConfig distinguishes missing/Paseo-managed configs from hand-authored files", () => {
  assert.equal(isPaseoManagedRwikiConfig(null), true);
  assert.equal(
    isPaseoManagedRwikiConfig(
      "# Managed by Paseo RepoWiki plugin (API keys are never written to this file).\nversion: 1\n",
    ),
    true,
  );
  assert.equal(
    isPaseoManagedRwikiConfig("version: 1\ndefault_executor: custom\n"),
    false,
  );
});

test("decideSingleEntryPlanStrategy uses progressive mode when onlyId is in catalog_order", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "daemon-mcp-core/daemon-cli",
    action: "generate",
    catalogOrder: { overview: 1, "daemon-mcp-core/daemon-cli": 2 },
    planTasks: [],
    planModules: [],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "progressive");
});

test("decideSingleEntryPlanStrategy keeps progressive mode for uncovered baseline module when progressive catalog exists", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/windows",
    action: "generate",
    catalogOrder: { overview: 1, architecture: 2, "daemon-mcp-core": 3 },
    planTasks: [{ id: "modules/windows", action: "create" }],
    planModules: [{ id: "modules/windows", dir: "desktop/windows" }],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "progressive");
});

test("decideSingleEntryPlanStrategy uses baseline mode only when no progressive catalog exists", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/daemon",
    action: "generate",
    catalogOrder: null,
    planTasks: [{ id: "modules/daemon", action: "create" }],
    planModules: [{ id: "modules/daemon", dir: "daemon" }],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "baseline");
});

test("decideSingleEntryPlanStrategy blocks covered module even if planTasks still lists it in a progressive catalog", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/cmd",
    action: "generate",
    catalogOrder: { overview: 1, "daemon-mcp-core/daemon-cli": 2 },
    planTasks: [{ id: "modules/cmd", action: "create" }],
    planModules: [{ id: "modules/cmd", dir: "cmd" }],
    existingEntries: [
      {
        id: "daemon-mcp-core/daemon-cli",
        kind: "workflow",
        title: "守护进程装配与 CLI",
        scope: ["/cmd/codebridged/"],
      },
    ],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "unplanned");
  if (res.mode === "unplanned") {
    assert.equal(res.reason, "already_covered");
    assert.match(res.message, /守护进程装配与 CLI/);
  }
});

test("decideSingleEntryPlanStrategy reports unplanned when modules/daemon is already covered and absent from catalog and plan", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/daemon",
    action: "generate",
    catalogOrder: { overview: 1, architecture: 2, "daemon-mcp-core": 3 },
    planTasks: [],
    planModules: [{ id: "modules/daemon", dir: "daemon" }],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "unplanned");
  if (res.mode === "unplanned") {
    assert.equal(res.reason, "already_covered");
    assert.match(res.message, /modules\/daemon/);
  }
});

test("decideSingleEntryPlanStrategy reports already_fresh when existing non-catalog entry has no pending plan task", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/daemon",
    action: "generate",
    catalogOrder: { overview: 1 },
    planTasks: [],
    planModules: [{ id: "modules/daemon", dir: "daemon" }],
    existsOnDisk: true,
  });
  assert.equal(res.mode, "unplanned");
  if (res.mode === "unplanned") {
    assert.equal(res.reason, "already_fresh");
  }
});

test("isRwikiNoopOutput detects rwiki nothing-to-do stdout", () => {
  assert.equal(
    isRwikiNoopOutput("Nothing to do: knowledge is up to date with the plan.\n"),
    true,
  );
  assert.equal(
    isRwikiNoopOutput("run 20261221: planned 1 | 1 published, 0 unchanged\n"),
    false,
  );
});

test("parseEntryFrontmatterMeta extracts id, kind, title, and block/inline scope", () => {
  const blockMd = [
    "---",
    "schema: 1",
    "id: daemon-mcp-core",
    "kind: module",
    "title: '守护进程与 MCP 核心引擎'",
    "scope:",
    "  - /daemon/",
    "  - /cmd/",
    "---",
    "# Heading",
  ].join("\n");
  assert.deepEqual(parseEntryFrontmatterMeta(blockMd), {
    id: "daemon-mcp-core",
    kind: "module",
    title: "守护进程与 MCP 核心引擎",
    scope: ["/daemon/", "/cmd/"],
  });

  const inlineMd = [
    "---",
    'id: "host-ipc"',
    "kind: interface",
    'title: "Host IPC 协议与跨进程契约"',
    'scope: ["/hostipc/", "/codebridgeipc/"]',
    "---",
  ].join("\n");
  assert.deepEqual(parseEntryFrontmatterMeta(inlineMd), {
    id: "host-ipc",
    kind: "interface",
    title: "Host IPC 协议与跨进程契约",
    scope: ["/hostipc/", "/codebridgeipc/"],
  });

  // Frontmatter longer than the read buffer (truncated inside sources: before closing ---)
  const truncatedLongFm = [
    "---",
    "schema: 1",
    "id: daemon-mcp-core/daemon-lifecycle-and-tunnel",
    "kind: architecture",
    "title: '守护进程装配、CLI 与隧道托管'",
    "scope:",
    "  - /cmd/codebridged/",
    "  - /internal/daemon/",
    "sources:",
    "  - path: cmd/codebridged/main.go",
    "    lines: 1-300",
    "    hash: deadbeef",
    "    anchor: 123456",
    "  - path: internal/daemon/daem", // truncated mid-line, no closing ---
  ].join("\n");
  assert.deepEqual(parseEntryFrontmatterMeta(truncatedLongFm), {
    id: "daemon-mcp-core/daemon-lifecycle-and-tunnel",
    kind: "architecture",
    title: "守护进程装配、CLI 与隧道托管",
    scope: ["/cmd/codebridged/", "/internal/daemon/"],
  });
});

test("resolveRelatedEntries matches nested kind:architecture chapters, prefers module over unrelated cmd sub-scope, and supports self-cover fallback", () => {
  const existingEntries = [
    {
      id: "overview",
      kind: "overview",
      title: "项目总览",
      scope: ["/cmd/", "/internal/"],
    },
    {
      id: "architecture",
      kind: "architecture",
      title: "系统架构",
      scope: ["/cmd/", "/internal/"],
    },
    {
      id: "daemon-mcp-core",
      kind: "module",
      title: "守护进程与 MCP 核心引擎",
      scope: ["/cmd/codebridged/", "/internal/daemon/"],
    },
    {
      id: "daemon-mcp-core/daemon-lifecycle-and-tunnel",
      kind: "architecture",
      title: "守护进程装配、CLI 与隧道托管",
      scope: ["/cmd/codebridged/", "/internal/daemon/"],
    },
    {
      id: "legacy-v1-stack/doctor-diagnostics",
      kind: "troubleshooting",
      title: "端到端连通性与配置诊断",
      scope: ["/cmd/doctor/", "/internal/doctor/"],
    },
    {
      id: "storage/schema-design",
      kind: "architecture",
      title: "存储与 Schema 设计",
      scope: ["/internal/schema/"],
    },
  ];
  const catalogOrder = {
    overview: 1,
    architecture: 2,
    "daemon-mcp-core": 3,
    "daemon-mcp-core/daemon-lifecycle-and-tunnel": 4,
    "legacy-v1-stack/doctor-diagnostics": 5,
    "storage/schema-design": 6,
  };
  const planModules = [
    { id: "modules/cmd", dir: "cmd" },
    { id: "modules/daemon", dir: "internal/daemon" },
  ];

  // From daemon-lifecycle-and-tunnel: modules/cmd should resolve to daemon-mcp-core (not doctor-diagnostics),
  // and modules/schema (absent from planModules) should match nested kind:architecture chapter storage/schema-design.
  const fromChild = resolveRelatedEntries({
    currentEntryId: "daemon-mcp-core/daemon-lifecycle-and-tunnel",
    relatedIds: ["modules/cmd", "modules/schema"],
    existingEntries,
    catalogOrder,
    planTasks: [],
    planModules,
  });
  assert.deepEqual(fromChild, [
    {
      id: "modules/cmd",
      status: "covered",
      targetEntryId: "daemon-mcp-core",
      targetTitle: "守护进程与 MCP 核心引擎",
    },
    {
      id: "modules/schema",
      status: "covered",
      targetEntryId: "storage/schema-design",
      targetTitle: "存储与 Schema 设计",
    },
  ]);

  // Self-cover fallback: when only the current page covers modules/schema, classify as covered by self instead of unavailable.
  const selfCovered = resolveRelatedEntries({
    currentEntryId: "storage/schema-design",
    relatedIds: ["modules/schema"],
    existingEntries,
    catalogOrder,
    planTasks: [],
    planModules,
  });
  assert.deepEqual(selfCovered, [
    {
      id: "modules/schema",
      status: "covered",
      targetEntryId: "storage/schema-design",
      targetTitle: "存储与 Schema 设计",
    },
  ]);

  // decideSingleEntryPlanStrategy should also pick daemon-mcp-core (not doctor-diagnostics) for modules/cmd.
  const strategy = decideSingleEntryPlanStrategy({
    onlyId: "modules/cmd",
    action: "generate",
    catalogOrder,
    planTasks: [],
    planModules,
    existingEntries,
    existsOnDisk: false,
  });
  assert.equal(strategy.mode, "unplanned");
  if (strategy.mode === "unplanned") {
    assert.match(strategy.message, /守护进程与 MCP 核心引擎/);
  }
});

test("resolveRelatedEntries classifies existing, planned, covered-by-scope, and unavailable entries without self-matching overview", () => {
  const resolved = resolveRelatedEntries({
    currentEntryId: "overview",
    relatedIds: [
      "architecture",
      "modules/daemon",
      "modules/windows",
      "modules/ghost",
    ],
    existingEntries: [
      {
        id: "overview",
        kind: "overview",
        title: "项目总览与快速开始",
        scope: ["daemon/**", "windows/**"],
      },
      {
        id: "architecture",
        kind: "architecture",
        title: "系统架构与信任边界",
        scope: ["/daemon/"],
      },
      {
        id: "daemon-mcp-core",
        kind: "module",
        title: "守护进程与 MCP 核心引擎",
        scope: ["/daemon/", "/cmd/"],
      },
    ],
    catalogOrder: {
      overview: 1,
      architecture: 2,
      "daemon-mcp-core": 3,
    },
    planTasks: [{ id: "modules/windows", action: "create" }],
    planModules: [
      { id: "modules/daemon", dir: "daemon" },
      { id: "modules/windows", dir: "windows" },
    ],
  });

  assert.deepEqual(resolved, [
    { id: "architecture", status: "existing" },
    {
      id: "modules/daemon",
      status: "covered",
      targetEntryId: "daemon-mcp-core",
      targetTitle: "守护进程与 MCP 核心引擎",
    },
    { id: "modules/windows", status: "planned" },
    { id: "modules/ghost", status: "unavailable" },
  ]);
});

test("resolveRelatedEntries prioritizes scope coverage over baseline create tasks in progressive catalog projects", () => {
  const resolved = resolveRelatedEntries({
    currentEntryId: "overview",
    relatedIds: ["modules/cmd", "modules/windows"],
    existingEntries: [
      {
        id: "daemon-mcp-core/daemon-cli",
        kind: "workflow",
        title: "守护进程装配与 CLI",
        scope: ["/cmd/codebridged/"],
      },
    ],
    catalogOrder: {
      overview: 1,
      "daemon-mcp-core/daemon-cli": 2,
    },
    planTasks: [
      { id: "modules/cmd", action: "create" },
      { id: "modules/windows", action: "create" },
    ],
    planModules: [
      { id: "modules/cmd", dir: "cmd" },
      { id: "modules/windows", dir: "desktop/windows" },
    ],
  });

  assert.deepEqual(resolved, [
    {
      id: "modules/cmd",
      status: "covered",
      targetEntryId: "daemon-mcp-core/daemon-cli",
      targetTitle: "守护进程装配与 CLI",
    },
    { id: "modules/windows", status: "planned" },
  ]);
});

test("WikiJobManager queues single-entry requests in FIFO order, deduplicates, and drains sequentially", async () => {
  const started: string[] = [];
  const resolvers = new Map<string, (code: number) => void>();

  const manager = new WikiJobManager({
    executeAction: async ({ input, onComplete }) => {
      const only = input.only ?? "";
      started.push(only);
      const snapshot = {
        jobId: `test-${only}`,
        rootPath: input.rootPath,
        action: input.action,
        only,
        status: "running" as const,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        exitCode: null,
        summary: `Running ${only}`,
        outputTail: "",
      };
      resolvers.set(only, (code: number) => {
        onComplete({
          ...snapshot,
          status: code === 0 ? "succeeded" : "failed",
          finishedAt: new Date().toISOString(),
          exitCode: code,
          summary: code === 0 ? `done ${only}` : `failed ${only}`,
        });
      });
      return { snapshot, child: null };
    },
  });

  const settings = getDefaultSettings();
  const base = {
    rootPath: "/tmp/repo",
    jobKey: "/tmp/repo::zh-CN",
    action: "generate" as const,
    language: "zh-CN",
  };

  // First starts immediately
  const first = await manager.startAction(settings, { ...base, only: "modules/cmd" });
  assert.equal(first.status, "running");
  assert.equal(first.only, "modules/cmd");
  assert.equal(first.queued, undefined);

  // Clicking the currently running entry reports alreadyRunning without enqueueing
  const dupRunning = await manager.startAction(settings, { ...base, only: "modules/cmd" });
  assert.equal(dupRunning.alreadyRunning, true);
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), []);

  // Second and third enqueue in FIFO order
  const second = await manager.startAction(settings, { ...base, only: "modules/mcphub" });
  assert.equal(second.queued, true);
  assert.equal(second.alreadyQueued, false);
  assert.equal(second.queuePosition, 1);

  const third = await manager.startAction(settings, { ...base, only: "modules/tools" });
  assert.equal(third.queued, true);
  assert.equal(third.queuePosition, 2);

  // Clicking an already-queued entry deduplicates and reports its position
  const dupQueued = await manager.startAction(settings, { ...base, only: "modules/mcphub" });
  assert.equal(dupQueued.queued, true);
  assert.equal(dupQueued.alreadyQueued, true);
  assert.equal(dupQueued.queuePosition, 1);
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), [
    "modules/mcphub",
    "modules/tools",
  ]);

  // Finish first -> second starts automatically and lastCompletedAt updates
  assert.equal(manager.getLastCompletedAt(base.jobKey), null);
  resolvers.get("modules/cmd")!(0);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(started, ["modules/cmd", "modules/mcphub"]);
  assert.ok(manager.getLastCompletedAt(base.jobKey));
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), ["modules/tools"]);

  // Fail second -> third STILL drains automatically
  resolvers.get("modules/mcphub")!(1);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(started, ["modules/cmd", "modules/mcphub", "modules/tools"]);
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), []);

  // Finish third
  resolvers.get("modules/tools")!(0);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(manager.getJob(base.jobKey)?.status, "succeeded");
  assert.equal(manager.getJob(base.jobKey)?.only, "modules/tools");
});

test("WikiJobManager continues draining past synchronous failures and cancelJob clears pending queue", async () => {
  const started: string[] = [];
  const resolvers = new Map<string, (code: number) => void>();

  const manager = new WikiJobManager({
    executeAction: async ({ input, onComplete }) => {
      const only = input.only ?? "";
      started.push(only);
      if (only === "modules/unplanned") {
        return {
          snapshot: {
            jobId: `noop-${only}`,
            rootPath: input.rootPath,
            action: input.action,
            only,
            status: "failed" as const,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            exitCode: 0,
            summary: "unplanned",
            outputTail: "unplanned",
          },
          child: null,
        };
      }
      const snapshot = {
        jobId: `test-${only}`,
        rootPath: input.rootPath,
        action: input.action,
        only,
        status: "running" as const,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        exitCode: null,
        summary: `Running ${only}`,
        outputTail: "",
      };
      resolvers.set(only, (code: number) => {
        onComplete({
          ...snapshot,
          status: code === 0 ? "succeeded" : "failed",
          finishedAt: new Date().toISOString(),
          exitCode: code,
          summary: `done ${only}`,
        });
      });
      return { snapshot, child: null };
    },
  });

  const settings = getDefaultSettings();
  const base = {
    rootPath: "/tmp/repo2",
    jobKey: "/tmp/repo2::zh-CN",
    action: "generate" as const,
    language: "zh-CN",
  };

  await manager.startAction(settings, { ...base, only: "modules/a" });
  await manager.startAction(settings, { ...base, only: "modules/unplanned" });
  await manager.startAction(settings, { ...base, only: "modules/b" });
  await manager.startAction(settings, { ...base, only: "modules/c" });

  // Finish modules/a -> modules/unplanned fails synchronously -> modules/b starts immediately!
  resolvers.get("modules/a")!(0);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started, ["modules/a", "modules/unplanned", "modules/b"]);
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), ["modules/c"]);

  // Cancel while modules/b is running -> clears modules/c from queue too
  const cancelled = await manager.cancelJob(base.jobKey);
  assert.equal(cancelled, true);
  assert.deepEqual(manager.getQueuedEntries(base.jobKey), []);
  assert.equal(manager.getJob(base.jobKey)?.status, "cancelled");
});

test("resolveEffectiveLastAutoOk clears stale auto-update failure once a newer full update covers it", () => {
  assert.equal(resolveEffectiveLastAutoOk(null), null);
  assert.equal(resolveEffectiveLastAutoOk({ summary: {} }), null);
  assert.equal(
    resolveEffectiveLastAutoOk({
      summary: { lastAuto: { ok: true, time: "2026-12-23T05:46:40Z" } },
    }),
    true,
  );
  // Newer full coverage update with zero pending events resolves earlier failure
  assert.equal(
    resolveEffectiveLastAutoOk({
      summary: {
        lastAuto: { ok: false, time: "2026-12-23T05:46:40Z" },
        lastUpdate: { time: "2026-12-23T06:17:49Z" },
      },
      pendingEvents: 0,
    }),
    true,
  );
  // Pending events still remaining -> keep failure active
  assert.equal(
    resolveEffectiveLastAutoOk({
      summary: {
        lastAuto: { ok: false, time: "2026-12-23T05:46:40Z" },
        lastUpdate: { time: "2026-12-23T06:17:49Z" },
      },
      pendingEvents: 1,
    }),
    false,
  );
  // Older lastUpdate does not resolve a newer auto-update failure
  assert.equal(
    resolveEffectiveLastAutoOk({
      summary: {
        lastAuto: { ok: false, time: "2026-12-23T06:17:49Z" },
        lastUpdate: { time: "2026-12-23T05:46:40Z" },
      },
      pendingEvents: 0,
    }),
    false,
  );
});

test("parseRwikiSemver and isRwikiUpdateAvailable detect upgrades accurately", () => {
  assert.equal(parseRwikiSemver("rwiki 0.4.2")?.normalized, "0.4.2");
  assert.equal(parseRwikiSemver("rwiki 0.4.1+ompcache")?.normalized, "0.4.1");
  assert.equal(parseRwikiSemver("rwiki dev"), null);
  assert.equal(isRwikiUpdateAvailable("rwiki 0.4.1", "v0.4.2"), true);
  assert.equal(isRwikiUpdateAvailable("rwiki 0.4.2-rc.1", "v0.4.2"), true);
  assert.equal(isRwikiUpdateAvailable("rwiki 0.4.2", "v0.4.2"), false);
  assert.equal(isRwikiUpdateAvailable("rwiki 0.4.3", "v0.4.2"), false);
  assert.equal(isRwikiUpdateAvailable("rwiki dev", "v0.4.2"), false);
  assert.equal(
    compareRwikiSemver(parseRwikiSemver("0.4.1")!, parseRwikiSemver("0.4.2")!),
    -1,
  );
});

test("resolveReleaseInstallTarget upgrades writable user-owned binary in place and rejects symlinks", async () => {
  const binName = process.platform === "win32" ? "rwiki.exe" : "rwiki";
  const homeTmp = await fs.mkdtemp(path.join(os.homedir(), ".paseo-rwiki-up-"));
  try {
    const existing = path.join(homeTmp, binName);
    await fs.writeFile(existing, "#!/bin/sh\necho old\n", { mode: 0o755 });
    const inPlace = await resolveReleaseInstallTarget(binName, existing);
    assert.equal(inPlace.finalPath, existing);

    const symDir = path.join(homeTmp, "sym");
    await fs.mkdir(symDir);
    const linkPath = path.join(symDir, binName);
    await fs.symlink(existing, linkPath);
    const symTarget = await resolveReleaseInstallTarget(binName, linkPath);
    assert.notEqual(symTarget.finalPath, linkPath);
  } finally {
    await fs.rm(homeTmp, { recursive: true, force: true }).catch(() => undefined);
  }
});
