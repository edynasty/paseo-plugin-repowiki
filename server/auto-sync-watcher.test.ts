import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { HookAutoSyncWatcher } from "./auto-sync-watcher";
import { resolveRwikiStateDir } from "./stats";
import {
  getGithubWikiSyncRecord,
  recordGithubPagesPublishResult,
  recordGithubWikiPushResult,
  setGithubPagesAutoPublish,
  setGithubWikiAutoPush,
  setWorkspaceIgnored,
} from "./workspace-registry";

async function withIsolatedEnv(
  fn: (ctx: {
    pluginDataDir: string;
    rwikiHome: string;
    repoDir: string;
  }) => Promise<void>,
): Promise<void> {
  const prevPluginData = process.env.RWIKI_PLUGIN_DATA_DIR;
  const prevRwikiHome = process.env.RWIKI_HOME;
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "repowiki-autosync-test-"));
  const pluginDataDir = path.join(base, "plugin-data");
  const rwikiHome = path.join(base, "rwiki-home");
  const repoDir = path.join(base, "repo");
  await fs.mkdir(pluginDataDir, { recursive: true });
  await fs.mkdir(rwikiHome, { recursive: true });
  await fs.mkdir(repoDir, { recursive: true });
  process.env.RWIKI_PLUGIN_DATA_DIR = pluginDataDir;
  process.env.RWIKI_HOME = rwikiHome;
  try {
    await fn({ pluginDataDir, rwikiHome, repoDir });
  } finally {
    if (prevPluginData === undefined) delete process.env.RWIKI_PLUGIN_DATA_DIR;
    else process.env.RWIKI_PLUGIN_DATA_DIR = prevPluginData;
    if (prevRwikiHome === undefined) delete process.env.RWIKI_HOME;
    else process.env.RWIKI_HOME = prevRwikiHome;
    await fs.rm(base, { recursive: true, force: true });
  }
}

async function writeAutoJson(
  repoDir: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const stateDir = await resolveRwikiStateDir(repoDir);
  await fs.mkdir(stateDir, { recursive: true });
  const autoPath = path.join(stateDir, "auto.json");
  await fs.writeFile(autoPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return autoPath;
}

test("triggers GitHub Wiki auto-push when hook auto-update finishes newer than lastPushAt, and deduplicates", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);
    // Simulate a previous push from yesterday.
    const regPath = path.join(process.env.RWIKI_PLUGIN_DATA_DIR!, "workspaces-registry.json");
    const reg = JSON.parse(await fs.readFile(regPath, "utf8"));
    const canonical = await fs.realpath(repoDir);
    reg.githubWikiSync[canonical].lastPushAt = "2026-12-16T12:48:55.000Z";
    await fs.writeFile(regPath, JSON.stringify(reg, null, 2), "utf8");

    await writeAutoJson(repoDir, {
      time: "2026-12-17T13:05:19.000Z",
      durationSeconds: 180,
      ok: true,
      run: "20261217T130519Z-abc123",
      published: 15,
      failed: 0,
    });

    const pushed: string[] = [];
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async (root) => {
        pushed.push(root);
        await recordGithubWikiPushResult(root, {
          ok: true,
          message: "pushed",
          pages: 40,
        });
        return { ok: true, message: "pushed" };
      },
      publishPages: async () => {
        throw new Error("should not publish pages when autoPublishPages is false");
      },
    });

    await watcher.scanOnce();
    assert.equal(pushed.length, 1);
    const rec = await getGithubWikiSyncRecord(repoDir);
    assert.equal(rec.lastAutoPushRunId, "20261217T130519Z-abc123");

    // Second scan for the same run must not re-push.
    await watcher.scanOnce();
    assert.equal(pushed.length, 1);

    // A new hook auto-update run triggers again.
    await writeAutoJson(repoDir, {
      time: "2026-12-17T13:30:00.000Z",
      durationSeconds: 90,
      ok: true,
      run: "20261217T133000Z-def456",
      published: 2,
      failed: 0,
    });
    await watcher.scanOnce();
    assert.equal(pushed.length, 2);
    const rec2 = await getGithubWikiSyncRecord(repoDir);
    assert.equal(rec2.lastAutoPushRunId, "20261217T133000Z-def456");
  });
});

test("triggers both Wiki push and Pages publish when both toggles are enabled", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);
    await setGithubPagesAutoPublish(repoDir, true);

    await writeAutoJson(repoDir, {
      time: "2026-12-17T13:05:19.000Z",
      durationSeconds: 10,
      ok: true,
      run: "20261217T130519Z-both01",
      published: 4,
      failed: 0,
    });

    let wikiCalls = 0;
    let pagesCalls = 0;
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async (root) => {
        wikiCalls++;
        await recordGithubWikiPushResult(root, { ok: true, message: "ok", pages: 4 });
        return { ok: true, message: "ok" };
      },
      publishPages: async (root) => {
        pagesCalls++;
        await recordGithubPagesPublishResult(root, {
          ok: true,
          url: "https://example.github.io/repo/",
          message: "ok",
          pages: 4,
        });
        return { ok: true, message: "ok" };
      },
    });

    await watcher.scanOnce();
    assert.equal(wikiCalls, 1);
    assert.equal(pagesCalls, 1);
    const rec = await getGithubWikiSyncRecord(repoDir);
    assert.equal(rec.lastAutoPushRunId, "20261217T130519Z-both01");
    assert.equal(rec.lastAutoPagesRunId, "20261217T130519Z-both01");
  });
});

