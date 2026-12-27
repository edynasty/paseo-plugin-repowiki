import type { ChildProcess } from "node:child_process";
import * as crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  execCommand,
  spawnProcess,
  terminateProcess,
} from "@getpaseo/plugin/server";
import {
  PASEO_PROVIDER_TO_RWIKI,
  repowikiSettingsSchema,
  type RepoWikiSettingsValues,
} from "../shared/settings";
import type { WikiAction, WikiJobSnapshot, WikiRelatedEntry } from "../shared/rpc";
import { resolveAntigravityAccountEnv } from "./agy-accounts";

export interface ResolvedBinary {
  available: boolean;
  path: string;
  version: string;
}

export interface ActiveJobRecord {
  snapshot: WikiJobSnapshot;
  child: ChildProcess | null;
  redactions: string[];
  effectiveRoot?: string;
  language?: string;
  only?: string;
}

export interface StartActionInput {
  rootPath: string;
  effectiveRoot?: string;
  jobKey?: string;
  action: WikiAction;
  language?: string;
  privateMode?: boolean;
  createMissing?: boolean;
  dryRun?: boolean;
  only?: string;
  replanCatalog?: boolean;
  evolveCatalog?: boolean;
  autoGenerate?: boolean;
  customPrompt?: string;
}

interface QueuedActionItem {
  settings: RepoWikiSettingsValues;
  input: StartActionInput;
  only: string;
}

export interface WikiJobManagerOptions {
  executeAction?: (ctx: {
    settings: RepoWikiSettingsValues;
    input: StartActionInput;
    onComplete: (finalSnapshot: WikiJobSnapshot) => void;
  }) => Promise<{ snapshot: WikiJobSnapshot; child: ChildProcess | null }>;
}

const MAX_OUTPUT_CHARS = 24_000;

export function getDefaultSettings(): RepoWikiSettingsValues {
  return repowikiSettingsSchema.parse({});
}

function isWindows(): boolean {
  return process.platform === "win32";
}

