import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type {
  GitManualConflict,
  GitMergeStatus,
  GitSyncEffectiveConfig,
  GitSyncHistoryCommit,
  GitSyncMigrationCheck,
  GitSyncMode,
  GitSyncStatusReport,
  GitSyncTargetType,
  WikiPushTrigger,
} from "../shared/rpc";
import {
  buildAugmentedEnv,
  execRwiki,
  parseJsonSafe,
  resolveRwikiBinary,
} from "./rwiki";
import {
  recordPushHistory,
  upsertGitSyncWatcherRecord,
} from "./workspace-registry";

const execFileAsync = promisify(execFile);

function extractErrorMessage(stdout: string, stderr: string, fallback: string): string {
  const parsed = parseJsonSafe<{ error?: string; message?: string }>(stdout);
  if (parsed?.error) return parsed.error;
  if (parsed?.message) return parsed.message;
  const errLine = stderr.trim() || stdout.trim();
  return errLine || fallback;
}

async function resolveBin(rwikiPath?: string): Promise<string> {
  const resolved = await resolveRwikiBinary(rwikiPath);
  if (!resolved.available || !resolved.path) {
    throw new Error("未找到 rwiki 命令，请先安装或配置 rwiki 路径");
  }
  return resolved.path;
}

async function execRwikiWithStdin(
  binPath: string,
  args: string[],
  stdinText: string,
  cwd: string,
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const child = spawn(binPath, args, {
      cwd,
      env: buildAugmentedEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        child.kill("SIGTERM");
        resolve({ stdout, stderr: stderr || "command timed out", exitCode: 124 });
      }
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        resolve({ stdout, stderr, exitCode: typeof code === "number" ? code : 1 });
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        resolve({ stdout, stderr: err.message, exitCode: 1 });
      }
    });
    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

async function listGitRemotes(rootPath: string): Promise<{
  remotes: string[];
  remoteHost: string;
  repoLabel: string;
  currentBranch: string;
}> {
  const env = buildAugmentedEnv();
  let remotes: string[] = [];
  let remoteUrl = "";
  let currentBranch = "";
  try {
    const { stdout } = await execFileAsync("git", ["remote"], {
      cwd: rootPath,
      env,
      timeout: 5_000,
    });
    remotes = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    remotes = [];
  }
  const preferredRemote = remotes.includes("origin") ? "origin" : remotes[0] ?? "";
  if (preferredRemote) {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["remote", "get-url", "--", preferredRemote],
        { cwd: rootPath, env, timeout: 5_000 },
      );
      remoteUrl = stdout.trim();
    } catch {
      remoteUrl = "";
    }
  }
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["symbolic-ref", "--short", "-q", "HEAD"],
      { cwd: rootPath, env, timeout: 5_000 },
    );
    currentBranch = stdout.trim();
  } catch {
    currentBranch = "";
  }
  const { host, label } = parseGitRemoteLabel(remoteUrl);
  return { remotes, remoteHost: host, repoLabel: label, currentBranch };
}

export function parseGitRemoteLabel(remoteUrl: string): {
  host: string;
  label: string;
} {
  const raw = remoteUrl.trim();
  if (!raw) return { host: "", label: "" };
  let host = "";
  let repoPath = "";
  const sshMatch = raw.match(/^(?:[^@]+@)?([^:/]+):(.+)$/);
  if (sshMatch && !raw.includes("://")) {
    host = sshMatch[1] ?? "";
    repoPath = sshMatch[2] ?? "";
  } else {
    try {
      const u = new URL(raw);
      host = u.hostname;
      repoPath = u.pathname.replace(/^\/+/, "");
    } catch {
      return { host: "", label: "" };
    }
  }
  repoPath = repoPath.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  let provider = host;
  const low = host.toLowerCase();
  if (low.includes("codeup.aliyun.com")) provider = "Codeup";
  else if (low === "github.com") provider = "GitHub";
  else if (low.includes("gitlab")) provider = "GitLab";
  else if (low.includes("gitee.com")) provider = "Gitee";
  return {
    host,
    label: repoPath ? `${provider} · ${repoPath}` : provider,
  };
}