test("skips failed auto-update runs and zero-published no-op runs", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);

    let calls = 0;
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async () => {
        calls++;
        return { ok: true, message: "ok" };
      },
    });

    await writeAutoJson(repoDir, {
      time: "2026-12-17T13:05:19.000Z",
      durationSeconds: 10,
      ok: false,
      run: "20261217T130519Z-fail01",
      published: 3,
      failed: 1,
    });
    await watcher.scanOnce();
    assert.equal(calls, 0);

    await writeAutoJson(repoDir, {
      time: "2026-12-17T13:10:00.000Z",
      durationSeconds: 1,
      ok: true,
      run: "20261217T131000Z-noop01",
      published: 0,
      failed: 0,
    });
    await watcher.scanOnce();
    assert.equal(calls, 0);
  });
});

test("does not re-push an older auto.json already covered by lastPushAt, and avoids retry storms on push failure", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);
    await recordGithubWikiPushResult(repoDir, {
      ok: true,
      message: "manual push",
      pages: 10,
    });

    // Older auto.json completed well before lastPushAt -> should baseline without pushing.
    await writeAutoJson(repoDir, {
      time: "2026-12-16T10:00:00.000Z",
      durationSeconds: 30,
      ok: true,
      run: "20261216T100000Z-old001",
      published: 5,
      failed: 0,
    });

    let calls = 0;
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async () => {
        calls++;
        return { ok: false, message: "network timeout" };
      },
    });

    await watcher.scanOnce();
    assert.equal(calls, 0);
    assert.equal(
      (await getGithubWikiSyncRecord(repoDir)).lastAutoPushRunId,
      "20261216T100000Z-old001",
    );

    // New run triggers once; even though push fails, it records runId so it does not spin-retry.
    await writeAutoJson(repoDir, {
      time: new Date(Date.now() + 60_000).toISOString(),
      durationSeconds: 5,
      ok: true,
      run: "20261217T140000Z-new001",
      published: 2,
      failed: 0,
    });
    await watcher.scanOnce();
    assert.equal(calls, 1);
    await watcher.scanOnce();
    assert.equal(calls, 1);
  });
});

test("handles run-2 finishing while run-1 push is in progress", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);

    const nowMs = Date.now();
    await writeAutoJson(repoDir, {
      time: new Date(nowMs - 20_000).toISOString(),
      durationSeconds: 10,
      ok: true,
      run: "run-1",
      published: 2,
      failed: 0,
    });

    const pushedRuns: string[] = [];
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async (root) => {
        pushedRuns.push(`call-${pushedRuns.length + 1}`);
        if (pushedRuns.length === 1) {
          // While a slow run-1 push is in flight, run-2 finishes 30s before
          // run-1 finally records lastPushAt.
          await writeAutoJson(repoDir, {
            time: new Date(Date.now() - 35_000).toISOString(),
            durationSeconds: 5,
            ok: true,
            run: "run-2",
            published: 1,
            failed: 0,
          });
        }
        await recordGithubWikiPushResult(root, { ok: true, message: "ok", pages: 10 });
        return { ok: true, message: "ok" };
      },
    });

    await watcher.scanOnce();
    assert.equal(pushedRuns.length, 1);
    assert.equal((await getGithubWikiSyncRecord(repoDir)).lastAutoPushRunId, "run-1");

    // Next tick must still pick up run-2 even though run-1 set lastPushAt 1s later.
    await watcher.scanOnce();
    assert.equal(pushedRuns.length, 2);
    assert.equal((await getGithubWikiSyncRecord(repoDir)).lastAutoPushRunId, "run-2");
  });
});

test("skips ignored workspaces and symlinked auto.json, and baselines old run when toggled on", async () => {
  await withIsolatedEnv(async ({ repoDir }) => {
    await setGithubWikiAutoPush(repoDir, true);
    await setWorkspaceIgnored(repoDir, true);
    await writeAutoJson(repoDir, {
      time: new Date().toISOString(),
      durationSeconds: 1,
      ok: true,
      run: "run-ignored",
      published: 3,
      failed: 0,
    });

    let calls = 0;
    const watcher = new HookAutoSyncWatcher({
      pushWiki: async () => {
        calls++;
        return { ok: true, message: "ok" };
      },
    });

    await watcher.scanOnce();
    assert.equal(calls, 0);

    // Un-ignore, but replace auto.json with a symlink -> must refuse.
    await setWorkspaceIgnored(repoDir, false);
    const stateDir = await resolveRwikiStateDir(repoDir);
    const autoPath = path.join(stateDir, "auto.json");
    const targetPath = path.join(stateDir, "real-auto.json");
    await fs.rename(autoPath, targetPath);
    await fs.symlink(targetPath, autoPath);
    await watcher.scanOnce();
    assert.equal(calls, 0);

    // Restore regular file and test baselineCurrentAutoRun on toggle.
    await fs.unlink(autoPath);
    await fs.rename(targetPath, autoPath);
    await watcher.baselineCurrentAutoRun(repoDir, "wiki");
    await watcher.scanOnce();
    assert.equal(calls, 0);

    // Subsequent new run after toggle DOES push.
    await writeAutoJson(repoDir, {
      time: new Date(Date.now() + 5_000).toISOString(),
      durationSeconds: 1,
      ok: true,
      run: "run-after-toggle",
      published: 1,
      failed: 0,
    });
    await watcher.scanOnce();
    assert.equal(calls, 1);
  });
});
