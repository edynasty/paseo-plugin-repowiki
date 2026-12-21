import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRwikiConfigYaml,
  decideSingleEntryPlanStrategy,
  getDefaultSettings,
  isRwikiNoopOutput,
  parseEntryFrontmatterMeta,
  resolveRelatedEntries,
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

test("decideSingleEntryPlanStrategy falls back to baseline mode when onlyId is in baseline plan but absent from progressive catalog", () => {
  const res = decideSingleEntryPlanStrategy({
    onlyId: "modules/daemon",
    action: "generate",
    catalogOrder: { overview: 1, architecture: 2, "daemon-mcp-core": 3 },
    planTasks: [{ id: "modules/daemon", action: "create" }],
    planModules: [{ id: "modules/daemon", dir: "daemon" }],
    existsOnDisk: false,
  });
  assert.equal(res.mode, "baseline");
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