function normalizeStatusReport(raw: Record<string, unknown>): GitSyncStatusReport {
  const arrStr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
  const str = (v: unknown, fallback = ""): string =>
    typeof v === "string" ? v : fallback;
  const cfgObj =
    raw.config && typeof raw.config === "object" && !Array.isArray(raw.config)
      ? (raw.config as Record<string, unknown>)
      : null;
  const localModifiedList = arrStr(raw.localModified);
  return {
    wikiStorage: str(raw.wikiStorage, "local"),
    wikiRemote: str(raw.wikiRemote),
    wikiBranch: str(raw.wikiBranch, cfgObj ? str(cfgObj.branch) : ""),
    remoteHost: str(raw.remoteHost),
    sourceBranch: str(raw.sourceBranch),
    sourceCommit: str(raw.sourceCommit),
    currentBranch: str(raw.currentBranch),
    currentCommit: str(raw.currentCommit),
    onSourceBranch: raw.onSourceBranch !== false,
    role: str(raw.role, cfgObj ? str(cfgObj.role, "maintainer") : "maintainer"),
    status: str(raw.status, "synced"),
    pages: num(raw.pages),
    behindCommits: num(raw.behindCommits),
    divergedCommits: num(raw.divergedCommits),
    affectedPages: num(raw.affectedPages),
    affectedEntries: arrStr(raw.affectedEntries),
    newModules: num(raw.newModules),
    changedFiles: arrStr(raw.changedFiles),
    forceRegenerate: arrStr(raw.forceRegenerate),
    previewEntries: arrStr(raw.previewEntries),
    localModified: Array.isArray(raw.localModified)
      ? localModifiedList.length > 0
      : Boolean(raw.localModified),
    remoteUpdateAvailable: Boolean(raw.remoteAhead || raw.remoteUpdateAvailable),
    mergeInProgress: Boolean(raw.mergeInProgress),
    conflictedFiles: arrStr(raw.conflictedFiles),
    updating: Boolean(raw.updating),
    remoteCommit: str(raw.remoteCommit),
    manifestGeneratedAt: str(raw.manifestGeneratedAt),
    catalogVersion: num(raw.catalogVersion),
  };
}

function normalizeMergeStatus(raw: Record<string, unknown>): GitMergeStatus {
  const arrStr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return {
    currentBranch: typeof raw.currentBranch === "string" ? raw.currentBranch : "",
    mergeDriverInstalled: Boolean(raw.mergeDriverInstalled),
    gitattributesConfigured: Boolean(raw.gitattributesConfigured),
    mergeInProgress: Boolean(raw.mergeInProgress),
    conflictedManaged: arrStr(raw.conflictedManaged),
    conflictedUnmanaged: arrStr(raw.conflictedUnmanaged),
    conflictedMetadata: arrStr(raw.conflictedMetadata),
    forceRegenerate: arrStr(raw.forceRegenerate),
  };
}

