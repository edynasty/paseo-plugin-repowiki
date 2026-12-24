import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type {
  CompositeSpace,
  CustomProjectEntry,
  ProjectSpaceFolder,
  ProjectSpacesConfig,
  ScannedDirectory,
  SpaceExportConfig,
  WikiPushHistoryRecord,
  WikiPushTarget,
  WikiPushTrigger,
} from "../shared/rpc";

const MAX_PUSH_HISTORY_PER_ROOT = 50;

export interface GithubWikiSyncRecord {
  autoPush: boolean;
  lastPushAt: string | null;
  lastPushOk: boolean | null;
  lastPushMessage: string | null;
  lastPushPages: number | null;
  lastAutoPushRunId: string | null;
  autoPublishPages: boolean;
  lastPagesAt: string | null;
  lastPagesOk: boolean | null;
  lastPagesUrl: string | null;
  lastPagesMessage: string | null;
  lastPagesCount: number | null;
  lastAutoPagesRunId: string | null;
}

function emptyGithubWikiSyncRecord(): GithubWikiSyncRecord {
  return {
    autoPush: false,
    lastPushAt: null,
    lastPushOk: null,
    lastPushMessage: null,
    lastPushPages: null,
    lastAutoPushRunId: null,
    autoPublishPages: false,
    lastPagesAt: null,
    lastPagesOk: null,
    lastPagesUrl: null,
    lastPagesMessage: null,
    lastPagesCount: null,
    lastAutoPagesRunId: null,
  };
}

export interface GitSyncWatcherRecord {
  mode: "local" | "in-repo" | "git-branch";
  role: "reader" | "maintainer" | "publisher";
  autoPull: boolean;
  autoPush: boolean;
  autoCheckRemote: boolean;
  updatedAt: string;
}

export interface WorkspaceRegistryData {
  version: 1;
  customProjects: CustomProjectEntry[];
  ignoredWorkspaces: string[];
  projectSpaces: Record<string, ProjectSpacesConfig>;
  exportConfigs: Record<string, SpaceExportConfig>;
  customPrompts: Record<string, string>;
  githubWikiSync: Record<string, GithubWikiSyncRecord>;
  gitSyncRoots: Record<string, GitSyncWatcherRecord>;
  pushHistory: Record<string, WikiPushHistoryRecord[]>;
}

const SKIP_SCAN_DIRS = new Set([
  ".git",
  ".rwiki",
  ".repowiki",
  "node_modules",
  "bower_components",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  "bin",
  "obj",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".gradle",
  ".terraform",
  "coverage",
  "Pods",
  "DerivedData",
  ".idea",
  ".vscode",
]);

export function getPluginDataDir(): string {
  const override = process.env.RWIKI_PLUGIN_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".paseo", "plugin-data", "paseo-plugin-repowiki");
}

export function getRegistryFilePath(): string {
  return path.join(getPluginDataDir(), "workspaces-registry.json");
}

export function getCompositeMirrorsBaseDir(): string {
  return path.join(getPluginDataDir(), "composite-wikis");
}

export function getLangWikisBaseDir(): string {
  return path.join(getPluginDataDir(), "lang-wikis");
}

export function isInsideDir(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidatePath));
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Verifies `candidatePath` is strictly inside `baseDir` and that no existing path
 * segment between `baseDir` and `candidatePath` (inclusive) is a symbolic link.
 */
