import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { HookAutoSyncWatcher } from "./auto-sync-watcher";
import {
  getGitSyncStatus,
  parseGitRemoteLabel,
  runGitSyncOrchestrate,
  runGitSyncPush,
} from "./git-sync";
import {
  getPushHistory,
  upsertGitSyncWatcherRecord,
} from "./workspace-registry";

test("parseGitRemoteLabel recognizes Codeup SSH and HTTPS URLs", () => {
  assert.deepEqual(
    parseGitRemoteLabel("git@codeup.aliyun.com:company/backend/order-svc.git"),
    {
      host: "codeup.aliyun.com",
      label: "Codeup · company/backend/order-svc",
    },
  );

  assert.deepEqual(
    parseGitRemoteLabel("https://codeup.aliyun.com/company/order-svc.git"),
    {
      host: "codeup.aliyun.com",
      label: "Codeup · company/order-svc",
    },
  );
});

test("parseGitRemoteLabel recognizes GitHub, GitLab, Gitee, and self-hosted Git URLs", () => {
  assert.deepEqual(parseGitRemoteLabel("git@github.com:org/repo.git"), {
    host: "github.com",
    label: "GitHub · org/repo",
  });
  assert.deepEqual(
    parseGitRemoteLabel("https://gitlab.internal.io/team/app.git"),
    {
      host: "gitlab.internal.io",
      label: "GitLab · team/app",
    },
  );
  assert.deepEqual(
    parseGitRemoteLabel("https://git.corp.local/infra/wiki.git"),
    {
      host: "git.corp.local",
      label: "git.corp.local · infra/wiki",
    },
  );
});