export function buildAugmentedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const sep = isWindows() ? ";" : ":";
  const pathKey = isWindows()
    ? Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path"
    : "PATH";
  const current = env[pathKey] ?? "";
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const candidates = isWindows()
    ? [path.join(localAppData, "rwiki"), path.join(home, "go", "bin")]
    : [
        path.join(home, ".local", "bin"),
        path.join(home, "go", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ];
  const parts = current ? current.split(sep) : [];
  for (const dir of candidates) {
    if (dir && !parts.includes(dir)) {
      parts.push(dir);
    }
  }
  env[pathKey] = parts.join(sep);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      env[k] = v;
    }
  }
  return env;
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    if (!isWindows()) {
      await fs.access(filePath, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

const BINARY_CACHE_TTL_MS = 30_000;
const resolvedBinaryCache = new Map<
  string,
  { value: ResolvedBinary; expiresAt: number }
>();

export function invalidateRwikiBinaryCache(): void {
  resolvedBinaryCache.clear();
}

export async function resolveRwikiBinary(
  overridePath?: string,
  options?: { bypassCache?: boolean },
): Promise<ResolvedBinary> {
  const trimmedOverride = (overridePath ?? "").trim();
  const cacheKey = trimmedOverride || "__auto__";
  if (!options?.bypassCache) {
    const cached = resolvedBinaryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }
  const binName = isWindows() ? "rwiki.exe" : "rwiki";
  const home = os.homedir();

  const candidatePaths: string[] = [];
  if (trimmedOverride) {
    candidatePaths.push(trimmedOverride);
  } else {
    const env = buildAugmentedEnv();
    const pathVal =
      env[
        isWindows()
          ? Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path"
          : "PATH"
      ] ?? "";
    const sep = isWindows() ? ";" : ":";
    for (const dir of pathVal.split(sep)) {
      if (dir) {
        candidatePaths.push(path.join(dir, binName));
      }
    }
    if (isWindows()) {
      const localAppData =
        process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
      candidatePaths.push(
        path.join(localAppData, "rwiki", binName),
        path.join(home, "go", "bin", binName),
      );
    } else {
      candidatePaths.push(
        path.join(home, ".local", "bin", binName),
        path.join(home, "go", "bin", binName),
        "/opt/homebrew/bin/rwiki",
        "/usr/local/bin/rwiki",
      );
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidatePaths) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (!(await isExecutableFile(candidate))) continue;
    try {
      const { stdout } = await execCommand(candidate, ["version"], {
        env: buildAugmentedEnv(),
        timeout: 5_000,
      });
      const versionLine = stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
      const found: ResolvedBinary = {
        available: true,
        path: candidate,
        version: versionLine || "rwiki",
      };
      resolvedBinaryCache.set(cacheKey, {
        value: found,
        expiresAt: Date.now() + BINARY_CACHE_TTL_MS,
      });
      return found;
    } catch {
      // Try next candidate
    }
  }

  const missing: ResolvedBinary = {
    available: false,
    path: trimmedOverride || binName,
    version: "",
  };
  resolvedBinaryCache.set(cacheKey, {
    value: missing,
    expiresAt: Date.now() + 5_000,
  });
  return missing;
}

export async function execRwiki(
  binPath: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    allowNonZero?: boolean;
  } = {},
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const result = await execCommand(binPath, args, {
      cwd: options.cwd,
      env: options.env ?? buildAugmentedEnv(),
      timeout: options.timeoutMs ?? 20_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    const stdout = typeof e.stdout === "string" ? e.stdout : "";
    const stderr = typeof e.stderr === "string" ? e.stderr : e.message ?? String(err);
    const exitCode = typeof e.code === "number" ? e.code : 1;
    if (options.allowNonZero) {
      return { stdout, stderr, exitCode };
    }
    throw new Error(stderr.trim() || stdout.trim() || `rwiki failed (exit ${exitCode})`);
  }
}

export function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // rwiki sometimes prints a warning before JSON; attempt to parse from first '{' or '['
    const objIdx = trimmed.indexOf("{");
    const arrIdx = trimmed.indexOf("[");
    const start =
      objIdx === -1
        ? arrIdx
        : arrIdx === -1
          ? objIdx
          : Math.min(objIdx, arrIdx);
    if (start > 0) {
      try {
        return JSON.parse(trimmed.slice(start)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

const DENIED_API_KEY_ENV_PREFIXES = [
  "LD_",
  "DYLD_",
  "GIT_",
  "NODE_",
  "NPM_",
  "RWIKI_PLUGIN_",
];

const DENIED_API_KEY_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "ENV",
  "BASH_ENV",
  "IFS",
  "TMPDIR",
  "TEMP",
  "TMP",
  "PWD",
  "OLDPWD",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "LOCALAPPDATA",
  "APPDATA",
  "USERPROFILE",
  "COMSPEC",
  "PATHEXT",
]);

export function isValidEnvName(name: string): boolean {
  const trimmed = name.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return false;
  const upper = trimmed.toUpperCase();
  if (DENIED_API_KEY_ENV_EXACT.has(upper)) return false;
  for (const prefix of DENIED_API_KEY_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return false;
  }
  return true;
}

function sanitizeProfileName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, "-");
  return cleaned || "paseo-default";
}

function yamlString(val: string): string {
  return JSON.stringify(val);
}

const VALID_RWIKI_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

function normalizeRwikiEffort(raw: string): string {
  const v = raw.trim().toLowerCase();
  return VALID_RWIKI_EFFORTS.has(v) ? v : "";
}

export function resolveEffectiveAgentProfile(settings: RepoWikiSettingsValues): {
  preset: string;
  model: string;
  profile: string;
  reasoningEffort: string;
} | null {
  if (settings.executorMode === "paseo") {
    const providerKey = settings.paseoProvider.trim().toLowerCase();
    const mapping = PASEO_PROVIDER_TO_RWIKI[providerKey];
    if (!mapping) {
      return null;
    }
    return {
      preset: mapping.rwikiPreset,
      model: mapping.supportsModel ? settings.paseoModel.trim() : "",
      profile: "",
      reasoningEffort: mapping.supportsReasoning
        ? normalizeRwikiEffort(settings.paseoReasoningEffort)
        : "",
    };
  }
  if (settings.executorMode === "agent") {
    const mapping = PASEO_PROVIDER_TO_RWIKI[settings.agentPreset];
    return {
      preset: settings.agentPreset || "codex",
      model: mapping?.supportsModel !== false ? settings.agentModel.trim() : "",
      profile:
        settings.agentPreset === "codex" || settings.agentPreset === "omp"
          ? settings.agentProfile.trim()
          : "",
      reasoningEffort:
        mapping?.supportsReasoning !== false
          ? normalizeRwikiEffort(settings.agentReasoningEffort)
          : "",
    };
  }
  return null;
}

export function buildRwikiConfigYaml(
  settings: RepoWikiSettingsValues,
  extraAgentEnv?: Record<string, string>,
): string {
  const profileName = sanitizeProfileName(settings.profileName);
  const lines: string[] = [
    "# Managed by Paseo RepoWiki plugin (API keys are never written to this file).",
    "version: 1",
  ];

  if (settings.executorMode === "api") {
    lines.push(`default_executor: ${yamlString(profileName)}`);
    lines.push("executors:");
    lines.push(`  ${profileName}:`);
    lines.push('    type: "api"');
    lines.push(`    protocol: ${yamlString(settings.protocol || "openai-chat")}`);
    if (settings.baseUrl.trim()) {
      lines.push(`    base_url: ${yamlString(settings.baseUrl.trim())}`);
    }
    if (settings.model.trim()) {
      lines.push(`    model: ${yamlString(settings.model.trim())}`);
    }
    const keyEnv = settings.apiKeyEnv.trim();
    if (keyEnv && isValidEnvName(keyEnv)) {
      lines.push(`    api_key_env: ${yamlString(keyEnv)}`);
    }
    if (settings.contextTokens > 0) {
      lines.push(`    context_tokens: ${settings.contextTokens}`);
    }
    if (settings.maxReadLines > 0) {
      lines.push(`    max_read_lines: ${settings.maxReadLines}`);
    }
    if (settings.maxToolBytes > 0) {
      lines.push(`    max_tool_bytes: ${settings.maxToolBytes}`);
    }
    if (settings.maxOutputTokens > 0) {
      lines.push(`    max_output_tokens: ${settings.maxOutputTokens}`);
    }
    if (settings.reasoningEffort) {
      lines.push(`    reasoning_effort: ${yamlString(settings.reasoningEffort)}`);
    }
    if (settings.timeoutSeconds > 0) {
      lines.push(`    timeout_seconds: ${settings.timeoutSeconds}`);
    }
  } else if (settings.executorMode === "agent" || settings.executorMode === "paseo") {
    const agent = resolveEffectiveAgentProfile(settings);
    if (!agent) {
      throw new Error(
        `Paseo Provider "${settings.paseoProvider}" 暂不支持映射为 rwiki 内置执行器（支持 codex / omp / antigravity / claude / opencode / cursor，或切换 Direct API 模式）。`,
      );
    }
    lines.push(`default_executor: ${yamlString(profileName)}`);
    lines.push("executors:");
    lines.push(`  ${profileName}:`);
    lines.push('    type: "agent"');
    lines.push(`    preset: ${yamlString(agent.preset)}`);
    if (agent.model) {
      lines.push(`    model: ${yamlString(agent.model)}`);
    }
    if (agent.profile) {
      lines.push(`    profile: ${yamlString(agent.profile)}`);
    }
    if (agent.reasoningEffort) {
      lines.push(`    reasoning_effort: ${yamlString(agent.reasoningEffort)}`);
    }
    const envEntries = Object.entries(extraAgentEnv ?? {}).filter(
      ([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && v.length > 0,
    );
    if (envEntries.length > 0) {
      lines.push("    env:");
      for (const [k, v] of envEntries) {
        lines.push(`      ${k}: ${yamlString(v)}`);
      }
    }
    if (settings.contextTokens > 0) {
      lines.push(`    context_tokens: ${settings.contextTokens}`);
    }
    if (settings.maxReadLines > 0) {
      lines.push(`    max_read_lines: ${settings.maxReadLines}`);
    }
    if (settings.maxToolBytes > 0) {
      lines.push(`    max_tool_bytes: ${settings.maxToolBytes}`);
    }
    if (settings.timeoutSeconds > 0) {
      lines.push(`    timeout_seconds: ${settings.timeoutSeconds}`);
    }
  }

  if (settings.concurrency > 0) {
    lines.push(`concurrency: ${settings.concurrency}`);
  }
  const effectiveMaxTokens =
    settings.maxTokens !== 0
      ? settings.maxTokens
      : settings.executorMode === "paseo" || settings.executorMode === "agent"
        ? -1
        : 0;
  if (settings.maxRequests !== 0 || effectiveMaxTokens !== 0) {
    lines.push("budget:");
    if (settings.maxRequests !== 0) {
      lines.push(`  max_requests: ${settings.maxRequests}`);
    }
    if (effectiveMaxTokens !== 0) {
      lines.push(`  max_tokens: ${effectiveMaxTokens}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

export async function getRwikiConfigPath(binPath: string): Promise<string> {
  const { stdout } = await execRwiki(binPath, ["config", "path"], {
    timeoutMs: 5_000,
  });
  return stdout.trim();
}

const PASEO_MANAGED_CONFIG_HEADER = "# Managed by Paseo RepoWiki plugin";

export function isPaseoManagedRwikiConfig(content: string | null): boolean {
  if (content === null) return true;
  return content.trimStart().startsWith(PASEO_MANAGED_CONFIG_HEADER);
}

let configSyncChain: Promise<unknown> = Promise.resolve();

export function syncSettingsToRwikiConfig(
  settings: RepoWikiSettingsValues,
): Promise<{ ok: boolean; configPath: string; message: string }> {
  const next = configSyncChain
    .catch(() => undefined)
    .then(() => syncSettingsToRwikiConfigInternal(settings));
  configSyncChain = next;
  return next;
}

/**
 * Safely reconciles `~/.config/rwiki/config.yaml` on plugin startup when the file
 * is missing or already managed by Paseo RepoWiki plugin (never silently overwrites
 * a user-authored custom `config.yaml`).
 */
export async function syncManagedRwikiConfigIfNeeded(
  settings: RepoWikiSettingsValues,
): Promise<{ ok: boolean; synced: boolean; configPath: string; message: string }> {
  if (!settings.syncToRwikiConfig || settings.executorMode === "rwiki-config") {
    return { ok: true, synced: false, configPath: "", message: "sync skipped" };
  }
  const bin = await resolveRwikiBinary(settings.rwikiPath);
  if (!bin.available) {
    return { ok: false, synced: false, configPath: "", message: "rwiki not found" };
  }
  const configPath = await getRwikiConfigPath(bin.path);
  if (!configPath) {
    return { ok: false, synced: false, configPath: "", message: "no config path" };
  }
  let existing: string | null = null;
  try {
    const st = await fs.lstat(configPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: true, synced: false, configPath, message: "non-regular file skipped" };
    }
    existing = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      return { ok: false, synced: false, configPath, message: "cannot read config" };
    }
  }
  if (!isPaseoManagedRwikiConfig(existing)) {
    return {
      ok: true,
      synced: false,
      configPath,
      message: "preserving user-authored rwiki config.yaml",
    };
  }
  const res = await syncSettingsToRwikiConfig(settings);
  return { ...res, synced: res.ok };
}

async function syncSettingsToRwikiConfigInternal(
  settings: RepoWikiSettingsValues,
): Promise<{ ok: boolean; configPath: string; message: string }> {
  if (settings.executorMode === "rwiki-config") {
    const bin = await resolveRwikiBinary(settings.rwikiPath);
    const configPath = bin.available ? await getRwikiConfigPath(bin.path) : "";
    return {
      ok: true,
      configPath,
      message: "Using existing rwiki config.yaml (sync skipped).",
    };
  }

  const bin = await resolveRwikiBinary(settings.rwikiPath);
  if (!bin.available) {
    return {
      ok: false,
      configPath: "",
      message: `rwiki binary not found at "${bin.path}". Install rwiki or set its path in Settings.`,
    };
  }

  const configPath = await getRwikiConfigPath(bin.path);
  if (!configPath) {
    return {
      ok: false,
      configPath: "",
      message: "Could not resolve rwiki config path.",
    };
  }

  let yamlText: string;
  try {
    let extraAgentEnv: Record<string, string> | undefined;
    const effectiveAgent = resolveEffectiveAgentProfile(settings);
    if (effectiveAgent?.preset === "agy") {
      extraAgentEnv = await resolveAntigravityAccountEnv(settings.agyAccount);
    }
    yamlText = buildRwikiConfigYaml(settings, extraAgentEnv);
  } catch (err) {
    return {
      ok: false,
      configPath,
      message: err instanceof Error ? err.message : String(err),
    };
  }
  const configDir = path.dirname(configPath);
  try {
    const dirStat = await fs.lstat(configDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return {
        ok: false,
        configPath,
        message: `Refusing to write rwiki config through symlinked or non-directory parent: ${configDir}`,
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      return {
        ok: false,
        configPath,
        message: `Cannot inspect rwiki config directory: ${configDir}`,
      };
    }
  }

  let previousContent: string | null = null;
  try {
    const cfgStat = await fs.lstat(configPath);
    if (cfgStat.isSymbolicLink() || !cfgStat.isFile()) {
      return {
        ok: false,
        configPath,
        message: `Refusing to overwrite symlinked or non-regular rwiki config: ${configPath}`,
      };
    }
    previousContent = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      previousContent = null;
    } else {
      return {
        ok: false,
        configPath,
        message: `Cannot inspect rwiki config file: ${configPath}`,
      };
    }
  }

  await fs.mkdir(configDir, { recursive: true });
  const tmpPath = `${configPath}.paseo-tmp-${process.pid}-${Date.now()}-${crypto.randomUUID()}`;
  await fs.writeFile(tmpPath, yamlText, { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmpPath, configPath);

  // Validate immediately with rwiki config show --json; rollback if invalid.
  const check = await execRwiki(bin.path, ["--json", "config", "show"], {
    timeoutMs: 8_000,
    allowNonZero: true,
  });
  if (check.exitCode !== 0) {
    try {
      if (previousContent !== null) {
        const rbTmp = `${configPath}.paseo-rb-${process.pid}-${Date.now()}-${crypto.randomUUID()}`;
        await fs.writeFile(rbTmp, previousContent, {
          encoding: "utf8",
          mode: 0o600,
        });
        await fs.rename(rbTmp, configPath);
      } else {
        await fs.unlink(configPath);
      }
    } catch {
      // ignore rollback errors
    }
    return {
      ok: false,
      configPath,
      message: `rwiki rejected generated config: ${(check.stderr || check.stdout).trim()}`,
    };
  }

  return {
    ok: true,
    configPath,
    message: `Synced profile "${sanitizeProfileName(settings.profileName)}" to ${configPath}`,
  };
}

export class WikiJobManager {
  private readonly jobs = new Map<string, ActiveJobRecord>();
  private readonly queues = new Map<string, QueuedActionItem[]>();
  private readonly lastCompletedAt = new Map<string, string>();
  private readonly drainingKeys = new Set<string>();
  private readonly customExecutor?: WikiJobManagerOptions["executeAction"];
  private onJobSucceeded?: (info: {
    rootPath: string;
    effectiveRoot: string;
    action: WikiAction;
    language: string;
  }) => void | Promise<void>;

  constructor(options?: WikiJobManagerOptions) {
    this.customExecutor = options?.executeAction;
  }

  setOnJobSucceeded(
    cb: (info: {
      rootPath: string;
      effectiveRoot: string;
      action: WikiAction;
      language: string;
    }) => void | Promise<void>,
  ) {
    this.onJobSucceeded = cb;
  }

  getJob(rootPath: string): WikiJobSnapshot | null {
    const snap = this.jobs.get(rootPath)?.snapshot ?? null;
    if (!snap) return null;
    const queuedEntries = this.getQueuedEntries(rootPath);
    return queuedEntries.length > 0 ? { ...snap, queuedEntries } : snap;
  }

  getQueuedEntries(jobKey: string): string[] {
    return (this.queues.get(jobKey) ?? []).map((item) => item.only);
  }

  getLastCompletedAt(jobKey: string): string | null {
    return this.lastCompletedAt.get(jobKey) ?? null;
  }

  getActiveJobsForRoot(rootPath: string): Array<{
    key: string;
    language: string;
    effectiveRoot: string;
    snapshot: WikiJobSnapshot;
  }> {
    const out: Array<{
      key: string;
      language: string;
      effectiveRoot: string;
      snapshot: WikiJobSnapshot;
    }> = [];
    for (const [key, rec] of this.jobs.entries()) {
      if (rec.snapshot.rootPath === rootPath && rec.snapshot.status === "running") {
        out.push({
          key,
          language: rec.language || "",
          effectiveRoot: rec.effectiveRoot || rootPath,
          snapshot: rec.snapshot,
        });
      }
    }
    return out;
  }

  async cancelJob(rootPath: string): Promise<boolean> {
    const hadQueued = (this.queues.get(rootPath)?.length ?? 0) > 0;
    this.queues.delete(rootPath);
    const rec = this.jobs.get(rootPath);
    if (!rec || rec.snapshot.status !== "running") {
      return hadQueued;
    }
    rec.snapshot = {
      ...rec.snapshot,
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      summary: "Cancelled by user",
    };
    const child = rec.child;
    rec.child = null;
    if (child) {
      try {
        child.kill("SIGINT");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1_200);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      } catch {
        // fall through to terminateProcess
      }
      await terminateProcess(child);
    }
    return true;
  }

  async shutdownAll(): Promise<void> {
    this.queues.clear();
    const active = [...this.jobs.values()].filter(
      (r) => r.snapshot.status === "running" && r.child,
    );
    await Promise.all(
      active.map(async (r) => {
        if (r.child) {
          await terminateProcess(r.child);
          r.child = null;
        }
      }),
    );
  }

  private async drainQueue(key: string): Promise<void> {
    if (this.drainingKeys.has(key)) return;
    this.drainingKeys.add(key);
    try {
      while (true) {
        const current = this.jobs.get(key);
        if (current && current.snapshot.status === "running") {
          return;
        }
        const queue = this.queues.get(key);
        if (!queue || queue.length === 0) {
          this.queues.delete(key);
          return;
        }
        const next = queue.shift()!;
        if (queue.length === 0) {
          this.queues.delete(key);
        }
        try {
          const snap = await this.startAction(next.settings, next.input);
          if (snap.status === "running") {
            return;
          }
          this.lastCompletedAt.set(
            key,
            snap.finishedAt ?? new Date().toISOString(),
          );
        } catch (err) {
          console.error(
            `[paseo-plugin-repowiki] queued action "${next.only}" failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          this.lastCompletedAt.set(key, new Date().toISOString());
        }
      }
    } finally {
      this.drainingKeys.delete(key);
    }
  }

  async startAction(
    settings: RepoWikiSettingsValues,
    input: StartActionInput,
  ): Promise<WikiJobSnapshot> {
    const key = input.jobKey || input.rootPath;
    const workRoot = input.effectiveRoot || input.rootPath;
    const trimmedOnly = input.only?.trim() || "";
    const existing = this.jobs.get(key);
    if (existing && existing.snapshot.status === "running") {
      if (
        trimmedOnly &&
        !input.dryRun &&
        (input.action === "generate" || input.action === "update")
      ) {
        if (existing.only === trimmedOnly) {
          return {
            ...existing.snapshot,
            only: existing.only,
            alreadyRunning: true,
            queuedEntries: this.getQueuedEntries(key),
          };
        }
        const queue = this.queues.get(key) ?? [];
        const existingIdx = queue.findIndex((q) => q.only === trimmedOnly);
        if (existingIdx >= 0) {
          return {
            ...existing.snapshot,
            queued: true,
            alreadyQueued: true,
            queuePosition: existingIdx + 1,
            queuedEntries: queue.map((q) => q.only),
          };
        }
        queue.push({
          settings,
          input: { ...input, only: trimmedOnly },
          only: trimmedOnly,
        });
        this.queues.set(key, queue);
        return {
          ...existing.snapshot,
          queued: true,
          alreadyQueued: false,
          queuePosition: queue.length,
          queuedEntries: queue.map((q) => q.only),
        };
      }
      return {
        ...existing.snapshot,
        queuedEntries: this.getQueuedEntries(key),
      };
    }

    // Synchronously reserve the running slot before any async preflight so rapid
    // clicks enqueue cleanly instead of racing past the running check.
    const startedAt = new Date().toISOString();
    const jobId = `wiki-${input.action}-${Date.now()}`;
    const record: ActiveJobRecord = {
      snapshot: {
        jobId,
        rootPath: input.rootPath,
        action: input.action,
        only: trimmedOnly || undefined,
        status: "running",
        startedAt,
        finishedAt: null,
        exitCode: null,
        summary: trimmedOnly
          ? `Running rwiki ${input.action} (${trimmedOnly})...`
          : `Running rwiki ${input.action}...`,
        outputTail: "",
      },
      child: null,
      redactions: [],
      effectiveRoot: workRoot,
      language: input.language || "",
      only: trimmedOnly || undefined,
    };
    this.jobs.set(key, record);

    const isCancelled = (): boolean => record.snapshot.status === "cancelled";

    const failSync = (
      exitCode: number,
      summary: string,
      outputTail: string,
      idPrefix: string,
    ): WikiJobSnapshot => {
      const finishedAt = new Date().toISOString();
      record.snapshot = {
        ...record.snapshot,
        jobId: `${idPrefix}-${Date.now()}`,
        status: "failed",
        finishedAt,
        exitCode,
        summary,
        outputTail,
      };
      record.child = null;
      this.lastCompletedAt.set(key, finishedAt);
      if (!this.drainingKeys.has(key)) {
        void this.drainQueue(key);
      }
      return record.snapshot;
    };

    if (this.customExecutor) {
      const result = await this.customExecutor({
        settings,
        input: { ...input, only: trimmedOnly || undefined },
        onComplete: (finalSnapshot) => {
          record.child = null;
          if (record.snapshot.status === "cancelled") {
            return;
          }
          const finishedAt = finalSnapshot.finishedAt ?? new Date().toISOString();
          record.snapshot = {
            ...finalSnapshot,
            only: finalSnapshot.only ?? (trimmedOnly || undefined),
            finishedAt,
          };
          this.lastCompletedAt.set(key, finishedAt);
          if (record.snapshot.status === "succeeded" && this.onJobSucceeded) {
            void Promise.resolve(
              this.onJobSucceeded({
                rootPath: input.rootPath,
                effectiveRoot: workRoot,
                action: input.action,
                language: input.language || "",
              }),
            ).catch(() => {});
          }
          void this.drainQueue(key);
        },
      });
      if (isCancelled()) {
        return record.snapshot;
      }
      record.snapshot = {
        ...result.snapshot,
        only: result.snapshot.only ?? (trimmedOnly || undefined),
      };
      record.child = result.child;
      if (record.snapshot.status !== "running") {
        this.lastCompletedAt.set(
          key,
          record.snapshot.finishedAt ?? new Date().toISOString(),
        );
        if (!this.drainingKeys.has(key)) {
          void this.drainQueue(key);
        }
      }
      return record.snapshot;
    }

    const bin = await resolveRwikiBinary(settings.rwikiPath);
    if (isCancelled()) {
      return record.snapshot;
    }
    if (!bin.available) {
      return failSync(
        127,
        `rwiki binary not found (${bin.path})`,
        "Install rwiki from verified GitHub Releases in Settings > Plugins > RepoWiki (or set the rwiki path manually).",
        "err",
      );
    }

    // Build args & secret-safe env
    const args: string[] = ["-C", workRoot];
    const extraEnv: Record<string, string> = {};
    const redactions: string[] = [];
    record.redactions = redactions;
    let tempPromptFile: string | null = null;
    const cleanupTempPrompt = () => {
      if (!tempPromptFile) return;
      const toRemove = tempPromptFile;
      tempPromptFile = null;
      void fs.rm(toRemove, { force: true }).catch(() => {});
    };

    if (input.action === "init") {
      args.push("init", "--language", input.language || settings.defaultLanguage || "zh-CN");
      if (input.privateMode) {
        args.push("--private");
      }
    } else if (input.action === "verify") {
      args.push("--json", "verify");
    } else {
      // generate or update
      if (settings.syncToRwikiConfig && settings.executorMode !== "rwiki-config") {
        const synced = await syncSettingsToRwikiConfig(settings);
        if (isCancelled()) {
          return record.snapshot;
        }
        if (!synced.ok) {
          return failSync(2, synced.message, synced.message, "cfg");
        }
      }

      // Full regenerate (`generate` + `replanCatalog` without `--only`/`--dry-run`):
      // clean this language's `.rwiki/knowledge` directory so stale docs from prior
      // runs are removed while keeping `.rwiki/config.yaml` and the other language intact.
      if (
        input.action === "generate" &&
        input.replanCatalog &&
        !input.dryRun &&
        !input.only?.trim()
      ) {
        const rwikiDir = path.join(workRoot, ".rwiki");
        let rwikiExists = false;
        try {
          const stat = await fs.lstat(rwikiDir);
          if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new Error(
              `Refusing to regenerate: .rwiki is a symbolic link or not a directory (${rwikiDir})`,
            );
          }
          rwikiExists = true;
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
            throw err;
          }
        }

        if (rwikiExists) {
          const realWorkRoot = await fs.realpath(workRoot);
          const realRwikiDir = await fs.realpath(rwikiDir);
          const relRwiki = path.relative(realWorkRoot, realRwikiDir);
          if (!relRwiki || relRwiki.startsWith("..") || path.isAbsolute(relRwiki)) {
            throw new Error(
              `Refusing to regenerate: .rwiki resolves outside workspace (${realRwikiDir})`,
            );
          }

          const knowledgeDir = path.join(realRwikiDir, "knowledge");
          try {
            const kStat = await fs.lstat(knowledgeDir);
            if (kStat.isSymbolicLink()) {
              throw new Error(
                `Refusing to regenerate: .rwiki/knowledge is a symbolic link (${knowledgeDir})`,
              );
            }
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              throw err;
            }
          }

          const txnDir = path.join(realRwikiDir, ".txn");
          try {
            const tStat = await fs.lstat(txnDir);
            if (tStat.isSymbolicLink()) {
              throw new Error(
                `Refusing to regenerate: .rwiki/.txn is a symbolic link (${txnDir})`,
              );
            }
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              throw err;
            }
          }

          await fs.rm(knowledgeDir, { recursive: true, force: true });
          await fs.mkdir(knowledgeDir, { recursive: true });
          await fs.writeFile(path.join(knowledgeDir, ".gitkeep"), "", "utf8");
          await fs.rm(txnDir, { recursive: true, force: true });
        }
      }

      let useProgressiveCatalog = true;
      if (
        trimmedOnly &&
        !input.dryRun &&
        (input.action === "generate" || input.action === "update")
      ) {
        const inspection = await inspectRwikiCatalogAndPlan(bin.path, workRoot, {
          onlyId: trimmedOnly,
        });
        if (isCancelled()) {
          return record.snapshot;
        }
        if (inspection.inspected) {
          const hasProgressiveCatalog =
            Boolean(inspection.catalogOrder) &&
            Object.keys(inspection.catalogOrder!).length > 0;
          const inCatalog = Boolean(
            inspection.catalogOrder &&
              Object.prototype.hasOwnProperty.call(
                inspection.catalogOrder,
                trimmedOnly,
              ),
          );
          const existingEntries =
            hasProgressiveCatalog && !inCatalog
              ? await scanKnowledgeEntryMeta(workRoot)
              : undefined;
          if (isCancelled()) {
            return record.snapshot;
          }
          const strategy = decideSingleEntryPlanStrategy({
            onlyId: trimmedOnly,
            action: input.action,
            createMissing: Boolean(input.createMissing),
            catalogOrder: inspection.catalogOrder,
            planTasks: inspection.planTasks,
            planModules: inspection.planModules,
            existingEntries,
            existsOnDisk: inspection.existsOnDisk,
          });
          if (strategy.mode === "progressive") {
            useProgressiveCatalog = true;
          } else if (strategy.mode === "baseline") {
            useProgressiveCatalog = false;
          } else {
            return failSync(0, strategy.message, strategy.message, "noop");
          }
        }
      }

      args.push(input.action, "--output", "plain", "--overview-first");
      if (useProgressiveCatalog) {
        args.push("--progressive-catalog", "--catalog-depth", "3");
      }
      if (input.replanCatalog) {
        args.push("--replan-catalog");
      }
      if (input.evolveCatalog) {
        args.push("--evolve-catalog");
      }
      if (input.action === "update" && input.createMissing) {
        args.push("--create");
      }
      if (input.dryRun) {
        args.push("--dry-run");
      }
      if (trimmedOnly) {
        args.push("--only", trimmedOnly);
      }
      if (settings.concurrency > 0) {
        args.push("--concurrency", String(settings.concurrency));
      }
      if (settings.contextTokens > 0) {
        args.push("--context-tokens", String(settings.contextTokens));
      }
      if (settings.maxReadLines > 0) {
        args.push("--max-read-lines", String(settings.maxReadLines));
      }
      if (settings.maxToolBytes > 0) {
        args.push("--max-tool-bytes", String(settings.maxToolBytes));
      }
      if (settings.maxRequests !== 0) {
        args.push("--max-requests", String(settings.maxRequests));
      }
      if (settings.maxTokens !== 0) {
        args.push("--max-tokens", String(settings.maxTokens));
      } else if (
        settings.executorMode === "paseo" ||
        settings.executorMode === "agent"
      ) {
        // External coding agents report total input including cached tokens; avoid
        // prematurely aborting full-repo runs at rwiki's 3M total-token ceiling.
        args.push("--max-tokens", "-1");
      }

      const profileName = sanitizeProfileName(settings.profileName);
      if (settings.executorMode === "api") {
        if (settings.syncToRwikiConfig) {
          args.push("--executor", profileName);
        } else {
          args.push("--executor", "model");
          if (settings.baseUrl.trim()) extraEnv.RWIKI_LLM_BASE_URL = settings.baseUrl.trim();
          if (settings.model.trim()) extraEnv.RWIKI_LLM_MODEL = settings.model.trim();
          if (settings.protocol) extraEnv.RWIKI_LLM_PROTOCOL = settings.protocol;
          if (settings.reasoningEffort) {
            extraEnv.RWIKI_LLM_REASONING_EFFORT = settings.reasoningEffort;
          }
        }
        if (settings.apiKey.trim()) {
          const secret = settings.apiKey.trim();
          redactions.push(secret);
          extraEnv.RWIKI_LLM_API_KEY = secret;
          const envName = settings.apiKeyEnv.trim();
          if (envName && isValidEnvName(envName)) {
            extraEnv[envName] = secret;
          }
        }
      } else if (
        settings.executorMode === "agent" ||
        settings.executorMode === "paseo"
      ) {
        const agent = resolveEffectiveAgentProfile(settings);
        if (!agent) {
          return failSync(
            2,
            `Paseo Provider "${settings.paseoProvider}" 不支持映射为 rwiki 执行器`,
            "请在 Provider 设置中选择 codex / omp / antigravity / claude / opencode / cursor，或切换到 Direct API 模式。",
            "cfg",
          );
        }

        let agyAccountEnv: Record<string, string> = {};
        if (agent.preset === "agy") {
          try {
            agyAccountEnv = await resolveAntigravityAccountEnv(settings.agyAccount);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return failSync(2, msg, msg, "cfg");
          }
          if (isCancelled()) {
            return record.snapshot;
          }
        }

        if (settings.syncToRwikiConfig) {
          if (agent.preset === "agy") {
            const syncRes = await syncSettingsToRwikiConfig(settings);
            if (isCancelled()) {
              return record.snapshot;
            }
            if (!syncRes.ok) {
              return failSync(2, syncRes.message, syncRes.message, "cfg");
            }
          }
          args.push("--executor", profileName);
        } else {
          args.push("--executor", `agent:${agent.preset}`);
          if (agent.model) {
            args.push("--model", agent.model);
          }
          if (agent.reasoningEffort) {
            args.push("--reasoning-effort", agent.reasoningEffort);
          }
          Object.assign(extraEnv, agyAccountEnv);
        }
      }
      if (
        (input.action === "generate" || input.action === "update") &&
        input.customPrompt?.trim()
      ) {
        tempPromptFile = path.join(
          os.tmpdir(),
          `rwiki-prompt-${process.pid}-${crypto.randomUUID()}.txt`,
        );
        await fs.writeFile(tempPromptFile, input.customPrompt.trim(), {
          encoding: "utf8",
          mode: 0o600,
        });
        args.push("--prompt-file", tempPromptFile);
      }
    }

    if (isCancelled()) {
      cleanupTempPrompt();
      return record.snapshot;
    }

    const child = (() => {
      try {
        return spawnProcess(bin.path, args, {
          cwd: workRoot,
          env: buildAugmentedEnv(extraEnv),
          stdio: "pipe",
        });
      } catch (err) {
        cleanupTempPrompt();
        const msg = err instanceof Error ? err.message : String(err);
        failSync(1, msg, msg, "err");
        throw err;
      }
    })();
    record.child = child;

    const appendOutput = (chunk: Buffer | string) => {
      const text = redactSecrets(chunk.toString(), record.redactions);
      const combined = record.snapshot.outputTail + text;
      record.snapshot = {
        ...record.snapshot,
        outputTail:
          combined.length > MAX_OUTPUT_CHARS
            ? combined.slice(combined.length - MAX_OUTPUT_CHARS)
            : combined,
      };
    };

    child.stdout.on("data", appendOutput);
    child.stderr.on("data", appendOutput);

    child.on("error", (err) => {
      cleanupTempPrompt();
      const safeMsg = redactSecrets(err.message, record.redactions);
      appendOutput(`\n[process error] ${safeMsg}\n`);
      const wasRunning = record.snapshot.status === "running";
      if (wasRunning) {
        const finishedAt = new Date().toISOString();
        record.snapshot = {
          ...record.snapshot,
          status: "failed",
          finishedAt,
          exitCode: 1,
          summary: safeMsg,
        };
        this.lastCompletedAt.set(key, finishedAt);
      }
      record.child = null;
      if (wasRunning) {
        void this.drainQueue(key);
      }
    });

    child.on("close", (code) => {
      cleanupTempPrompt();
      record.child = null;
      if (record.snapshot.status === "cancelled") {
        return;
      }
      const exitCode = code ?? 1;
      const onlyTarget = trimmedOnly;
      const isSingleEntryNoop =
        exitCode === 0 &&
        Boolean(onlyTarget) &&
        isRwikiNoopOutput(record.snapshot.outputTail);
      const ok = exitCode === 0 && !isSingleEntryNoop;
      const finishedAt = new Date().toISOString();
      record.snapshot = {
        ...record.snapshot,
        status: ok ? "succeeded" : "failed",
        finishedAt,
        exitCode,
        summary: isSingleEntryNoop
          ? `条目「${onlyTarget}」未匹配到待执行任务（可能已被其他章节覆盖或已是最新）`
          : ok
            ? `rwiki ${input.action} completed`
            : summarizeRwikiFailure(record.snapshot.outputTail, input.action, exitCode),
      };
      this.lastCompletedAt.set(key, finishedAt);
      if (ok && this.onJobSucceeded) {
        void Promise.resolve(
          this.onJobSucceeded({
            rootPath: input.rootPath,
            effectiveRoot: workRoot,
            action: input.action,
            language: input.language || "",
          }),
        ).catch((err) => {
          console.error(
            `[paseo-plugin-repowiki] post-job hook error: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
      void this.drainQueue(key);
    });

    // For fast commands (init, verify), await completion up to 15s for instant UI feedback.
    if (input.action === "init" || input.action === "verify") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 15_000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        child.once("error", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    if (
      input.action === "init" &&
      input.autoGenerate &&
      record.snapshot.status === "succeeded"
    ) {
      return this.startAction(settings, {
        ...input,
        action: "generate",
        autoGenerate: false,
      });
    }

    return record.snapshot;
  }
}

function summarizeRwikiFailure(
  outputTail: string,
  action: string,
  exitCode: number,
): string {
  const lines = outputTail
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Look for the run summary line:
  // "run ...: planned 27 | 19 published, 0 unchanged, 8 rejected, 0 failed, 0 skipped, 1786s"
  const runSummaryRe =
    /planned\s+(\d+)\s*\|\s*(\d+)\s+published,\s*(\d+)\s+unchanged,\s*(\d+)\s+rejected,\s*(\d+)\s+failed,\s*(\d+)\s+skipped/i;
  let runMatch: RegExpMatchArray | null = null;
  const problemIds: string[] = [];
  let stoppedLine = "";

  for (const line of lines) {
    const m = line.match(runSummaryRe);
    if (m) runMatch = m;
    const rej = line.match(/^(?:rejected|failed)\s+([^\s:]+):/i);
    if (rej && !problemIds.includes(rej[1])) {
      problemIds.push(rej[1]);
    }
    if (line.toLowerCase().startsWith("stopped:")) {
      stoppedLine = line.slice("stopped:".length).trim();
    }
  }

  if (runMatch) {
    const published = Number(runMatch[2]);
    const rejected = Number(runMatch[4]);
    const failed = Number(runMatch[5]);
    const parts: string[] = [];
    if (published > 0) parts.push(`${published} 已发布`);
    if (rejected > 0) parts.push(`${rejected} 校验未通过`);
    if (failed > 0) parts.push(`${failed} 执行失败`);
    const sample =
      problemIds.length > 0
        ? `（${problemIds.slice(0, 2).join("、")}${problemIds.length > 2 ? ` 等 ${problemIds.length} 项` : ""}）`
        : "";
    const stopSuffix = stoppedLine ? ` · ${stoppedLine}` : "";
    return `部分词条未通过：${parts.join("，")}${sample}${stopSuffix}，可点击「续跑失败词条」或左侧红点重试`;
  }

  // Filter out trailing boilerplate hint lines like "next: run the same command again..."
  const meaningful = lines.filter(
    (l) => !l.toLowerCase().startsWith("next:"),
  );
  const last = meaningful.pop() ?? "";
  return last || `rwiki ${action} failed (exit ${exitCode})`;
}

export interface PlanTaskBrief {
  id: string;
  action: string;
}

export interface PlanModuleBrief {
  id: string;
  dir: string;
  scope?: string[];
}

export interface EntryFrontmatterMeta {
  id: string;
  kind: string;
  title: string;
  scope: string[];
}

export type SingleEntryPlanStrategy =
  | { mode: "progressive" }
  | { mode: "baseline" }
  | {
      mode: "unplanned";
      reason: "already_covered" | "already_fresh" | "not_in_plan";
      message: string;
    };

export function isRwikiNoopOutput(outputTail: string): boolean {
  return /nothing to do:/i.test(outputTail);
}

export function decideSingleEntryPlanStrategy(input: {
  onlyId: string;
  action: "generate" | "update";
  createMissing?: boolean;
  catalogOrder: Record<string, number> | null;
  planTasks: PlanTaskBrief[];
  planModules: PlanModuleBrief[];
  existingEntries?: EntryFrontmatterMeta[];
  existsOnDisk: boolean;
}): SingleEntryPlanStrategy {
  const {
    onlyId,
    action,
    createMissing,
    catalogOrder,
    planTasks,
    planModules,
    existingEntries,
    existsOnDisk,
  } = input;
  const hasProgressiveCatalog =
    Boolean(catalogOrder) && Object.keys(catalogOrder!).length > 0;
  if (
    catalogOrder &&
    Object.prototype.hasOwnProperty.call(catalogOrder, onlyId)
  ) {
    return { mode: "progressive" };
  }

  // In a progressive-catalog project, never downgrade to raw baseline
  // `modules/*` generation: if an existing semantic chapter already covers this
  // module's directory, block duplicate generation; if genuinely uncovered,
  // keep progressive mode so rwiki mounts it semantically into catalog.json.
  if (hasProgressiveCatalog && existingEntries && existingEntries.length > 0) {
    const cover = findCoveringEntryForId(
      onlyId,
      "",
      existingEntries,
      planModules,
    );
    if (cover) {
      return {
        mode: "unplanned",
        reason: "already_covered",
        message: `条目「${onlyId}」已由现有章节「${cover.title || cover.id}」覆盖，无需重复生成`,
      };
    }
  }

  const matchingTask = planTasks.find((t) => {
    if (t.id !== onlyId) return false;
    if (action === "generate") return true;
    if (t.action === "refresh" || t.action === "extend") return true;
    return Boolean(createMissing && t.action === "create");
  });
  if (matchingTask) {
    if (hasProgressiveCatalog && onlyId.startsWith("modules/")) {
      return { mode: "progressive" };
    }
    return { mode: "baseline" };
  }

  if (existsOnDisk) {
    return {
      mode: "unplanned",
      reason: "already_fresh",
      message: `条目「${onlyId}」当前已是最新且不在渐进目录计划中，无需重新生成`,
    };
  }

  const isKnownModule = planModules.some((m) => m.id === onlyId);
  if (isKnownModule) {
    return {
      mode: "unplanned",
      reason: "already_covered",
      message: `条目「${onlyId}」对应的源码目录已被现有章节覆盖，无需重复生成`,
    };
  }

  return {
    mode: "unplanned",
    reason: "not_in_plan",
    message: `条目「${onlyId}」不在当前生成计划中，无法单独生成`,
  };
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    if (s.startsWith('"') && s.endsWith('"')) {
      try {
        return JSON.parse(s) as string;
      } catch {
        return s.slice(1, -1);
      }
    }
    if (s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
  }
  return s;
}

export function parseEntryFrontmatterMeta(
  markdown: string,
): EntryFrontmatterMeta | null {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const endIdx = normalized.indexOf("\n---", 4);
  let fm: string;
  if (endIdx >= 0) {
    fm = normalized.slice(4, endIdx);
  } else {
    // Large entries often have >4KB of `sources:` after `scope:`; allow
    // parsing the prefix up to the last complete line before truncation.
    const lastNl = normalized.lastIndexOf("\n");
    fm = lastNl > 4 ? normalized.slice(4, lastNl) : normalized.slice(4);
  }
  const lines = fm.split("\n");

  let id = "";
  let kind = "";
  let title = "";
  const scope: string[] = [];
  let inScopeList = false;

  for (const line of lines) {
    if (inScopeList) {
      const itemMatch = line.match(/^\s+-\s+(.+)$/);
      if (itemMatch) {
        const val = unquoteYamlScalar(itemMatch[1]!);
        if (val) scope.push(val);
        continue;
      }
      if (/^\s*$/.test(line)) continue;
      inScopeList = false;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    const val = (rawVal ?? "").trim();
    if (key === "id") {
      id = unquoteYamlScalar(val);
    } else if (key === "kind") {
      kind = unquoteYamlScalar(val);
    } else if (key === "title") {
      title = unquoteYamlScalar(val);
    } else if (key === "scope") {
      if (!val) {
        inScopeList = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1).trim();
        if (inner) {
          for (const part of inner.split(",")) {
            const item = unquoteYamlScalar(part);
            if (item) scope.push(item);
          }
        }
      } else {
        const single = unquoteYamlScalar(val);
        if (single) scope.push(single);
      }
    }
  }

  if (!id) return null;
  return { id, kind: kind || "entry", title: title || id, scope };
}

function normalizeScopeDir(raw: string): string {
  let s = raw.trim().replace(/\\/g, "/");
  s = s.replace(/^\/+/, "");
  s = s.replace(/\/?\*\*\/?$/, "");
  s = s.replace(/\/\*$/, "");
  s = s.replace(/\/+$/, "");
  return s;
}

function scoreEntryCoveringDir(
  entry: EntryFrontmatterMeta,
  targetDir: string,
): number {
  const normDir = normalizeScopeDir(targetDir);
  if (!normDir) return 0;
  let best = 0;
  for (const rawScope of entry.scope) {
    const normScope = normalizeScopeDir(rawScope);
    if (!normScope) continue;
    if (normScope === normDir) {
      best = Math.max(best, 100);
    } else if (normDir.startsWith(`${normScope}/`)) {
      best = Math.max(best, 70);
    } else if (normScope.startsWith(`${normDir}/`)) {
      best = Math.max(best, 50);
    } else if (!normDir.includes("/") && normScope.endsWith(`/${normDir}`)) {
      best = Math.max(best, 30);
    }
  }
  if (best === 0) return 0;
  if (entry.kind === "module") best += 10;
  const depth = entry.id.split("/").length - 1;
  best += Math.max(0, 6 - depth * 2);
  return best;
}

function findCoveringEntryForId(
  relId: string,
  currentEntryId: string,
  existingEntries: EntryFrontmatterMeta[],
  planModules: PlanModuleBrief[],
): EntryFrontmatterMeta | null {
  const mod = planModules.find((m) => m.id === relId);
  const candidateDir =
    mod?.dir || (relId.startsWith("modules/") ? relId.slice("modules/".length) : "");
  if (!candidateDir) return null;

  const isEligibleCover = (e: EntryFrontmatterMeta) =>
    e.id !== "overview" &&
    e.id !== "architecture" &&
    e.kind !== "overview" &&
    e.scope.length > 0;

  const pickBest = (
    candidates: EntryFrontmatterMeta[],
  ): EntryFrontmatterMeta | null => {
    let bestEntry: EntryFrontmatterMeta | null = null;
    let bestScore = 0;
    for (const candidate of candidates) {
      const score = scoreEntryCoveringDir(candidate, candidateDir);
      if (
        score > bestScore ||
        (score > 0 &&
          score === bestScore &&
          bestEntry &&
          candidate.id < bestEntry.id)
      ) {
        bestScore = score;
        bestEntry = candidate;
      }
    }
    return bestEntry;
  };

  const bestOther = pickBest(
    existingEntries.filter(
      (e) => e.id !== currentEntryId && isEligibleCover(e),
    ),
  );
  if (bestOther) return bestOther;

  if (currentEntryId) {
    const selfCandidate = existingEntries.find(
      (e) => e.id === currentEntryId && isEligibleCover(e),
    );
    if (
      selfCandidate &&
      scoreEntryCoveringDir(selfCandidate, candidateDir) > 0
    ) {
      return selfCandidate;
    }
  }
  return null;
}

export function resolveRelatedEntries(input: {
  currentEntryId: string;
  relatedIds: string[];
  existingEntries: EntryFrontmatterMeta[];
  catalogOrder: Record<string, number> | null;
  planTasks: PlanTaskBrief[];
  planModules: PlanModuleBrief[];
}): WikiRelatedEntry[] {
  const {
    currentEntryId,
    relatedIds,
    existingEntries,
    catalogOrder,
    planTasks,
    planModules,
  } = input;

  const existingById = new Map<string, EntryFrontmatterMeta>();
  for (const e of existingEntries) {
    existingById.set(e.id, e);
  }
  const createTaskIds = new Set<string>(
    planTasks.filter((t) => t.action === "create").map((t) => t.id),
  );
  const hasProgressiveCatalog =
    Boolean(catalogOrder) && Object.keys(catalogOrder!).length > 0;

  return relatedIds.map((relId): WikiRelatedEntry => {
    if (existingById.has(relId)) {
      return { id: relId, status: "existing" };
    }
    if (
      catalogOrder &&
      Object.prototype.hasOwnProperty.call(catalogOrder, relId)
    ) {
      return { id: relId, status: "planned" };
    }

    // In progressive-catalog projects, prefer jumping to an existing semantic
    // chapter that already covers the directory before offering generation.
    if (hasProgressiveCatalog) {
      const coveredBy = findCoveringEntryForId(
        relId,
        currentEntryId,
        existingEntries,
        planModules,
      );
      if (coveredBy) {
        return {
          id: relId,
          status: "covered",
          targetEntryId: coveredBy.id,
          targetTitle: coveredBy.title || coveredBy.id,
        };
      }
    }

    if (createTaskIds.has(relId)) {
      return { id: relId, status: "planned" };
    }

    const coveredBy = findCoveringEntryForId(
      relId,
      currentEntryId,
      existingEntries,
      planModules,
    );
    if (coveredBy) {
      return {
        id: relId,
        status: "covered",
        targetEntryId: coveredBy.id,
        targetTitle: coveredBy.title || coveredBy.id,
      };
    }

    return { id: relId, status: "unavailable" };
  });
}

function isSafeEntryIdPath(entryId: string): boolean {
  const trimmed = entryId.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("-") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    return false;
  }
  return trimmed
    .split("/")
    .every((seg) => Boolean(seg) && seg !== "." && seg !== "..");
}

export async function entryExistsOnDisk(
  workRoot: string,
  entryId: string,
): Promise<boolean> {
  if (!isSafeEntryIdPath(entryId)) return false;
  const fullPath = path.join(
    workRoot,
    ".rwiki",
    "knowledge",
    ...entryId.split("/"),
  ) + ".md";
  try {
    const st = await fs.lstat(fullPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function scanKnowledgeEntryMeta(
  workRoot: string,
): Promise<EntryFrontmatterMeta[]> {
  const knowledgeDir = path.join(workRoot, ".rwiki", "knowledge");
  try {
    const st = await fs.lstat(knowledgeDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return [];
  } catch {
    return [];
  }

  const out: EntryFrontmatterMeta[] = [];
  const MAX_ENTRIES = 300;
  const MAX_DEPTH = 4;

  const walk = async (dir: string, relPrefix: string, depth: number) => {
    if (depth > MAX_DEPTH || out.length >= MAX_ENTRIES) return;
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (out.length >= MAX_ENTRIES) return;
      if (d.isSymbolicLink()) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        const nextPrefix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        await walk(full, nextPrefix, depth + 1);
      } else if (d.isFile() && d.name.endsWith(".md")) {
        try {
          const fh = await fs.open(full, "r");
          try {
            const buf = Buffer.alloc(16384);
            const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
            const head = buf.toString("utf8", 0, bytesRead);
            const meta = parseEntryFrontmatterMeta(head);
            if (meta) {
              out.push(meta);
            } else {
              const stem = d.name.slice(0, -3);
              const fallbackId = relPrefix ? `${relPrefix}/${stem}` : stem;
              out.push({ id: fallbackId, kind: "entry", title: fallbackId, scope: [] });
            }
          } finally {
            await fh.close();
          }
        } catch {
          // ignore unreadable entry files
        }
      }
    }
  };

  await walk(knowledgeDir, "", 0);
  return out;
}

export async function inspectRwikiCatalogAndPlan(
  binPath: string,
  workRoot: string,
  options?: { onlyId?: string },
): Promise<{
  inspected: boolean;
  catalogOrder: Record<string, number> | null;
  planTasks: PlanTaskBrief[];
  planModules: PlanModuleBrief[];
  existsOnDisk: boolean;
}> {
  let catalogOrder: Record<string, number> | null = null;
  let progressParsed = false;

  try {
    const progRes = await execRwiki(
      binPath,
      ["-C", workRoot, "--json", "progress"],
      { timeoutMs: 4_000, allowNonZero: true },
    );
    if (progRes.exitCode === 0 && progRes.stdout.trim()) {
      const parsed = parseJsonSafe<{
        catalog_order?: Record<string, number>;
      }>(progRes.stdout);
      if (parsed) {
        progressParsed = true;
        if (parsed.catalog_order && typeof parsed.catalog_order === "object") {
          const cleaned: Record<string, number> = {};
          for (const [k, v] of Object.entries(parsed.catalog_order)) {
            const n = Number(v);
            if (k && Number.isFinite(n) && n > 0) {
              cleaned[k] = Math.trunc(n);
            }
          }
          if (Object.keys(cleaned).length > 0) {
            catalogOrder = cleaned;
          }
        }
      }
    }
  } catch {
    // fall through
  }

  // Fast path: when checking a single --only ID that is already in catalog_order,
  // skip invoking `rwiki plan` entirely.
  if (
    options?.onlyId &&
    catalogOrder &&
    Object.prototype.hasOwnProperty.call(catalogOrder, options.onlyId)
  ) {
    return {
      inspected: true,
      catalogOrder,
      planTasks: [],
      planModules: [],
      existsOnDisk: false,
    };
  }

  let planTasks: PlanTaskBrief[] = [];
  let planModules: PlanModuleBrief[] = [];
  let planParsed = false;

  const [planRes, existsOnDisk] = await Promise.all([
    execRwiki(binPath, ["-C", workRoot, "--json", "plan"], {
      timeoutMs: 6_000,
      allowNonZero: true,
    }).catch(() => null),
    options?.onlyId
      ? entryExistsOnDisk(workRoot, options.onlyId)
      : Promise.resolve(false),
  ]);

  if (planRes && planRes.exitCode === 0 && planRes.stdout.trim()) {
    const parsed = parseJsonSafe<{
      tasks?: Array<{ id?: string; action?: string }>;
      modules?: Array<{ id?: string; dir?: string; scope?: string[] }>;
    }>(planRes.stdout);
    if (parsed) {
      planParsed = true;
      planTasks = (parsed.tasks ?? [])
        .filter((t) => Boolean(t.id))
        .map((t) => ({ id: String(t.id), action: String(t.action ?? "") }));
      planModules = (parsed.modules ?? [])
        .filter((m) => Boolean(m.id))
        .map((m) => ({
          id: String(m.id),
          dir: String(m.dir ?? ""),
          scope: m.scope,
        }));
    }
  }

  return {
    inspected: progressParsed || planParsed,
    catalogOrder,
    planTasks,
    planModules,
    existsOnDisk,
  };
}

function getReleaseTargetSuffix(): { suffix: string; isZip: boolean } | null {
  const osMap: Record<string, string> = {
    darwin: "darwin",
    linux: "linux",
    win32: "windows",
  };
  const archMap: Record<string, string> = {
    arm64: "arm64",
    x64: "amd64",
  };
  const goOs = osMap[process.platform];
  const goArch = archMap[process.arch];
  if (!goOs || !goArch) return null;
  const isZip = goOs === "windows";
  return {
    suffix: `_${goOs}_${goArch}.${isZip ? "zip" : "tar.gz"}`,
    isZip,
  };
}

function getDefaultInstallDir(): string {
  const home = os.homedir();
  if (isWindows()) {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(localAppData, "rwiki");
  }
  return path.join(home, ".local", "bin");
}

async function findBinaryInDir(dir: string, binName: string): Promise<string | null> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === binName) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = await findBinaryInDir(full, binName);
      if (nested) return nested;
    }
  }
  return null;
}

async function fetchWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const FALLBACK_RWIKI_RELEASE_TAG = "v0.4.2";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function parseChecksumForAsset(
  checksumText: string,
  assetName: string,
): string | null {
  for (const rawLine of checksumText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const [, hash, fileField] = match;
    const normalizedFile = fileField.trim().replace(/^\.\//, "");
    if (normalizedFile === assetName) {
      return hash.toLowerCase();
    }
  }
  return null;
}

export function verifyArchiveSha256(
  archiveBuf: Buffer,
  checksumText: string,
  assetName: string,
): { ok: true; sha256: string } | { ok: false; error: string } {
  const expectedHash = parseChecksumForAsset(checksumText, assetName);
  if (!expectedHash || !SHA256_HEX_RE.test(expectedHash)) {
    return {
      ok: false,
      error: `校验中止：checksums.txt 中缺少 ${assetName} 的有效 SHA-256 校验和，已停止安装`,
    };
  }
  const actualHash = crypto
    .createHash("sha256")
    .update(archiveBuf)
    .digest("hex")
    .toLowerCase();
  const expectedBuf = Buffer.from(expectedHash, "hex");
  const actualBuf = Buffer.from(actualHash, "hex");
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return {
      ok: false,
      error: `校验失败：${assetName} SHA-256 不匹配 (expected ${expectedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)})，已停止安装`,
    };
  }
  return { ok: true, sha256: actualHash };
}

const RELEASE_TAG_RE = /^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const SEMVER_EXTRACT_RE = /\bv?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\b/;

export interface ParsedRwikiSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  normalized: string;
}

export function isValidReleaseTag(tag: string): boolean {
  return RELEASE_TAG_RE.test(tag);
}

export function parseRwikiSemver(raw: string): ParsedRwikiSemver | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const match = trimmed.match(SEMVER_EXTRACT_RE);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split(".").filter(Boolean) : [];
  const normalized = `${major}.${minor}.${patch}${prerelease.length > 0 ? `-${prerelease.join(".")}` : ""}`;
  return { major, minor, patch, prerelease, normalized };
}

export function compareRwikiSemver(a: ParsedRwikiSemver, b: ParsedRwikiSemver): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const aId = a.prerelease[i];
    const bId = b.prerelease[i];
    if (aId === undefined) return -1;
    if (bId === undefined) return 1;
    if (aId === bId) continue;
    const aNum = /^\d+$/.test(aId) ? Number.parseInt(aId, 10) : null;
    const bNum = /^\d+$/.test(bId) ? Number.parseInt(bId, 10) : null;
    if (aNum !== null && bNum !== null) {
      return aNum < bNum ? -1 : 1;
    }
    if (aNum !== null) return -1;
    if (bNum !== null) return 1;
    return aId < bId ? -1 : 1;
  }
  return 0;
}

export function isRwikiUpdateAvailable(
  installedVersion: string,
  latestTagOrVersion: string,
): boolean {
  const installed = parseRwikiSemver(installedVersion);
  const latest = parseRwikiSemver(latestTagOrVersion);
  if (!installed || !latest) return false;
  return compareRwikiSemver(latest, installed) > 0;
}

export interface LatestRwikiRelease {
  latestTag: string;
  latestVersion: string;
  releaseUrl: string;
  checkedAt: number;
  fromFallback: boolean;
}

const LATEST_RELEASE_CACHE_TTL_MS = 15 * 60_000;
let latestReleaseCache: { value: LatestRwikiRelease; expiresAt: number } | null = null;

export function invalidateLatestReleaseCache(): void {
  latestReleaseCache = null;
}

async function resolveLatestReleaseTag(timeoutMs = 15_000): Promise<{
  tag: string;
  fromFallback: boolean;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(
      "https://github.com/edynasty/RepoWiki/releases/latest",
      {
        method: "HEAD",
        redirect: "manual",
        headers: { "User-Agent": "paseo-plugin-repowiki" },
        signal: controller.signal,
      },
    );
    const loc = resp.headers.get("location") ?? resp.url ?? "";
    const match = loc.match(/\/releases\/tag\/([^/?#]+)/);
    if (match?.[1]) {
      const decoded = decodeURIComponent(match[1]);
      if (isValidReleaseTag(decoded)) {
        return { tag: decoded, fromFallback: false };
      }
    }
    return { tag: FALLBACK_RWIKI_RELEASE_TAG, fromFallback: true };
  } catch {
    return { tag: FALLBACK_RWIKI_RELEASE_TAG, fromFallback: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkLatestRwikiRelease(options?: {
  force?: boolean;
  timeoutMs?: number;
}): Promise<LatestRwikiRelease> {
  if (!options?.force && latestReleaseCache && latestReleaseCache.expiresAt > Date.now()) {
    return latestReleaseCache.value;
  }
  const { tag, fromFallback } = await resolveLatestReleaseTag(options?.timeoutMs ?? 5_000);
  const parsed = parseRwikiSemver(tag);
  const latestVersion = parsed ? parsed.normalized : tag.replace(/^v/, "");
  const value: LatestRwikiRelease = {
    latestTag: tag,
    latestVersion,
    releaseUrl: `https://github.com/edynasty/RepoWiki/releases/tag/${encodeURIComponent(tag)}`,
    checkedAt: Date.now(),
    fromFallback,
  };
  latestReleaseCache = {
    value,
    expiresAt: Date.now() + (fromFallback ? 60_000 : LATEST_RELEASE_CACHE_TTL_MS),
  };
  return value;
}

export interface RwikiStatusInfo {
  available: boolean;
  path: string;
  version: string;
  latestTag: string;
  latestVersion: string;
  releaseUrl: string;
  updateAvailable: boolean;
  checkedAt: number;
  fromFallback: boolean;
  error: string | null;
}

export async function getRwikiStatus(options?: {
  overridePath?: string;
  forceCheck?: boolean;
  bypassBinaryCache?: boolean;
}): Promise<RwikiStatusInfo> {
  const [bin, latest] = await Promise.all([
    resolveRwikiBinary(options?.overridePath, {
      bypassCache: Boolean(options?.bypassBinaryCache || options?.forceCheck),
    }),
    checkLatestRwikiRelease({ force: Boolean(options?.forceCheck) }),
  ]);

  const updateAvailable =
    bin.available && isRwikiUpdateAvailable(bin.version, latest.latestTag);

  return {
    available: bin.available,
    path: bin.path,
    version: bin.version,
    latestTag: latest.latestTag,
    latestVersion: latest.latestVersion,
    releaseUrl: latest.releaseUrl,
    updateAvailable,
    checkedAt: latest.checkedAt,
    fromFallback: latest.fromFallback,
    error: bin.available ? null : `rwiki binary not found (${bin.path})`,
  };
}

function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function resolveReleaseInstallTarget(
  binName: string,
  currentBinPath?: string,
): Promise<{ installDir: string; finalPath: string }> {
  const defaultDir = getDefaultInstallDir();
  const trimmed = (currentBinPath ?? "").trim();
  if (trimmed && path.basename(trimmed) === binName) {
    try {
      const home = os.homedir();
      const resolvedBin = path.resolve(trimmed);
      const binDir = path.dirname(resolvedBin);
      if (isPathInsideDir(resolvedBin, home)) {
        const [binStat, dirStat] = await Promise.all([
          fs.lstat(resolvedBin),
          fs.lstat(binDir),
        ]);
        if (
          !binStat.isSymbolicLink() &&
          binStat.isFile() &&
          !dirStat.isSymbolicLink() &&
          dirStat.isDirectory()
        ) {
          await fs.access(binDir, fsConstants.W_OK);
          return { installDir: binDir, finalPath: resolvedBin };
        }
      }
    } catch {
      // Fall back to default user install directory
    }
  }
  return { installDir: defaultDir, finalPath: path.join(defaultDir, binName) };
}

async function installFromGithubRelease(options?: {
  currentBinPath?: string;
}): Promise<{
  ok: boolean;
  rwikiPath: string;
  rwikiVersion: string;
  message: string;
}> {
  const target = getReleaseTargetSuffix();
  if (!target) {
    return {
      ok: false,
      rwikiPath: "",
      rwikiVersion: "",
      message: `暂不支持当前平台预编译包 (${process.platform}/${process.arch})`,
    };
  }

  const { tag } = await resolveLatestReleaseTag();
  if (!isValidReleaseTag(tag)) {
    throw new Error(`无效的 Release 标签: ${tag}`);
  }
  const ver = tag.replace(/^v/, "");
  const assetName = `rwiki_${ver}${target.suffix}`;
  const baseDownload = `https://github.com/edynasty/RepoWiki/releases/download/${encodeURIComponent(tag)}`;
  const assetUrl = `${baseDownload}/${assetName}`;
  const checksumsUrl = `${baseDownload}/checksums.txt`;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-install-"));
  try {
    const archivePath = path.resolve(tmpDir, assetName);
    if (path.dirname(archivePath) !== path.resolve(tmpDir)) {
      throw new Error(`非法的安装包文件名: ${assetName}`);
    }
    const dlResp = await fetchWithTimeout(
      assetUrl,
      { "User-Agent": "paseo-plugin-repowiki" },
      60_000,
    );
    if (!dlResp.ok) {
      throw new Error(`下载 ${assetName} 失败 (HTTP ${dlResp.status})`);
    }
    const archiveBuf = Buffer.from(await dlResp.arrayBuffer());
    await fs.writeFile(archivePath, archiveBuf);

    // Strictly require and verify SHA-256 from checksums.txt BEFORE extracting or running anything
    const sumResp = await fetchWithTimeout(
      checksumsUrl,
      { "User-Agent": "paseo-plugin-repowiki" },
      15_000,
    );
    if (!sumResp.ok) {
      throw new Error(
        `校验中止：无法获取 Release ${tag} 的 checksums.txt (HTTP ${sumResp.status})，已停止安装`,
      );
    }
    const sumText = await sumResp.text();
    const verifyResult = verifyArchiveSha256(archiveBuf, sumText, assetName);
    if (!verifyResult.ok) {
      throw new Error(verifyResult.error);
    }

    const extractDir = path.join(tmpDir, "extract");
    await fs.mkdir(extractDir, { recursive: true });
    if (target.isZip) {
      await execCommand(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Expand-Archive -LiteralPath $env:RWIKI_ZIP -DestinationPath $env:RWIKI_DST -Force",
        ],
        {
          env: buildAugmentedEnv({
            RWIKI_ZIP: archivePath,
            RWIKI_DST: extractDir,
          }),
          timeout: 30_000,
        },
      );
    } else {
      await execCommand("tar", ["-xzf", archivePath, "-C", extractDir], {
        env: buildAugmentedEnv(),
        timeout: 30_000,
      });
    }

    const binName = isWindows() ? "rwiki.exe" : "rwiki";
    const extractedBin = await findBinaryInDir(extractDir, binName);
    if (!extractedBin) {
      throw new Error(`解压后未找到 ${binName}`);
    }
    const binStat = await fs.lstat(extractedBin);
    if (binStat.isSymbolicLink() || !binStat.isFile()) {
      throw new Error(`解压出的 ${binName} 不是普通文件或为符号链接，已拒绝安装`);
    }
    const realExtractDir = await fs.realpath(extractDir);
    const realExtractedBin = await fs.realpath(extractedBin);
    const relBin = path.relative(realExtractDir, realExtractedBin);
    if (!relBin || relBin.startsWith("..") || path.isAbsolute(relBin)) {
      throw new Error(`解压出的 ${binName} 解析到解压目录之外，已拒绝安装`);
    }

    const { installDir, finalPath } = await resolveReleaseInstallTarget(
      binName,
      options?.currentBinPath,
    );
    await fs.mkdir(installDir, { recursive: true });
    const installDirStat = await fs.lstat(installDir);
    if (installDirStat.isSymbolicLink() || !installDirStat.isDirectory()) {
      throw new Error(`安装目录不是有效目录或为符号链接: ${installDir}`);
    }
    const stagingPath = path.join(installDir, `.${binName}.tmp-${process.pid}-${Date.now()}`);
    await fs.copyFile(realExtractedBin, stagingPath);
    if (!isWindows()) {
      await fs.chmod(stagingPath, 0o755);
    }
    await fs.rename(stagingPath, finalPath);

    const { stdout } = await execCommand(finalPath, ["version"], {
      env: buildAugmentedEnv(),
      timeout: 8_000,
    });
    const version = stdout.trim().split(/\r?\n/)[0]?.trim() || tag || "rwiki";
    return {
      ok: true,
      rwikiPath: finalPath,
      rwikiVersion: version,
      message: `已从 GitHub Release (${tag}) 安装 ${version} 至 ${finalPath}`,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function installViaGo(): Promise<{
  ok: boolean;
  rwikiPath: string;
  rwikiVersion: string;
  message: string;
}> {
  await execCommand(
    "go",
    ["install", "github.com/edynasty/RepoWiki/cmd/rwiki@latest"],
    {
      env: buildAugmentedEnv(),
      timeout: 180_000,
    },
  );
  const bin = await resolveRwikiBinary();
  if (!bin.available) {
    throw new Error("go install 已执行，但未在 PATH 或 ~/go/bin 中检测到 rwiki");
  }
  return {
    ok: true,
    rwikiPath: bin.path,
    rwikiVersion: bin.version,
    message: `已通过 go install 安装 ${bin.version} 至 ${bin.path}`,
  };
}

export interface HooksLastAutoInput {
  summary?: {
    lastAuto?: { ok?: boolean; time?: string };
    lastUpdate?: { time?: string };
  };
  pendingEvents?: number;
}

/**
 * Determine whether the last auto-update should still be reported as failing.
 * If a later full coverage update/generate (lastUpdate.time >= lastAuto.time)
 * succeeded with zero pending events, the earlier auto-update failure is
 * already resolved and should no longer keep the failure badge lit.
 */
export function resolveEffectiveLastAutoOk(
  hooksJson: HooksLastAutoInput | null | undefined,
): boolean | null {
  const rawOk = hooksJson?.summary?.lastAuto?.ok;
  if (typeof rawOk !== "boolean") return null;
  if (rawOk) return true;
  const pending =
    typeof hooksJson?.pendingEvents === "number" ? hooksJson.pendingEvents : 0;
  if (pending > 0) return false;
  const autoMs = Date.parse(hooksJson?.summary?.lastAuto?.time ?? "");
  const updateMs = Date.parse(hooksJson?.summary?.lastUpdate?.time ?? "");
  if (
    Number.isFinite(autoMs) &&
    Number.isFinite(updateMs) &&
    updateMs >= autoMs
  ) {
    return true;
  }
  return false;
}

export async function installRwikiBinary(
  method: "release" | "go" = "release",
  options?: { currentBinPath?: string },
): Promise<{
  ok: boolean;
  rwikiPath: string;
  rwikiVersion: string;
  method: string;
  message: string;
}> {
  invalidateRwikiBinaryCache();
  if (method === "release") {
    try {
      const res = await installFromGithubRelease({
        currentBinPath: options?.currentBinPath,
      });
      invalidateRwikiBinaryCache();
      invalidateLatestReleaseCache();
      return { ...res, method: "github-release" };
    } catch (err) {
      return {
        ok: false,
        rwikiPath: "",
        rwikiVersion: "",
        method: "github-release",
        message: `GitHub Release 安装失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  try {
    const res = await installViaGo();
    invalidateRwikiBinaryCache();
    invalidateLatestReleaseCache();
    return { ...res, method: "go-install" };
  } catch (err) {
    return {
      ok: false,
      rwikiPath: "",
      rwikiVersion: "",
      method: "go-install",
      message: `go install 安装失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