export async function assertConfinedNoSymlinkPath(
  baseDir: string,
  candidatePath: string,
  label = "Path",
): Promise<{ canonicalBase: string; resolvedTarget: string }> {
  const canonicalBase = await canonicalizeDir(baseDir);
  const rawExpanded = candidatePath.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  if (!rawExpanded) {
    throw new Error(`${label} cannot be empty`);
  }
  const resolvedCandidate = path.resolve(rawExpanded);

  let rel = path.relative(canonicalBase, resolvedCandidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    const rawBase = path.resolve(baseDir);
    const relFromRaw = path.relative(rawBase, resolvedCandidate);
    if (!relFromRaw || relFromRaw.startsWith("..") || path.isAbsolute(relFromRaw)) {
      throw new Error(`${label} escapes allowed directory: ${candidatePath}`);
    }
    rel = relFromRaw;
  }

  const segments = rel.split(path.sep).filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`${label} cannot target the base directory itself: ${candidatePath}`);
  }

  let cur = canonicalBase;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`${label} contains a symbolic link: ${cur}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        break;
      }
      throw err;
    }
  }

  const resolvedTarget = path.join(canonicalBase, ...segments);
  if (!isInsideDir(canonicalBase, resolvedTarget)) {
    throw new Error(`${label} escapes allowed directory: ${candidatePath}`);
  }
  return { canonicalBase, resolvedTarget };
}

export async function canonicalizeDir(rawPath: string): Promise<string> {
  const expanded = rawPath.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  const resolved = path.resolve(expanded);
  try {
    return await fs.realpath(resolved);
  } catch {
    // Walk up to the deepest existing ancestor so symlinks like /var -> /private/var
    // canonicalize identically before and after the leaf directory is created.
    const missingParts: string[] = [];
    let cur = resolved;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      missingParts.unshift(path.basename(cur));
      cur = parent;
      try {
        const realAncestor = await fs.realpath(cur);
        return path.join(realAncestor, ...missingParts);
      } catch {
        // continue walking up
      }
    }
  }
}

export function stablePathId(canonicalPath: string): string {
  return crypto.createHash("sha256").update(canonicalPath).digest("hex").slice(0, 12);
}

const RESERVED_MODULE_SEGMENTS = new Set([
  ".",
  "..",
  ".rwiki",
  ".git",
  ".repowiki",
]);

export function sanitizeModuleName(raw: string, fallback = "module"): string {
  const normalized = raw.trim().replace(/\\/g, "/");
  const safeParts: string[] = [];
  for (const part of normalized.split("/")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === "." || trimmed === "..") continue;
    const cleaned = trimmed.replace(/[^A-Za-z0-9._-]/g, "-");
    if (!cleaned || /^\.+$/.test(cleaned)) continue;
    if (RESERVED_MODULE_SEGMENTS.has(cleaned.toLowerCase())) continue;
    safeParts.push(cleaned);
  }
  if (safeParts.length > 0) {
    return safeParts.join("/");
  }
  const cleanedFallback = fallback
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^\.+$/, "");
  if (
    cleanedFallback &&
    !RESERVED_MODULE_SEGMENTS.has(cleanedFallback.toLowerCase())
  ) {
    return cleanedFallback;
  }
  return "module";
}

export async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function detectGitRepoInfo(
  dirPath: string,
): Promise<{ isGitRepo: boolean; branch: string }> {
  const dotGit = path.join(dirPath, ".git");
  try {
    const st = await fs.lstat(dotGit);
    let headPath = "";
    if (st.isDirectory()) {
      headPath = path.join(dotGit, "HEAD");
    } else if (st.isFile()) {
      // Git worktree / submodule gitfile: "gitdir: <path>"
      const raw = await fs.readFile(dotGit, "utf8");
      const m = raw.match(/^\s*gitdir:\s*(.+)$/m);
      if (m?.[1]) {
        const gitDir = path.resolve(dirPath, m[1].trim());
        headPath = path.join(gitDir, "HEAD");
      }
    } else {
      return { isGitRepo: false, branch: "" };
    }
    let branch = "";
    if (headPath) {
      try {
        const headStat = await fs.lstat(headPath);
        if (headStat.isFile()) {
          const head = (await fs.readFile(headPath, "utf8")).trim();
          if (head.startsWith("ref: refs/heads/")) {
            branch = head.slice("ref: refs/heads/".length);
          } else if (head.startsWith("ref:")) {
            branch = head.slice(4).trim();
          } else if (head) {
            branch = head.slice(0, 8);
          }
        }
      } catch {
        // non-fatal
      }
    }
    return { isGitRepo: true, branch };
  } catch {
    return { isGitRepo: false, branch: "" };
  }
}

export async function hasRwikiConfig(dirPath: string): Promise<boolean> {
  try {
    const st = await fs.lstat(path.join(dirPath, ".rwiki", "config.yaml"));
    return st.isFile();
  } catch {
    return false;
  }
}

function emptyRegistry(): WorkspaceRegistryData {
  return {
    version: 1,
    customProjects: [],
    ignoredWorkspaces: [],
    projectSpaces: {},
    exportConfigs: {},
    customPrompts: {},
    githubWikiSync: {},
    gitSyncRoots: {},
    pushHistory: {},
  };
}

export function defaultSpaceExportConfig(): SpaceExportConfig {
  return {
    defaultDir: "docs/wiki",
    format: "markdown",
    splitByLanguage: false,
    moduleExports: [],
  };
}

export function emptyProjectSpaces(): ProjectSpacesConfig {
  return {
    folders: [],
    composites: [],
  };
}

let registryMutex: Promise<void> = Promise.resolve();

async function withRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = registryMutex;
  registryMutex = prev.then(() => next, () => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeIgnoredWorkspaces(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().replace(/[\\/]+$/, "") || (item.trim() ? "/" : "");
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function sanitizeCustomProjects(raw: unknown): CustomProjectEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomProjectEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.rootPath !== "string" ||
      !item.id.trim() ||
      !item.rootPath.trim()
    ) {
      continue;
    }
    out.push({
      id: item.id,
      name: item.name || path.basename(item.rootPath) || item.rootPath,
      rootPath: item.rootPath,
      addedAt: typeof item.addedAt === "string" ? item.addedAt : "",
    });
  }
  return out;
}

function sanitizeProjectSpaces(
  raw: unknown,
): Record<string, ProjectSpacesConfig> {
  if (!isRecord(raw)) return {};
  const out: Record<string, ProjectSpacesConfig> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key.trim() || !isRecord(val)) continue;
    const folders: ProjectSpaceFolder[] = [];
    if (Array.isArray(val.folders)) {
      for (const f of val.folders) {
        if (!isRecord(f)) continue;
        if (typeof f.id !== "string" || typeof f.path !== "string" || !f.path.trim()) {
          continue;
        }
        folders.push({
          id: f.id,
          name: typeof f.name === "string" && f.name ? f.name : path.basename(f.path),
          path: f.path,
          isGitRepo: Boolean(f.isGitRepo),
          relativePath: typeof f.relativePath === "string" ? f.relativePath : undefined,
          addedAt: typeof f.addedAt === "string" ? f.addedAt : "",
        });
      }
    }
    const composites: CompositeSpace[] = [];
    if (Array.isArray(val.composites)) {
      for (const c of val.composites) {
        if (!isRecord(c)) continue;
        if (
          typeof c.id !== "string" ||
          typeof c.name !== "string" ||
          typeof c.rootPath !== "string" ||
          (c.mode !== "shared-parent" && c.mode !== "composite-mirror") ||
          !Array.isArray(c.members)
        ) {
          continue;
        }
        const members = c.members
          .filter(
            (m): m is Record<string, unknown> =>
              isRecord(m) &&
              typeof m.id === "string" &&
              typeof m.moduleName === "string" &&
              typeof m.sourcePath === "string" &&
              Boolean(m.sourcePath.trim()),
          )
          .map((m) => ({
            id: m.id as string,
            moduleName: sanitizeModuleName(m.moduleName as string),
            sourcePath: m.sourcePath as string,
            isGitRepo: Boolean(m.isGitRepo),
            enabled: m.enabled !== false,
            exportDir: typeof m.exportDir === "string" ? m.exportDir : undefined,
          }));
        composites.push({
          id: c.id,
          name: c.name,
          mode: c.mode,
          rootPath: c.rootPath,
          sharedParentRoot:
            typeof c.sharedParentRoot === "string" ? c.sharedParentRoot : undefined,
          members,
          createdAt: typeof c.createdAt === "string" ? c.createdAt : "",
          updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : "",
        });
      }
    }
    out[key] = {
      folders,
      composites,
      lastActiveRootPath:
        typeof val.lastActiveRootPath === "string" ? val.lastActiveRootPath : undefined,
    };
  }
  return out;
}

function sanitizeExportConfigs(
  raw: unknown,
): Record<string, SpaceExportConfig> {
  if (!isRecord(raw)) return {};
  const out: Record<string, SpaceExportConfig> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key.trim() || !isRecord(val)) continue;
    const moduleExports = Array.isArray(val.moduleExports)
      ? val.moduleExports
          .filter(
            (r): r is Record<string, unknown> =>
              isRecord(r) &&
              typeof r.id === "string" &&
              typeof r.targetDir === "string" &&
              Boolean(r.targetDir.trim()),
          )
          .map((r) => ({
            id: r.id as string,
            label: typeof r.label === "string" ? r.label : "",
            entryPrefix: typeof r.entryPrefix === "string" ? r.entryPrefix : "",
            targetDir: r.targetDir as string,
            enabled: Boolean(r.enabled),
          }))
      : [];
    out[key] = {
      defaultDir:
        typeof val.defaultDir === "string" && val.defaultDir.trim()
          ? val.defaultDir.trim()
          : "docs/wiki",
      format: val.format === "json" ? "json" : "markdown",
      splitByLanguage: Boolean(val.splitByLanguage),
      moduleExports,
    };
  }
  return out;
}

function sanitizeCustomPrompts(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || typeof v !== "string") continue;
    const trimmed = v.trim();
    if (trimmed) {
      out[k] = trimmed.slice(0, 16_384);
    }
  }
  return out;
}

function sanitizeGithubWikiSync(
  raw: unknown,
): Record<string, GithubWikiSyncRecord> {
  if (!isRecord(raw)) return {};
  const out: Record<string, GithubWikiSyncRecord> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || !isRecord(v)) continue;
    out[k] = {
      autoPush: Boolean(v.autoPush),
      lastPushAt: typeof v.lastPushAt === "string" ? v.lastPushAt : null,
      lastPushOk: typeof v.lastPushOk === "boolean" ? v.lastPushOk : null,
      lastPushMessage:
        typeof v.lastPushMessage === "string"
          ? v.lastPushMessage.slice(0, 1000)
          : null,
      lastPushPages:
        typeof v.lastPushPages === "number" && Number.isFinite(v.lastPushPages)
          ? Math.max(0, Math.round(v.lastPushPages))
          : null,
      lastAutoPushRunId:
        typeof v.lastAutoPushRunId === "string" && v.lastAutoPushRunId.trim()
          ? v.lastAutoPushRunId.trim().slice(0, 128)
          : null,
      autoPublishPages: Boolean(v.autoPublishPages),
      lastPagesAt: typeof v.lastPagesAt === "string" ? v.lastPagesAt : null,
      lastPagesOk: typeof v.lastPagesOk === "boolean" ? v.lastPagesOk : null,
      lastPagesUrl:
        typeof v.lastPagesUrl === "string" ? v.lastPagesUrl.slice(0, 500) : null,
      lastPagesMessage:
        typeof v.lastPagesMessage === "string"
          ? v.lastPagesMessage.slice(0, 1000)
          : null,
      lastPagesCount:
        typeof v.lastPagesCount === "number" && Number.isFinite(v.lastPagesCount)
          ? Math.max(0, Math.round(v.lastPagesCount))
          : null,
      lastAutoPagesRunId:
        typeof v.lastAutoPagesRunId === "string" && v.lastAutoPagesRunId.trim()
          ? v.lastAutoPagesRunId.trim().slice(0, 128)
          : null,
    };
  }
  return out;
}

function sanitizeGitSyncRoots(
  raw: unknown,
): Record<string, GitSyncWatcherRecord> {
  if (!isRecord(raw)) return {};
  const out: Record<string, GitSyncWatcherRecord> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || !isRecord(v)) continue;
    const mode =
      v.mode === "in-repo" || v.mode === "git-branch" ? v.mode : "local";
    const role =
      v.role === "reader" || v.role === "publisher" ? v.role : "maintainer";
    out[k] = {
      mode,
      role,
      autoPull: Boolean(v.autoPull),
      autoPush: Boolean(v.autoPush),
      autoCheckRemote: Boolean(v.autoCheckRemote),
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : "",
    };
  }
  return out;
}

function sanitizePushHistory(
  raw: unknown,
): Record<string, WikiPushHistoryRecord[]> {
  if (!isRecord(raw)) return {};
  const out: Record<string, WikiPushHistoryRecord[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || !Array.isArray(v)) continue;
    const items: WikiPushHistoryRecord[] = [];
    for (const entry of v) {
      if (!isRecord(entry)) continue;
      const target =
        entry.target === "github-pages" ||
        entry.target === "github-wiki" ||
        entry.target === "git-sync"
          ? entry.target
          : null;
      const trigger =
        entry.trigger === "manual" ||
        entry.trigger === "auto-job" ||
        entry.trigger === "auto-hook" ||
        entry.trigger === "auto-sync"
          ? entry.trigger
          : "manual";
      const time = typeof entry.time === "string" ? entry.time.trim() : "";
      if (!target || !time) continue;
      items.push({
        id:
          typeof entry.id === "string" && entry.id.trim()
            ? entry.id.trim().slice(0, 128)
            : crypto.randomUUID(),
        time,
        target,
        trigger,
        ok: Boolean(entry.ok),
        changed: typeof entry.changed === "boolean" ? entry.changed : null,
        pages:
          typeof entry.pages === "number" && Number.isFinite(entry.pages)
            ? Math.max(0, Math.round(entry.pages))
            : null,
        branch:
          typeof entry.branch === "string" && entry.branch.trim()
            ? entry.branch.trim().slice(0, 200)
            : null,
        commit:
          typeof entry.commit === "string" && entry.commit.trim()
            ? entry.commit.trim().slice(0, 64)
            : null,
        url:
          typeof entry.url === "string" && entry.url.trim()
            ? entry.url.trim().slice(0, 500)
            : null,
        runId:
          typeof entry.runId === "string" && entry.runId.trim()
            ? entry.runId.trim().slice(0, 128)
            : null,
        durationMs:
          typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs)
            ? Math.max(0, Math.round(entry.durationMs))
            : null,
        message:
          typeof entry.message === "string" ? entry.message.slice(0, 1000) : "",
      });
      if (items.length >= MAX_PUSH_HISTORY_PER_ROOT) break;
    }
    out[k] = items;
  }
  return out;
}

function synthesizeLegacyPushHistory(
  syncRec: GithubWikiSyncRecord | undefined,
): WikiPushHistoryRecord[] {
  if (!syncRec) return [];
  const seeded: WikiPushHistoryRecord[] = [];
  if (syncRec.lastPagesAt) {
    seeded.push({
      id: `legacy-pages-${syncRec.lastPagesAt}`,
      time: syncRec.lastPagesAt,
      target: "github-pages",
      trigger: syncRec.lastAutoPagesRunId ? "auto-hook" : "manual",
      ok: syncRec.lastPagesOk !== false,
      changed: null,
      pages: syncRec.lastPagesCount,
      branch: "gh-pages",
      commit: null,
      url: syncRec.lastPagesUrl,
      runId: syncRec.lastAutoPagesRunId,
      durationMs: null,
      message:
        syncRec.lastPagesMessage ||
        (syncRec.lastPagesOk === false
          ? "GitHub Pages 发布失败"
          : "GitHub Pages 已发布"),
    });
  }
  if (syncRec.lastPushAt) {
    seeded.push({
      id: `legacy-wiki-${syncRec.lastPushAt}`,
      time: syncRec.lastPushAt,
      target: "github-wiki",
      trigger: syncRec.lastAutoPushRunId ? "auto-hook" : "manual",
      ok: syncRec.lastPushOk !== false,
      changed: null,
      pages: syncRec.lastPushPages,
      branch: null,
      commit: null,
      url: null,
      runId: syncRec.lastAutoPushRunId,
      durationMs: null,
      message:
        syncRec.lastPushMessage ||
        (syncRec.lastPushOk === false
          ? "GitHub Wiki 推送失败"
          : "GitHub Wiki 已推送"),
    });
  }
  seeded.sort((a, b) => {
    const ta = Date.parse(a.time);
    const tb = Date.parse(b.time);
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  return seeded;
}

export interface PushHistoryInput {
  target: WikiPushTarget;
  trigger?: WikiPushTrigger;
  ok: boolean;
  changed?: boolean | null;
  pages?: number | null;
  branch?: string | null;
  commit?: string | null;
  url?: string | null;
  runId?: string | null;
  durationMs?: number | null;
  message: string;
  time?: string;
}

function appendPushHistoryUnlocked(
  data: WorkspaceRegistryData,
  canonical: string,
  entry: PushHistoryInput,
): WikiPushHistoryRecord {
  const prevList =
    data.pushHistory[canonical] ??
    synthesizeLegacyPushHistory(data.githubWikiSync[canonical]);
  const rec: WikiPushHistoryRecord = {
    id: crypto.randomUUID(),
    time: entry.time || new Date().toISOString(),
    target: entry.target,
    trigger: entry.trigger ?? "manual",
    ok: Boolean(entry.ok),
    changed: typeof entry.changed === "boolean" ? entry.changed : null,
    pages:
      typeof entry.pages === "number" && Number.isFinite(entry.pages)
        ? Math.max(0, Math.round(entry.pages))
        : null,
    branch: entry.branch?.trim() ? entry.branch.trim().slice(0, 200) : null,
    commit: entry.commit?.trim() ? entry.commit.trim().slice(0, 64) : null,
    url: entry.url?.trim() ? entry.url.trim().slice(0, 500) : null,
    runId: entry.runId?.trim() ? entry.runId.trim().slice(0, 128) : null,
    durationMs:
      typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs)
        ? Math.max(0, Math.round(entry.durationMs))
        : null,
    message: entry.message.slice(0, 1000),
  };
  data.pushHistory[canonical] = [rec, ...prevList].slice(
    0,
    MAX_PUSH_HISTORY_PER_ROOT,
  );
  return rec;
}

async function readRegistryUnlocked(): Promise<WorkspaceRegistryData> {
  const filePath = getRegistryFilePath();
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<WorkspaceRegistryData>;
    return {
      version: 1,
      customProjects: sanitizeCustomProjects(parsed.customProjects),
      ignoredWorkspaces: sanitizeIgnoredWorkspaces(parsed.ignoredWorkspaces),
      projectSpaces: sanitizeProjectSpaces(parsed.projectSpaces),
      exportConfigs: sanitizeExportConfigs(parsed.exportConfigs),
      customPrompts: sanitizeCustomPrompts(parsed.customPrompts),
      githubWikiSync: sanitizeGithubWikiSync(parsed.githubWikiSync),
      gitSyncRoots: sanitizeGitSyncRoots(parsed.gitSyncRoots),
      pushHistory: sanitizePushHistory(parsed.pushHistory),
    };
  } catch {
    return emptyRegistry();
  }
}

async function writeRegistryUnlocked(data: WorkspaceRegistryData): Promise<void> {
  const filePath = getRegistryFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(tmpPath, filePath);
}

export async function readWorkspaceRegistry(): Promise<WorkspaceRegistryData> {
  return withRegistryLock(() => readRegistryUnlocked());
}

function makeCustomPromptKey(canonicalRoot: string, language: string): string {
  const lang = language.trim() || "default";
  return `${canonicalRoot}::${lang}`;
}

export async function getCustomGenerationPrompt(
  rootPath: string,
  language: string,
): Promise<string | null> {
  if (!rootPath.trim()) return null;
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  const val = reg.customPrompts[makeCustomPromptKey(canonical, language)];
  return val?.trim() ? val : null;
}

export async function setCustomGenerationPrompt(
  rootPath: string,
  language: string,
  prompt: string,
): Promise<void> {
  if (!rootPath.trim()) return;
  const canonical = await canonicalizeDir(rootPath);
  const key = makeCustomPromptKey(canonical, language);
  const trimmed = prompt.trim().slice(0, 16_384);
  await updateWorkspaceRegistry((data) => {
    if (trimmed) {
      data.customPrompts[key] = trimmed;
    } else {
      delete data.customPrompts[key];
    }
  });
}

export async function getGithubWikiSyncRecord(
  rootPath: string,
): Promise<GithubWikiSyncRecord> {
  if (!rootPath.trim()) {
    return emptyGithubWikiSyncRecord();
  }
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  return reg.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
}

export async function setGithubWikiAutoPush(
  rootPath: string,
  enabled: boolean,
): Promise<boolean> {
  if (!rootPath.trim()) return false;
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    data.githubWikiSync[canonical] = { ...prev, autoPush: Boolean(enabled) };
  });
  return Boolean(enabled);
}

export async function recordPushHistory(
  rootPath: string,
  entry: PushHistoryInput,
): Promise<void> {
  if (!rootPath.trim()) return;
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((data) => {
    appendPushHistoryUnlocked(data, canonical, entry);
  });
}

export async function getPushHistory(
  rootPath: string,
  limit = MAX_PUSH_HISTORY_PER_ROOT,
): Promise<WikiPushHistoryRecord[]> {
  if (!rootPath.trim()) return [];
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  const list =
    reg.pushHistory[canonical] ??
    synthesizeLegacyPushHistory(reg.githubWikiSync[canonical]);
  const cap = Math.max(1, Math.min(MAX_PUSH_HISTORY_PER_ROOT, limit));
  return list.slice(0, cap);
}

export async function recordGithubWikiPushResult(
  rootPath: string,
  result: {
    ok: boolean;
    message: string;
    pages: number | null;
    changed?: boolean | null;
    trigger?: WikiPushTrigger;
    commit?: string | null;
    branch?: string | null;
    url?: string | null;
    runId?: string | null;
    durationMs?: number | null;
    skipHistory?: boolean;
  },
): Promise<void> {
  if (!rootPath.trim()) return;
  const canonical = await canonicalizeDir(rootPath);
  const now = new Date().toISOString();
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    if (!result.skipHistory) {
      appendPushHistoryUnlocked(data, canonical, {
        time: now,
        target: "github-wiki",
        trigger: result.trigger ?? "manual",
        ok: result.ok,
        changed: result.changed ?? null,
        pages: result.pages,
        branch: result.branch ?? null,
        commit: result.commit ?? null,
        url: result.url ?? null,
        runId: result.runId ?? null,
        durationMs: result.durationMs ?? null,
        message: result.message,
      });
    }
    data.githubWikiSync[canonical] = {
      ...prev,
      lastPushAt: now,
      lastPushOk: result.ok,
      lastPushMessage: result.message.slice(0, 1000),
      lastPushPages: result.pages,
    };
  });
}

export async function setGithubPagesAutoPublish(
  rootPath: string,
  enabled: boolean,
): Promise<boolean> {
  if (!rootPath.trim()) return false;
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    data.githubWikiSync[canonical] = {
      ...prev,
      autoPublishPages: Boolean(enabled),
    };
  });
  return Boolean(enabled);
}

export async function recordGithubPagesPublishResult(
  rootPath: string,
  result: {
    ok: boolean;
    url: string | null;
    message: string;
    pages: number | null;
    changed?: boolean | null;
    trigger?: WikiPushTrigger;
    branch?: string | null;
    commit?: string | null;
    runId?: string | null;
    durationMs?: number | null;
    skipHistory?: boolean;
  },
): Promise<void> {
  if (!rootPath.trim()) return;
  const canonical = await canonicalizeDir(rootPath);
  const now = new Date().toISOString();
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    if (!result.skipHistory) {
      appendPushHistoryUnlocked(data, canonical, {
        time: now,
        target: "github-pages",
        trigger: result.trigger ?? "manual",
        ok: result.ok,
        changed: result.changed ?? null,
        pages: result.pages,
        branch: result.branch ?? "gh-pages",
        commit: result.commit ?? null,
        url: result.url ?? prev.lastPagesUrl,
        runId: result.runId ?? null,
        durationMs: result.durationMs ?? null,
        message: result.message,
      });
    }
    data.githubWikiSync[canonical] = {
      ...prev,
      lastPagesAt: now,
      lastPagesOk: result.ok,
      lastPagesUrl: result.url ? result.url.slice(0, 500) : prev.lastPagesUrl,
      lastPagesMessage: result.message.slice(0, 1000),
      lastPagesCount: result.pages,
    };
  });
}

export async function markGithubWikiAutoPushRun(
  rootPath: string,
  runId: string,
): Promise<void> {
  const trimmed = runId.trim().slice(0, 128);
  if (!rootPath.trim() || !trimmed) return;
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    data.githubWikiSync[canonical] = {
      ...prev,
      lastAutoPushRunId: trimmed,
    };
  });
}

export async function markGithubPagesAutoPublishRun(
  rootPath: string,
  runId: string,
): Promise<void> {
  const trimmed = runId.trim().slice(0, 128);
  if (!rootPath.trim() || !trimmed) return;
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((data) => {
    const prev = data.githubWikiSync[canonical] ?? emptyGithubWikiSyncRecord();
    data.githubWikiSync[canonical] = {
      ...prev,
      lastAutoPagesRunId: trimmed,
    };
  });
}

export async function updateWorkspaceRegistry<T>(
  updater: (data: WorkspaceRegistryData) => Promise<T> | T,
): Promise<{ data: WorkspaceRegistryData; result: T }> {
  return withRegistryLock(async () => {
    const data = await readRegistryUnlocked();
    const result = await updater(data);
    await writeRegistryUnlocked(data);
    return { data, result };
  });
}

export async function upsertCustomProjects(
  projects: Array<{ rootPath: string; name?: string }>,
): Promise<{
  added: CustomProjectEntry[];
  errors: string[];
  customProjects: CustomProjectEntry[];
}> {
  const validated: Array<{ rootPath: string; name: string }> = [];
  const errors: string[] = [];

  for (const item of projects) {
    const raw = item.rootPath.trim();
    if (!raw) continue;
    const canonical = await canonicalizeDir(raw);
    if (!(await isExistingDirectory(canonical))) {
      errors.push(`目录不存在或不可访问: ${raw}`);
      continue;
    }
    const name = item.name?.trim() || path.basename(canonical) || canonical;
    validated.push({ rootPath: canonical, name });
  }

  const { data, result } = await updateWorkspaceRegistry((reg) => {
    const added: CustomProjectEntry[] = [];
    for (const item of validated) {
      const existing = reg.customProjects.find((p) => p.rootPath === item.rootPath);
      if (existing) {
        if (item.name) existing.name = item.name;
        added.push(existing);
      } else {
        const entry: CustomProjectEntry = {
          id: stablePathId(item.rootPath),
          name: item.name,
          rootPath: item.rootPath,
          addedAt: new Date().toISOString(),
        };
        reg.customProjects.push(entry);
        added.push(entry);
      }
    }
    reg.customProjects.sort((a, b) => a.name.localeCompare(b.name));
    return added;
  });

  return {
    added: result,
    errors,
    customProjects: data.customProjects,
  };
}

export async function removeCustomProject(
  id: string,
): Promise<{ ok: boolean; customProjects: CustomProjectEntry[] }> {
  const { data } = await updateWorkspaceRegistry((reg) => {
    reg.customProjects = reg.customProjects.filter((p) => p.id !== id);
  });
  return { ok: true, customProjects: data.customProjects };
}

export async function getGitSyncWatcherRecord(
  rootPath: string,
): Promise<GitSyncWatcherRecord | null> {
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  return reg.gitSyncRoots[canonical] ?? null;
}

export async function upsertGitSyncWatcherRecord(
  rootPath: string,
  record: GitSyncWatcherRecord,
): Promise<GitSyncWatcherRecord> {
  const canonical = await canonicalizeDir(rootPath);
  await updateWorkspaceRegistry((reg) => {
    if (record.mode === "local") {
      delete reg.gitSyncRoots[canonical];
    } else {
      reg.gitSyncRoots[canonical] = record;
    }
  });
  return record;
}

export async function setWorkspaceIgnored(
  rootPath: string,
  ignored: boolean,
): Promise<{
  ok: boolean;
  ignored: boolean;
  rootPath: string;
  ignoredWorkspaces: string[];
}> {
  const rawTrimmed = rootPath.trim();
  if (!rawTrimmed) {
    const reg = await readWorkspaceRegistry();
    return {
      ok: false,
      ignored: false,
      rootPath: "",
      ignoredWorkspaces: reg.ignoredWorkspaces,
    };
  }
  const canonical = await canonicalizeDir(rawTrimmed);
  const resolved = path.resolve(rawTrimmed.replace(/^~(?=$|[\\/])/, os.homedir()));
  const { data } = await updateWorkspaceRegistry((reg) => {
    const next = new Set(reg.ignoredWorkspaces);
    if (ignored) {
      next.add(canonical);
    } else {
      next.delete(canonical);
      next.delete(resolved);
      next.delete(rawTrimmed);
    }
    reg.ignoredWorkspaces = [...next].sort((a, b) => a.localeCompare(b));
  });
  return {
    ok: true,
    ignored: Boolean(ignored),
    rootPath: canonical,
    ignoredWorkspaces: data.ignoredWorkspaces,
  };
}

export async function isWorkspaceIgnored(
  candidatePath: string | undefined,
): Promise<boolean> {
  const raw = candidatePath?.trim();
  if (!raw) return false;
  const reg = await readWorkspaceRegistry();
  if (reg.ignoredWorkspaces.length === 0) return false;
  const canonical = await canonicalizeDir(raw);
  const resolved = path.resolve(raw.replace(/^~(?=$|[\\/])/, os.homedir()));
  for (const ignored of reg.ignoredWorkspaces) {
    if (
      ignored === canonical ||
      ignored === resolved ||
      isInsideDir(ignored, canonical)
    ) {
      return true;
    }
  }
  return false;
}

export async function upsertProjectSpaceFolders(
  projectRootPath: string,
  folders: Array<{ path: string; name?: string }>,
): Promise<{ errors: string[]; spaces: ProjectSpacesConfig }> {
  const canonicalProject = await canonicalizeDir(projectRootPath);
  const validated: Array<{
    canonical: string;
    name: string;
    isGitRepo: boolean;
    relativePath?: string;
  }> = [];
  const errors: string[] = [];

  for (const f of folders) {
    const raw = f.path.trim();
    if (!raw) continue;
    const canonical = await canonicalizeDir(raw);
    if (!(await isExistingDirectory(canonical))) {
      errors.push(`目录不存在: ${raw}`);
      continue;
    }
    if (canonical === canonicalProject) {
      // Project root is always implicit as the primary space.
      continue;
    }
    const gitInfo = await detectGitRepoInfo(canonical);
    const rel = path.relative(canonicalProject, canonical);
    const isInside = Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
    const relativePath = isInside ? rel.replace(/\\/g, "/") : undefined;
    const name = f.name?.trim() || relativePath || path.basename(canonical) || canonical;
    validated.push({
      canonical,
      name,
      isGitRepo: gitInfo.isGitRepo,
      relativePath,
    });
  }

  const { data } = await updateWorkspaceRegistry((reg) => {
    const spaces = reg.projectSpaces[canonicalProject] ?? emptyProjectSpaces();
    for (const item of validated) {
      const existing = spaces.folders.find((x) => x.path === item.canonical);
      if (existing) {
        existing.name = item.name;
        existing.isGitRepo = item.isGitRepo;
        existing.relativePath = item.relativePath;
      } else {
        const entry: ProjectSpaceFolder = {
          id: stablePathId(item.canonical),
          name: item.name,
          path: item.canonical,
          isGitRepo: item.isGitRepo,
          relativePath: item.relativePath,
          addedAt: new Date().toISOString(),
        };
        spaces.folders.push(entry);
      }
    }
    spaces.folders.sort((a, b) => a.name.localeCompare(b.name));
    reg.projectSpaces[canonicalProject] = spaces;
  });

  return {
    errors,
    spaces: data.projectSpaces[canonicalProject] ?? emptyProjectSpaces(),
  };
}

export async function removeProjectSpaceFolder(
  projectRootPath: string,
  folderId: string,
): Promise<ProjectSpacesConfig> {
  const canonicalProject = await canonicalizeDir(projectRootPath);
  const { data } = await updateWorkspaceRegistry((reg) => {
    const spaces = reg.projectSpaces[canonicalProject];
    if (!spaces) return;
    const removed = spaces.folders.find((f) => f.id === folderId);
    spaces.folders = spaces.folders.filter((f) => f.id !== folderId);
    if (removed && spaces.lastActiveRootPath === removed.path) {
      spaces.lastActiveRootPath = canonicalProject;
    }
    reg.projectSpaces[canonicalProject] = spaces;
  });
  return data.projectSpaces[canonicalProject] ?? emptyProjectSpaces();
}

export async function setProjectActiveSpace(
  projectRootPath: string,
  activeRootPath: string,
): Promise<void> {
  const canonicalProject = await canonicalizeDir(projectRootPath);
  const canonicalActive = await canonicalizeDir(activeRootPath);
  await updateWorkspaceRegistry((reg) => {
    const spaces = reg.projectSpaces[canonicalProject] ?? emptyProjectSpaces();
    spaces.lastActiveRootPath = canonicalActive;
    reg.projectSpaces[canonicalProject] = spaces;
  });
}

export async function getSpaceExportConfig(
  rootPath: string,
): Promise<SpaceExportConfig> {
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  return reg.exportConfigs[canonical] ?? defaultSpaceExportConfig();
}

export async function saveSpaceExportConfig(
  rootPath: string,
  config: SpaceExportConfig,
): Promise<SpaceExportConfig> {
  const canonical = await canonicalizeDir(rootPath);
  const normalized: SpaceExportConfig = {
    defaultDir: config.defaultDir.trim() || "docs/wiki",
    format: config.format === "json" ? "json" : "markdown",
    splitByLanguage: Boolean(config.splitByLanguage),
    moduleExports: (config.moduleExports ?? [])
      .map((rule) => ({
        id: rule.id.trim() || crypto.randomUUID().slice(0, 8),
        label: rule.label.trim() || rule.entryPrefix.trim() || "All",
        entryPrefix: rule.entryPrefix.trim().replace(/^\/+|\/+$/g, ""),
        targetDir: rule.targetDir.trim(),
        enabled: Boolean(rule.enabled),
      }))
      .filter((r) => Boolean(r.targetDir)),
  };
  await updateWorkspaceRegistry((reg) => {
    reg.exportConfigs[canonical] = normalized;
  });
  return normalized;
}

export async function findCompositeByRootPath(
  rootPath: string,
): Promise<{ projectRoot: string; composite: CompositeSpace } | null> {
  const canonical = await canonicalizeDir(rootPath);
  const reg = await readWorkspaceRegistry();
  for (const [projectRoot, spaces] of Object.entries(reg.projectSpaces)) {
    for (const composite of spaces.composites ?? []) {
      const compCanonical = await canonicalizeDir(composite.rootPath);
      if (compCanonical === canonical) {
        return { projectRoot, composite };
      }
    }
  }
  return null;
}

/**
 * Recursively scans one or more root directories for nested `.git` repositories
 * and (optionally) direct non-git subdirectories. Never follows symlinks.
 */
const MAX_SCAN_VISITED_DIRS = 2000;
const MAX_SCAN_RESULTS = 500;

export async function scanDirectories(options: {
  paths: string[];
  maxDepth?: number;
  includeNonGitDirectChildren?: boolean;
}): Promise<{ items: ScannedDirectory[]; errors: string[] }> {
  const maxDepth = Math.min(5, Math.max(1, options.maxDepth ?? 3));
  const includeNonGitDirect = options.includeNonGitDirectChildren ?? true;
  const items: ScannedDirectory[] = [];
  const errors: string[] = [];
  const seenPaths = new Set<string>();
  let visitedDirs = 0;
  let limitReached = false;

  for (const rawRoot of options.paths) {
    if (limitReached) break;
    const trimmed = rawRoot.trim();
    if (!trimmed) continue;
    const scanRoot = await canonicalizeDir(trimmed);
    if (!(await isExistingDirectory(scanRoot))) {
      errors.push(`扫描路径不存在: ${trimmed}`);
      continue;
    }

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > maxDepth || limitReached) return;
      visitedDirs += 1;
      if (visitedDirs > MAX_SCAN_VISITED_DIRS || items.length >= MAX_SCAN_RESULTS) {
        limitReached = true;
        return;
      }
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (limitReached || items.length >= MAX_SCAN_RESULTS) {
          limitReached = true;
          return;
        }
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        if (SKIP_SCAN_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith(".") && entry.name !== ".github") continue;

        const childPath = path.join(dir, entry.name);
        const canonicalChild = await canonicalizeDir(childPath);
        if (seenPaths.has(canonicalChild)) continue;

        const gitInfo = await detectGitRepoInfo(canonicalChild);
        const rel = path.relative(scanRoot, canonicalChild).replace(/\\/g, "/");

        if (gitInfo.isGitRepo) {
          seenPaths.add(canonicalChild);
          const hasRwiki = await hasRwikiConfig(canonicalChild);
          items.push({
            path: canonicalChild,
            name: entry.name,
            relativePath: rel,
            scanRoot,
            isGitRepo: true,
            branch: gitInfo.branch,
            hasRwiki,
            depth,
          });
          // Still allow scanning submodules/nested git repos one level deeper if within maxDepth
          if (depth < maxDepth) {
            await walk(canonicalChild, depth + 1);
          }
        } else {
          if (depth === 1 && includeNonGitDirect) {
            seenPaths.add(canonicalChild);
            const hasRwiki = await hasRwikiConfig(canonicalChild);
            items.push({
              path: canonicalChild,
              name: entry.name,
              relativePath: rel,
              scanRoot,
              isGitRepo: false,
              branch: "",
              hasRwiki,
              depth,
            });
          }
          if (depth < maxDepth) {
            await walk(canonicalChild, depth + 1);
          }
        }
      }
    };

    await walk(scanRoot, 1);
  }

  items.sort((a, b) => {
    if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
    return a.relativePath.localeCompare(b.relativePath);
  });

  return { items, errors };
}
