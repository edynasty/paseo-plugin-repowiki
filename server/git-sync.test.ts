import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { HookAutoSyncWatcher } from "./auto-sync-watcher";
import { parseGitRemoteLabel } from "./git-sync";
import { upsertGitSyncWatcherRecord } from "./workspace-registry";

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