function normalizeEffectiveConfig(
  raw: Record<string, unknown>,
): GitSyncEffectiveConfig {
  const mode: GitSyncMode =
    raw.mode === "in-repo" || raw.mode === "git-branch" ? raw.mode : "local";
  const targetType: GitSyncTargetType =
    raw.targetType === "external-repo" ? "external-repo" : "same-repo-branch";
  const role =
    raw.role === "reader" || raw.role === "publisher" ? raw.role : "maintainer";
  return {
    mode,
    targetType,
    remote: typeof raw.remote === "string" && raw.remote ? raw.remote : "origin",
    remoteUrl: typeof raw.remoteUrl === "string" ? raw.remoteUrl : "",
    branch:
      typeof raw.branch === "string" && raw.branch ? raw.branch : "rwiki-docs",
    sourceBranch:
      typeof raw.sourceBranch === "string" && raw.sourceBranch
        ? raw.sourceBranch
        : "main",
    hookBranches: Array.isArray(raw.hookBranches)
      ? raw.hookBranches.filter((x): x is string => typeof x === "string")
      : ["main"],
    role,
    autoPull: Boolean(raw.autoPull),
    autoUpdate: Boolean(raw.autoUpdate),
    autoEvolve: raw.autoEvolve !== false,
    autoPush: Boolean(raw.autoPush),
    autoCheckRemote: Boolean(raw.autoCheckRemote),
    autoCommitInRepo: Boolean(raw.autoCommitInRepo),
    excludeLocally: raw.excludeLocally !== false,
  };
}