test("HookAutoSyncWatcher runs orchestrate for publisher autoCheckRemote and pull for reader autoPull", async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-watcher-"));
  const prevDataDir = process.env.RWIKI_PLUGIN_DATA_DIR;
  process.env.RWIKI_PLUGIN_DATA_DIR = path.join(tmpBase, "plugin-data");
  const pubRepo = path.join(tmpBase, "pub-repo");
  const readerRepo = path.join(tmpBase, "reader-repo");
  await fs.mkdir(pubRepo, { recursive: true });
  await fs.mkdir(readerRepo, { recursive: true });

  try {
    await upsertGitSyncWatcherRecord(pubRepo, {
      mode: "git-branch",
      role: "publisher",
      autoPull: true,
      autoPush: true,
      autoCheckRemote: true,
      updatedAt: new Date().toISOString(),
    });
    await upsertGitSyncWatcherRecord(readerRepo, {
      mode: "git-branch",
      role: "reader",
      autoPull: true,
      autoPush: false,
      autoCheckRemote: false,
      updatedAt: new Date().toISOString(),
    });

    const orchestrated: string[] = [];
    const pulled: string[] = [];
    const watcher = new HookAutoSyncWatcher({
      genericGitSyncIntervalMs: 60_000,
      gitSyncOrchestrate: async (root) => {
        orchestrated.push(root);
        return { ok: true, message: "ok" };
      },
      gitSyncPull: async (root) => {
        pulled.push(root);
        return { ok: true, message: "ok" };
      },
    });

    await watcher.scanOnce();
    assert.equal(orchestrated.length, 1);
    assert.equal(pulled.length, 1);

    // Throttled on immediate second scan
    await watcher.scanOnce();
    assert.equal(orchestrated.length, 1);
    assert.equal(pulled.length, 1);

    await watcher.stop();
  } finally {
    if (prevDataDir === undefined) {
      delete process.env.RWIKI_PLUGIN_DATA_DIR;
    } else {
      process.env.RWIKI_PLUGIN_DATA_DIR = prevDataDir;
    }
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test("runGitSyncPush and runGitSyncOrchestrate record pushHistory while skipping dryRun and push-less syncs", async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-sync-hist-"));
  const prevDataDir = process.env.RWIKI_PLUGIN_DATA_DIR;
  process.env.RWIKI_PLUGIN_DATA_DIR = path.join(tmpBase, "plugin-data");
  const repoDir = path.join(tmpBase, "repo");
  await fs.mkdir(repoDir, { recursive: true });
  const fakeRwiki = path.join(tmpBase, "fake-rwiki");
  await fs.writeFile(
    fakeRwiki,
    `#!/usr/bin/env bash
case "$*" in
  *"--version"*)
    echo "rwiki 0.4.1-test"
    ;;
  *"sync push"*)
    echo '{"ok":true,"mode":"git-branch","commit":"9988776655443322","branch":"rwiki-docs","filesPushed":12,"preservedRemote":[],"conflicts":[],"message":"已推送 12 个文件到 rwiki-docs"}'
    ;;
  *"--json sync"*)
    if [ "\${FAKE_SYNC_WITH_PUSH:-0}" = "1" ]; then
      echo '{"ok":true,"mode":"git-branch","role":"publisher","message":"同步完成","push":{"ok":true,"commit":"aabbccddeeff0011","branch":"rwiki-docs","filesPushed":4,"message":"自动推送 4 个文件"}}'
    else
      echo '{"ok":true,"mode":"git-branch","role":"reader","message":"仅拉取完成"}'
    fi
    ;;
esac
`,
    { mode: 0o755 },
  );

  try {
    // dryRun must not pollute pushHistory
    const dryRes = await runGitSyncPush(repoDir, {
      dryRun: true,
      rwikiPath: fakeRwiki,
      trigger: "manual",
    });
    assert.equal(dryRes.ok, true);
    assert.equal((await getPushHistory(repoDir)).length, 0);

    // Real git-sync push records history
    const pushRes = await runGitSyncPush(repoDir, {
      rwikiPath: fakeRwiki,
      trigger: "auto-job",
    });
    assert.equal(pushRes.ok, true);
    let hist = await getPushHistory(repoDir);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].target, "git-sync");
    assert.equal(hist[0].trigger, "auto-job");
    assert.equal(hist[0].ok, true);
    assert.equal(hist[0].changed, true);
    assert.equal(hist[0].pages, 12);
    assert.equal(hist[0].branch, "rwiki-docs");
    assert.equal(hist[0].commit, "9988776655443322");

    // Orchestrate without push step leaves pushHistory unchanged
    process.env.FAKE_SYNC_WITH_PUSH = "0";
    const pullOnly = await runGitSyncOrchestrate(repoDir, {
      rwikiPath: fakeRwiki,
      trigger: "auto-sync",
    });
    assert.equal(pullOnly.ok, true);
    assert.equal((await getPushHistory(repoDir)).length, 1);

    // Orchestrate with push step prepends a new record
    process.env.FAKE_SYNC_WITH_PUSH = "1";
    const withPush = await runGitSyncOrchestrate(repoDir, {
      rwikiPath: fakeRwiki,
      trigger: "auto-sync",
    });
    assert.equal(withPush.ok, true);
    hist = await getPushHistory(repoDir);
    assert.equal(hist.length, 2);
    assert.equal(hist[0].target, "git-sync");
    assert.equal(hist[0].trigger, "auto-sync");
    assert.equal(hist[0].commit, "aabbccddeeff0011");
    assert.equal(hist[0].pages, 4);
  } finally {
    delete process.env.FAKE_SYNC_WITH_PUSH;
    if (prevDataDir === undefined) {
      delete process.env.RWIKI_PLUGIN_DATA_DIR;
    } else {
      process.env.RWIKI_PLUGIN_DATA_DIR = prevDataDir;
    }
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test("getGitSyncStatus passes --fast and retries without --fast on older rwiki binaries", async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-sync-fast-"));
  const repoDir = path.join(tmpBase, "repo");
  await fs.mkdir(repoDir, { recursive: true });
  const argsLog = path.join(tmpBase, "args.log");
  const fakeRwiki = path.join(tmpBase, "fake-rwiki");
  await fs.writeFile(
    fakeRwiki,
    `#!/usr/bin/env bash
if [ "\${1:-}" = "version" ] || [ "\${1:-}" = "--version" ]; then
  echo "rwiki 0.4.1-test"
  exit 0
fi
printf '%s\\n' "$*" >> "${argsLog}"
if [ "\${FAKE_NO_FAST:-0}" = "1" ] && [[ "$*" == *"--fast"* ]]; then
  echo "unknown flag: --fast" >&2
  exit 2
fi
echo '{"wikiStorage":"local","sourceBranch":"main","currentBranch":"main","onSourceBranch":true,"status":"local_only","pages":7}'
`,
    { mode: 0o755 },
  );

  try {
    const fastRes = await getGitSyncStatus(repoDir, { rwikiPath: fakeRwiki });
    assert.equal(fastRes.ok, true);
    assert.equal(fastRes.report?.pages, 7);
    assert.equal(fastRes.report?.wikiStorage, "local");
    let lines = (await fs.readFile(argsLog, "utf8")).trim().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /sync status --fast/);

    process.env.FAKE_NO_FAST = "1";
    const fallbackRes = await getGitSyncStatus(repoDir, { rwikiPath: fakeRwiki });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.report?.pages, 7);
    lines = (await fs.readFile(argsLog, "utf8")).trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[1], /sync status --fast/);
    assert.doesNotMatch(lines[2], /--fast/);
  } finally {
    delete process.env.FAKE_NO_FAST;
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});