export async function getGitSyncStatus(
  rootPath: string,
  options?: { checkRemote?: boolean; rwikiPath?: string },
): Promise<{ ok: boolean; report: GitSyncStatusReport | null; error: string | null }> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const baseArgs = ["-C", rootPath, "--json", "sync", "status"];
    if (options?.checkRemote) baseArgs.push("--remote");
    const fastArgs = [...baseArgs, "--fast"];
    let res = await execRwiki(bin, fastArgs, {
      cwd: rootPath,
      timeoutMs: options?.checkRemote ? 35_000 : 25_000,
      allowNonZero: true,
    });
    if (
      res.exitCode !== 0 &&
      /unknown flag.*--fast|flag provided but not defined: -+fast/i.test(
        `${res.stderr}\n${res.stdout}`,
      )
    ) {
      res = await execRwiki(bin, baseArgs, {
        cwd: rootPath,
        timeoutMs: 45_000,
        allowNonZero: true,
      });
    }
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        report: null,
        error: extractErrorMessage(res.stdout, res.stderr, "获取同步状态失败"),
      };
    }
    return { ok: true, report: normalizeStatusReport(parsed), error: null };
  } catch (err) {
    return {
      ok: false,
      report: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getGitSyncConfig(
  rootPath: string,
  options?: { rwikiPath?: string },
): Promise<{
  ok: boolean;
  config: GitSyncEffectiveConfig | null;
  remotes: string[];
  remoteHost: string;
  repoLabel: string;
  currentBranch: string;
  mergeStatus: GitMergeStatus | null;
  error: string | null;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const [cfgRes, mergeRes, gitMeta] = await Promise.all([
      execRwiki(bin, ["-C", rootPath, "--json", "sync", "config", "show"], {
        cwd: rootPath,
        timeoutMs: 12_000,
        allowNonZero: true,
      }),
      execRwiki(bin, ["-C", rootPath, "--json", "git", "status"], {
        cwd: rootPath,
        timeoutMs: 10_000,
        allowNonZero: true,
      }),
      listGitRemotes(rootPath),
    ]);
    const parsedCfg = parseJsonSafe<Record<string, unknown>>(cfgRes.stdout);
    if (cfgRes.exitCode !== 0 || !parsedCfg) {
      return {
        ok: false,
        config: null,
        remotes: gitMeta.remotes,
        remoteHost: gitMeta.remoteHost,
        repoLabel: gitMeta.repoLabel,
        currentBranch: gitMeta.currentBranch,
        mergeStatus: null,
        error: extractErrorMessage(cfgRes.stdout, cfgRes.stderr, "读取同步配置失败"),
      };
    }
    const config = normalizeEffectiveConfig(parsedCfg);
    const parsedMerge = parseJsonSafe<Record<string, unknown>>(mergeRes.stdout);
    const mergeStatus =
      mergeRes.exitCode === 0 && parsedMerge
        ? normalizeMergeStatus(parsedMerge)
        : null;
    await upsertGitSyncWatcherRecord(rootPath, {
      mode: config.mode,
      role: config.role,
      autoPull: config.autoPull,
      autoPush: config.autoPush,
      autoCheckRemote: config.autoCheckRemote,
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    return {
      ok: true,
      config,
      remotes: gitMeta.remotes,
      remoteHost: gitMeta.remoteHost,
      repoLabel: gitMeta.repoLabel,
      currentBranch: gitMeta.currentBranch,
      mergeStatus,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      config: null,
      remotes: [],
      remoteHost: "",
      repoLabel: "",
      currentBranch: "",
      mergeStatus: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function saveGitSyncConfig(
  rootPath: string,
  config: GitSyncEffectiveConfig,
  options?: { applyHooks?: boolean; rwikiPath?: string },
): Promise<{
  ok: boolean;
  config: GitSyncEffectiveConfig | null;
  hookWarning: string;
  error: string | null;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = [
      "-C",
      rootPath,
      "--json",
      "sync",
      "config",
      "set",
      "--mode",
      config.mode,
      "--target-type",
      config.targetType,
      "--remote",
      config.remote || "origin",
      "--remote-url",
      config.remoteUrl || "",
      "--branch",
      config.branch || "rwiki-docs",
      "--source-branch",
      config.sourceBranch || "main",
      "--hook-branches",
      (config.hookBranches ?? []).join(","),
      "--role",
      config.role,
      "--auto-pull",
      String(config.autoPull),
      "--auto-update",
      String(config.autoUpdate),
      "--auto-evolve",
      String(config.autoEvolve),
      "--auto-push",
      String(config.autoPush),
      "--auto-check-remote",
      String(config.autoCheckRemote),
      "--auto-commit-in-repo",
      String(config.autoCommitInRepo),
      "--exclude-locally",
      String(config.excludeLocally),
    ];
    if (options?.applyHooks !== false) {
      args.push("--apply-hooks");
    }
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 20_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<{
      ok?: boolean;
      config?: Record<string, unknown>;
      hookWarning?: string;
      error?: string;
    }>(res.stdout);
    if (res.exitCode !== 0 || !parsed?.ok || !parsed.config) {
      return {
        ok: false,
        config: null,
        hookWarning: "",
        error: extractErrorMessage(res.stdout, res.stderr, "保存同步配置失败"),
      };
    }
    const saved = normalizeEffectiveConfig(parsed.config);
    await upsertGitSyncWatcherRecord(rootPath, {
      mode: saved.mode,
      role: saved.role,
      autoPull: saved.autoPull,
      autoPush: saved.autoPush,
      autoCheckRemote: saved.autoCheckRemote,
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    return {
      ok: true,
      config: saved,
      hookWarning: typeof parsed.hookWarning === "string" ? parsed.hookWarning : "",
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      config: null,
      hookWarning: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function testGitSyncConnection(
  rootPath: string,
  overrides?: {
    mode?: GitSyncMode;
    targetType?: GitSyncTargetType;
    remote?: string;
    remoteUrl?: string;
    branch?: string;
    rwikiPath?: string;
  },
): Promise<{
  ok: boolean;
  remoteUrl: string;
  branch: string;
  branchExists: boolean;
  message: string;
}> {
  try {
    const bin = await resolveBin(overrides?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync", "test"];
    if (overrides?.mode) args.push("--mode", overrides.mode);
    if (overrides?.targetType) args.push("--target-type", overrides.targetType);
    if (overrides?.remote) args.push("--remote", overrides.remote);
    if (overrides?.remoteUrl) args.push("--remote-url", overrides.remoteUrl);
    if (overrides?.branch) args.push("--branch", overrides.branch);
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 25_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<{
      ok?: boolean;
      remoteUrl?: string;
      branch?: string;
      branchExists?: boolean;
      message?: string;
    }>(res.stdout);
    if (parsed) {
      return {
        ok: Boolean(parsed.ok),
        remoteUrl: parsed.remoteUrl ?? "",
        branch: parsed.branch ?? "",
        branchExists: Boolean(parsed.branchExists),
        message: parsed.message || extractErrorMessage(res.stdout, res.stderr, "测试完成"),
      };
    }
    return {
      ok: false,
      remoteUrl: "",
      branch: "",
      branchExists: false,
      message: extractErrorMessage(res.stdout, res.stderr, "连接测试失败"),
    };
  } catch (err) {
    return {
      ok: false,
      remoteUrl: "",
      branch: "",
      branchExists: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runGitSyncPull(
  rootPath: string,
  options?: { force?: boolean; dryRun?: boolean; rwikiPath?: string },
): Promise<{
  ok: boolean;
  mode: string;
  remoteCommit: string;
  updatedFiles: string[];
  removedFiles: string[];
  conflicts: string[];
  preservedLocal: string[];
  message: string;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync", "pull"];
    if (options?.force) args.push("--force");
    if (options?.dryRun) args.push("--dry-run");
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 60_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    if (parsed) {
      const arr = (v: unknown) =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      return {
        ok: Boolean(parsed.ok),
        mode: typeof parsed.mode === "string" ? parsed.mode : "",
        remoteCommit:
          typeof parsed.remoteCommit === "string" ? parsed.remoteCommit : "",
        updatedFiles: arr(parsed.updatedFiles),
        removedFiles: arr(parsed.removedFiles),
        conflicts: arr(parsed.conflicts),
        preservedLocal: arr(parsed.preservedLocal),
        message:
          typeof parsed.message === "string" && parsed.message
            ? parsed.message
            : extractErrorMessage(res.stdout, res.stderr, "拉取完成"),
      };
    }
    return {
      ok: false,
      mode: "",
      remoteCommit: "",
      updatedFiles: [],
      removedFiles: [],
      conflicts: [],
      preservedLocal: [],
      message: extractErrorMessage(res.stdout, res.stderr, "拉取远端 Wiki 失败"),
    };
  } catch (err) {
    return {
      ok: false,
      mode: "",
      remoteCommit: "",
      updatedFiles: [],
      removedFiles: [],
      conflicts: [],
      preservedLocal: [],
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runGitSyncPush(
  rootPath: string,
  options?: {
    dryRun?: boolean;
    message?: string;
    rwikiPath?: string;
    trigger?: WikiPushTrigger;
  },
): Promise<{
  ok: boolean;
  mode: string;
  commit: string;
  branch: string;
  filesPushed: number;
  preservedRemote: string[];
  conflicts: string[];
  message: string;
}> {
  const startedAt = Date.now();
  const trigger: WikiPushTrigger = options?.trigger ?? "manual";
  const recordIfNeeded = async (out: {
    ok: boolean;
    commit: string;
    branch: string;
    filesPushed: number;
    message: string;
  }) => {
    if (options?.dryRun) return;
    await recordPushHistory(rootPath, {
      target: "git-sync",
      trigger,
      ok: out.ok,
      changed: out.ok ? Boolean(out.commit) || out.filesPushed > 0 : false,
      pages: out.filesPushed,
      branch: out.branch || null,
      commit: out.commit || null,
      url: null,
      runId: null,
      durationMs: Date.now() - startedAt,
      message: out.message,
    }).catch(() => {});
  };

  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync", "push"];
    if (options?.dryRun) args.push("--dry-run");
    if (options?.message) args.push("--message", options.message);
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 60_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    if (parsed) {
      const arr = (v: unknown) =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      const out = {
        ok: Boolean(parsed.ok),
        mode: typeof parsed.mode === "string" ? parsed.mode : "",
        commit: typeof parsed.commit === "string" ? parsed.commit : "",
        branch: typeof parsed.branch === "string" ? parsed.branch : "",
        filesPushed:
          typeof parsed.filesPushed === "number" ? parsed.filesPushed : 0,
        preservedRemote: arr(parsed.preservedRemote),
        conflicts: arr(parsed.conflicts),
        message:
          typeof parsed.message === "string" && parsed.message
            ? parsed.message
            : extractErrorMessage(res.stdout, res.stderr, "推送完成"),
      };
      await recordIfNeeded(out);
      return out;
    }
    const failOut = {
      ok: false,
      mode: "",
      commit: "",
      branch: "",
      filesPushed: 0,
      preservedRemote: [],
      conflicts: [],
      message: extractErrorMessage(res.stdout, res.stderr, "推送 Wiki 失败"),
    };
    await recordIfNeeded(failOut);
    return failOut;
  } catch (err) {
    const failOut = {
      ok: false,
      mode: "",
      commit: "",
      branch: "",
      filesPushed: 0,
      preservedRemote: [],
      conflicts: [],
      message: err instanceof Error ? err.message : String(err),
    };
    await recordIfNeeded(failOut);
    return failOut;
  }
}

export async function runGitSyncOrchestrate(
  rootPath: string,
  options?: { dryRun?: boolean; rwikiPath?: string; trigger?: WikiPushTrigger },
): Promise<{ ok: boolean; mode: string; role: string; message: string }> {
  const startedAt = Date.now();
  const trigger: WikiPushTrigger = options?.trigger ?? "manual";
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync"];
    if (options?.dryRun) args.push("--dry-run");
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 180_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<{
      ok?: boolean;
      mode?: string;
      role?: string;
      message?: string;
      push?: {
        ok?: boolean;
        commit?: string;
        branch?: string;
        filesPushed?: number;
        message?: string;
      };
    }>(res.stdout);
    if (parsed) {
      if (!options?.dryRun && parsed.push && typeof parsed.push === "object") {
        const p = parsed.push;
        const ok = Boolean(p.ok);
        const commit = typeof p.commit === "string" ? p.commit : "";
        const branch = typeof p.branch === "string" ? p.branch : "";
        const filesPushed =
          typeof p.filesPushed === "number" ? p.filesPushed : 0;
        const message =
          (typeof p.message === "string" && p.message) ||
          parsed.message ||
          (ok ? "同步推送完成" : "同步推送失败");
        await recordPushHistory(rootPath, {
          target: "git-sync",
          trigger,
          ok,
          changed: ok ? Boolean(commit) || filesPushed > 0 : false,
          pages: filesPushed,
          branch: branch || null,
          commit: commit || null,
          url: null,
          runId: null,
          durationMs: Date.now() - startedAt,
          message,
        }).catch(() => {});
      }
      return {
        ok: Boolean(parsed.ok),
        mode: parsed.mode ?? "",
        role: parsed.role ?? "",
        message:
          parsed.message || extractErrorMessage(res.stdout, res.stderr, "同步完成"),
      };
    }
    return {
      ok: false,
      mode: "",
      role: "",
      message: extractErrorMessage(res.stdout, res.stderr, "同步失败"),
    };
  } catch (err) {
    return {
      ok: false,
      mode: "",
      role: "",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getGitSyncHistory(
  rootPath: string,
  options?: { limit?: number; rwikiPath?: string },
): Promise<{
  ok: boolean;
  mode: string;
  branch: string;
  commits: GitSyncHistoryCommit[];
  error: string | null;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync", "history"];
    if (options?.limit) args.push("--limit", String(options.limit));
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 30_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<{
      mode?: string;
      branch?: string;
      commits?: GitSyncHistoryCommit[];
    }>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        mode: "",
        branch: "",
        commits: [],
        error: extractErrorMessage(res.stdout, res.stderr, "读取 Wiki 历史失败"),
      };
    }
    return {
      ok: true,
      mode: parsed.mode ?? "",
      branch: parsed.branch ?? "",
      commits: Array.isArray(parsed.commits) ? parsed.commits : [],
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      mode: "",
      branch: "",
      commits: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function checkGitSyncMigration(
  rootPath: string,
  targetMode: GitSyncMode,
  options?: { rwikiPath?: string },
): Promise<{
  ok: boolean;
  check: GitSyncMigrationCheck | null;
  error: string | null;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const res = await execRwiki(
      bin,
      ["-C", rootPath, "--json", "sync", "migrate-check", "--to", targetMode],
      { cwd: rootPath, timeoutMs: 12_000, allowNonZero: true },
    );
    const parsed = parseJsonSafe<GitSyncMigrationCheck>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        check: null,
        error: extractErrorMessage(res.stdout, res.stderr, "迁移安全检查失败"),
      };
    }
    return {
      ok: true,
      check: {
        currentMode: parsed.currentMode ?? "local",
        targetMode: parsed.targetMode ?? targetMode,
        trackedWikiFiles: Array.isArray(parsed.trackedWikiFiles)
          ? parsed.trackedWikiFiles
          : [],
        dirtyWikiFiles: Array.isArray(parsed.dirtyWikiFiles)
          ? parsed.dirtyWikiFiles
          : [],
        suggestedCommands: Array.isArray(parsed.suggestedCommands)
          ? parsed.suggestedCommands
          : [],
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
        safe: Boolean(parsed.safe),
      },
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      check: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runGitSyncPreview(
  rootPath: string,
  action: "status" | "generate" | "clean",
  options?: { rwikiPath?: string },
): Promise<{
  ok: boolean;
  branch: string;
  sourceBranch: string;
  divergedCommits: number;
  affectedEntries: string[];
  changedFiles: string[];
  previewEntries: string[];
  published: number;
  message: string;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "sync", "preview"];
    if (action === "status") args.push("--status");
    else if (action === "clean") args.push("--clean");
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: action === "generate" ? 300_000 : 20_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    const arr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        branch: "",
        sourceBranch: "",
        divergedCommits: 0,
        affectedEntries: [],
        changedFiles: [],
        previewEntries: [],
        published: 0,
        message: extractErrorMessage(res.stdout, res.stderr, "分支预览操作失败"),
      };
    }
    return {
      ok: parsed.ok !== false,
      branch: typeof parsed.branch === "string" ? parsed.branch : "",
      sourceBranch:
        typeof parsed.sourceBranch === "string" ? parsed.sourceBranch : "",
      divergedCommits:
        typeof parsed.divergedCommits === "number" ? parsed.divergedCommits : 0,
      affectedEntries: arr(parsed.affectedEntries),
      changedFiles: arr(parsed.changedFiles),
      previewEntries: arr(parsed.previewEntries),
      published: typeof parsed.published === "number" ? parsed.published : 0,
      message:
        typeof parsed.message === "string" && parsed.message
          ? parsed.message
          : action === "clean"
            ? "已清理本地增量预览"
            : "预览状态已刷新",
    };
  } catch (err) {
    return {
      ok: false,
      branch: "",
      sourceBranch: "",
      divergedCommits: 0,
      affectedEntries: [],
      changedFiles: [],
      previewEntries: [],
      published: 0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getGitMergeStatus(
  rootPath: string,
  options?: { rwikiPath?: string },
): Promise<{ ok: boolean; status: GitMergeStatus | null; error: string | null }> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const res = await execRwiki(bin, ["-C", rootPath, "--json", "git", "status"], {
      cwd: rootPath,
      timeoutMs: 12_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        status: null,
        error: extractErrorMessage(res.stdout, res.stderr, "读取 Git 合并状态失败"),
      };
    }
    return { ok: true, status: normalizeMergeStatus(parsed), error: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function setupGitMergeDriver(
  rootPath: string,
  options?: { uninstall?: boolean; rwikiPath?: string },
): Promise<{ ok: boolean; status: GitMergeStatus | null; message: string }> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    const args = ["-C", rootPath, "--json", "git", "setup-merge"];
    if (options?.uninstall) args.push("--uninstall");
    const res = await execRwiki(bin, args, {
      cwd: rootPath,
      timeoutMs: 12_000,
      allowNonZero: true,
    });
    const parsed = parseJsonSafe<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        status: null,
        message: extractErrorMessage(res.stdout, res.stderr, "配置合并驱动失败"),
      };
    }
    return {
      ok: true,
      status: normalizeMergeStatus(parsed),
      message: options?.uninstall
        ? "已移除 RepoWiki Git 合并驱动配置"
        : "已安装 RepoWiki Git 合并驱动（merge=rwiki）并写入 .gitattributes",
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function resolveGitMergeConflicts(
  rootPath: string,
  options?: { applyPath?: string; content?: string; rwikiPath?: string },
): Promise<{
  ok: boolean;
  resolved: string[];
  forceRegenerate: string[];
  manualRequired: GitManualConflict[];
  needsUpdate: boolean;
  applied?: string;
  message: string;
}> {
  try {
    const bin = await resolveBin(options?.rwikiPath);
    if (options?.applyPath) {
      const res = await execRwikiWithStdin(
        bin,
        [
          "-C",
          rootPath,
          "--json",
          "merge-resolve",
          "--apply-path",
          options.applyPath,
          "--file",
          "-",
        ],
        options.content ?? "",
        rootPath,
      );
      const parsed = parseJsonSafe<{
        ok?: boolean;
        applied?: string;
        message?: string;
      }>(res.stdout);
      if (res.exitCode !== 0 || !parsed?.ok) {
        return {
          ok: false,
          resolved: [],
          forceRegenerate: [],
          manualRequired: [],
          needsUpdate: false,
          message: extractErrorMessage(res.stdout, res.stderr, "应用冲突解决失败"),
        };
      }
      return {
        ok: true,
        resolved: [],
        forceRegenerate: [],
        manualRequired: [],
        needsUpdate: false,
        applied: parsed.applied ?? options.applyPath,
        message: parsed.message ?? `已写入并暂存 ${options.applyPath}`,
      };
    }

    const res = await execRwiki(
      bin,
      ["-C", rootPath, "--json", "merge-resolve"],
      { cwd: rootPath, timeoutMs: 20_000, allowNonZero: true },
    );
    const parsed = parseJsonSafe<{
      resolved?: string[];
      forceRegenerate?: string[];
      manualRequired?: GitManualConflict[];
      needsUpdate?: boolean;
    }>(res.stdout);
    if (res.exitCode !== 0 || !parsed) {
      return {
        ok: false,
        resolved: [],
        forceRegenerate: [],
        manualRequired: [],
        needsUpdate: false,
        message: extractErrorMessage(res.stdout, res.stderr, "处理 Wiki 冲突失败"),
      };
    }
    const resolved = Array.isArray(parsed.resolved) ? parsed.resolved : [];
    const forceRegenerate = Array.isArray(parsed.forceRegenerate)
      ? parsed.forceRegenerate
      : [];
    const manualRequired = Array.isArray(parsed.manualRequired)
      ? parsed.manualRequired
      : [];
    const parts: string[] = [];
    if (resolved.length > 0) {
      parts.push(`已自动处理 ${resolved.length} 个 AI 托管/元数据冲突`);
    }
    if (forceRegenerate.length > 0) {
      parts.push(`已加入待重算队列（${forceRegenerate.length} 篇）`);
    }
    if (manualRequired.length > 0) {
      parts.push(`尚有 ${manualRequired.length} 篇人工维护文档需确认合并`);
    }
    return {
      ok: true,
      resolved,
      forceRegenerate,
      manualRequired,
      needsUpdate: Boolean(parsed.needsUpdate),
      message: parts.length > 0 ? parts.join("；") : "当前没有待处理的 Wiki 冲突",
    };
  } catch (err) {
    return {
      ok: false,
      resolved: [],
      forceRegenerate: [],
      manualRequired: [],
      needsUpdate: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
