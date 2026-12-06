import * as crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type {
  ModuleExportRule,
  SpaceExportConfig,
  WikiExportResultItem,
} from "../shared/rpc";
import { execRwiki } from "./rwiki";
import {
  canonicalizeDir,
  findCompositeByRootPath,
  getSpaceExportConfig,
} from "./workspace-registry";

export const EXPORT_MARKER_NAME = "rwiki-export.json";

export interface OwnedFileStamp {
  path: string;
  size: number;
  sha256: string;
}

interface ExportedJsonPayload {
  format?: string;
  exported?: string;
  project?: Record<string, unknown>;
  freshness?: Record<string, number>;
  entries?: Array<{
    id?: string;
    kind?: string;
    title?: string;
    summary?: string;
    scope?: string[];
    sources?: Array<{ path?: string }>;
    [key: string]: unknown;
  }>;
  files?: string[];
  owned?: OwnedFileStamp[];
}

export function isInsideDir(parentDir: string, candidateDir: string): boolean {
  const normParent = path.resolve(parentDir);
  const normCandidate = path.resolve(candidateDir);
  if (normCandidate === normParent) return true;
  const rel = path.relative(normParent, normCandidate);
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveExportTargetDir(
  baseRoot: string,
  rawTargetDir: string,
  options?: { splitByLanguage?: boolean; language?: string },
): string {
  const trimmed = rawTargetDir.trim() || "docs/wiki";
  const expanded = trimmed.replace(/^~(?=$|[\\/])/, os.homedir());
  let resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseRoot, expanded);
  if (options?.splitByLanguage && options.language) {
    const safeLang = options.language.replace(/[^A-Za-z0-9._-]/g, "_");
    resolved = path.join(resolved, safeLang);
  }
  return resolved;
}

export async function validateExportTargetDir(
  resolvedTargetDir: string,
  forbiddenRoots: string[],
): Promise<string | null> {
  const canonicalTarget = await canonicalizeDir(resolvedTargetDir);
  for (const root of forbiddenRoots) {
    if (!root) continue;
    const canonicalRoot = await canonicalizeDir(root);
    const rwikiDir = path.join(canonicalRoot, ".rwiki");
    if (isInsideDir(rwikiDir, canonicalTarget)) {
      return `导出目录不能位于 .rwiki/ 内部 (${resolvedTargetDir})，请指定项目内其他目录（如 docs/wiki）或外部绝对路径`;
    }
  }
  return null;
}

function stampBuffer(relPath: string, data: Buffer): OwnedFileStamp {
  return {
    path: relPath.replace(/\\/g, "/"),
    size: data.length,
    sha256: crypto.createHash("sha256").update(data).digest("hex"),
  };
}

async function listRelativeFiles(
  dir: string,
  prefix = "",
): Promise<string[]> {
  const result: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await listRelativeFiles(full, rel)));
    } else if (entry.isFile()) {
      result.push(rel);
    }
  }
  return result.sort();
}

async function listRelativeMarkdownFiles(dir: string): Promise<string[]> {
  const all = await listRelativeFiles(dir);
  return all.filter((rel) => rel.endsWith(".md") && rel !== "index.md");
}

function isValidExportMarker(raw: unknown): raw is ExportedJsonPayload {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as ExportedJsonPayload;
  if (obj.format !== "markdown" && obj.format !== "json") return false;
  if (!Array.isArray(obj.files) || !obj.files.includes(EXPORT_MARKER_NAME)) {
    return false;
  }
  return true;
}

function isSafeRelativeMarkerPath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }
  const parts = normalized.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === "..")) {
    return null;
  }
  return parts.join("/");
}

async function readExistingExportMarker(
  targetDir: string,
): Promise<{
  valid: boolean;
  marker: ExportedJsonPayload | null;
  ownedMap: Map<string, OwnedFileStamp>;
}> {
  const ownedMap = new Map<string, OwnedFileStamp>();
  const markerPath = path.join(targetDir, EXPORT_MARKER_NAME);
  try {
    const st = await fs.lstat(markerPath);
    if (!st.isFile() || st.isSymbolicLink()) {
      return { valid: false, marker: null, ownedMap };
    }
    const text = await fs.readFile(markerPath, "utf8");
    const parsed = JSON.parse(text) as unknown;
    if (!isValidExportMarker(parsed)) {
      return { valid: false, marker: null, ownedMap };
    }
    if (Array.isArray(parsed.owned)) {
      for (const item of parsed.owned) {
        if (
          item &&
          typeof item.path === "string" &&
          typeof item.size === "number" &&
          typeof item.sha256 === "string" &&
          /^[0-9a-f]{64}$/i.test(item.sha256)
        ) {
          const safeRel = isSafeRelativeMarkerPath(item.path);
          if (!safeRel) continue;
          ownedMap.set(safeRel, {
            path: safeRel,
            size: item.size,
            sha256: item.sha256.toLowerCase(),
          });
        }
      }
    }
    return { valid: true, marker: parsed, ownedMap };
  } catch {
    return { valid: false, marker: null, ownedMap };
  }
}

/**
 * Checks whether writing `plannedRelPaths` into `targetDir` would overwrite any
 * existing file that is NOT owned (and unmodified) by a prior RepoWiki export.
 * Returns exact absolute paths of all conflicting files.
 */
export async function findExportConflicts(
  targetDir: string,
  plannedRelPaths: string[],
): Promise<{
  conflicts: string[];
  hasValidMarker: boolean;
  ownedMap: Map<string, OwnedFileStamp>;
}> {
  const { valid: hasValidMarker, ownedMap } =
    await readExistingExportMarker(targetDir);
  const conflicts: string[] = [];

  for (const rawRel of plannedRelPaths) {
    const safeRel = isSafeRelativeMarkerPath(rawRel);
    if (!safeRel) {
      conflicts.push(path.resolve(targetDir, rawRel));
      continue;
    }
    const rel = safeRel;
    const fullPath = path.join(targetDir, ...rel.split("/"));
    let st;
    try {
      st = await fs.lstat(fullPath);
    } catch {
      // Does not exist yet -> safe to create
      continue;
    }

    // RepoWiki's own valid export marker may be updated safely
    if (rel === EXPORT_MARKER_NAME && hasValidMarker && st.isFile() && !st.isSymbolicLink()) {
      continue;
    }

    // Symlinks or non-regular files at a planned target are never safely owned
    if (!st.isFile() || st.isSymbolicLink()) {
      conflicts.push(fullPath);
      continue;
    }

    const stamp = ownedMap.get(rel);
    if (!hasValidMarker || !stamp) {
      conflicts.push(fullPath);
      continue;
    }

    // Verify file has not been modified by the user since RepoWiki exported it
    if (st.size !== stamp.size) {
      conflicts.push(fullPath);
      continue;
    }
    try {
      const existingBuf = await fs.readFile(fullPath);
      const actualSha = crypto
        .createHash("sha256")
        .update(existingBuf)
        .digest("hex")
        .toLowerCase();
      if (actualSha !== stamp.sha256) {
        conflicts.push(fullPath);
      }
    } catch {
      conflicts.push(fullPath);
    }
  }

  return {
    conflicts: [...new Set(conflicts)].sort(),
    hasValidMarker,
    ownedMap,
  };
}

/**
 * Matches a knowledge entry (by entry ID and optional raw Markdown content) against
 * a module export rule's entryPrefix.
 */
function matchesModuleRule(
  entryId: string,
  entryPrefix: string,
  rawMarkdown?: string,
): boolean {
  const cleanPrefix = entryPrefix.trim().replace(/^\/+|\/+$/g, "");
  if (!cleanPrefix || cleanPrefix === "*") return true;
  const normId = entryId.replace(/^\/+|\/+$/g, "");
  if (normId === cleanPrefix || normId.startsWith(`${cleanPrefix}/`)) {
    return true;
  }
  if (rawMarkdown) {
    const endFm = rawMarkdown.startsWith("---\n")
      ? rawMarkdown.indexOf("\n---\n", 4)
      : -1;
    if (endFm > 0) {
      const fm = rawMarkdown.slice(4, endFm);
      if (
        fm.includes(` ${cleanPrefix}/`) ||
        fm.includes(`'${cleanPrefix}/`) ||
        fm.includes(`"${cleanPrefix}/`) ||
        fm.includes(`path: ${cleanPrefix}/`)
      ) {
        return true;
      }
    }
  }
  return false;
}

function extractTitleAndSummary(
  rawMarkdown: string,
  fallbackId: string,
): { title: string; summary: string } {
  if (!rawMarkdown.startsWith("---\n")) {
    return { title: fallbackId, summary: "" };
  }
  const end = rawMarkdown.indexOf("\n---\n", 4);
  if (end === -1) return { title: fallbackId, summary: "" };
  const fm = rawMarkdown.slice(4, end);
  const titleMatch = fm.match(/^title:\s*['"]?(.+?)['"]?\s*$/m);
  const summaryMatch = fm.match(/^summary:\s*['"]?(.+?)['"]?\s*$/m);
  return {
    title: titleMatch?.[1]?.trim() || fallbackId,
    summary: summaryMatch?.[1]?.trim() || "",
  };
}

const DARWIN_SYSTEM_SYMLINK_ROOTS = new Set(["/tmp", "/var", "/etc"]);

export interface ExportRootSafetyOptions {
  baseRoot?: string;
  rawTargetDir?: string;
  selectedBaseDir?: string;
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === code;
}

function commonAncestorDir(a: string, b: string): string {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  const rootA = path.parse(pa).root;
  const rootB = path.parse(pb).root;
  if (rootA !== rootB) return rootB;
  const partsA = pa.slice(rootA.length).split(path.sep).filter(Boolean);
  const partsB = pb.slice(rootB.length).split(path.sep).filter(Boolean);
  const shared: string[] = [];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    if (partsA[i] !== partsB[i]) break;
    shared.push(partsA[i]!);
  }
  return path.join(rootB, ...shared);
}

async function checkSegmentsForSymlinks(
  startDir: string,
  targetPath: string,
): Promise<string | null> {
  const normStart = path.resolve(startDir);
  const normEnd = path.resolve(targetPath);
  const rel = path.relative(normStart, normEnd);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  const segments = rel.split(path.sep).filter(Boolean);
  let cur = normStart;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    const isDarwinRootAlias =
      process.platform === "darwin" && DARWIN_SYSTEM_SYMLINK_ROOTS.has(cur);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink() && !isDarwinRootAlias) {
        return `导出已拒绝：导出路径包含符号链接目录 (${cur})，禁止跟随符号链接写入`;
      }
      if (!st.isDirectory() && !isDarwinRootAlias) {
        return `导出已拒绝：导出路径包含非目录 (${cur})`;
      }
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) break;
      return `导出已拒绝：无法检查导出目录 (${cur})`;
    }
  }
  return null;
}

/**
 * Verifies that the selected export root directory (and any existing parent
 * segments along the path) is not a symbolic link or non-directory.
 * Never confirmable — always a hard rejection.
 */
export async function assertSafeTargetDirRoot(
  resolvedDir: string,
  opts?: ExportRootSafetyOptions,
): Promise<string | null> {
  const normTarget = path.resolve(resolvedDir);
  const walkStartFor = (dest: string): string => {
    if (opts?.baseRoot) {
      const normBase = path.resolve(opts.baseRoot);
      if (isInsideDir(normBase, dest)) return normBase;
      return commonAncestorDir(normBase, dest);
    }
    return path.parse(dest).root;
  };

  if (opts?.selectedBaseDir) {
    const normSelected = path.resolve(opts.selectedBaseDir);
    if (normSelected !== normTarget) {
      const selSegErr = await checkSegmentsForSymlinks(
        walkStartFor(normSelected),
        normSelected,
      );
      if (selSegErr) return selSegErr;
      try {
        const st = await fs.lstat(normSelected);
        if (st.isSymbolicLink()) {
          return `导出已拒绝：所选导出目录是符号链接 (${normSelected})，禁止跟随符号链接写入`;
        }
        if (!st.isDirectory()) {
          return `导出已拒绝：所选导出路径已存在且不是目录 (${normSelected})`;
        }
      } catch (err) {
        if (!isErrnoCode(err, "ENOENT")) {
          return `导出已拒绝：无法检查所选导出目录 (${normSelected})`;
        }
      }
    }
  }

  // Walk ALL existing intermediate segments along normTarget (catches ../symlink-dir/sub/out and /abs/symlink/sub/out)
  const targetSegErr = await checkSegmentsForSymlinks(
    walkStartFor(normTarget),
    normTarget,
  );
  if (targetSegErr) return targetSegErr;

  // Check resolvedDir itself, or if it does not exist yet, its deepest existing ancestor.
  let targetExists = false;
  try {
    const st = await fs.lstat(normTarget);
    targetExists = true;
    if (st.isSymbolicLink()) {
      return `导出已拒绝：目标导出目录是符号链接 (${normTarget})，禁止跟随符号链接写入`;
    }
    if (!st.isDirectory()) {
      return `导出已拒绝：目标导出路径已存在且不是目录 (${normTarget})`;
    }
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT")) {
      return `导出已拒绝：无法检查目标导出目录 (${normTarget})`;
    }
  }

  if (!targetExists) {
    let cur = path.dirname(normTarget);
    while (true) {
      try {
        const st = await fs.lstat(cur);
        const isDarwinRootAlias =
          process.platform === "darwin" && DARWIN_SYSTEM_SYMLINK_ROOTS.has(cur);
        if (st.isSymbolicLink() && !isDarwinRootAlias) {
          return `导出已拒绝：目标导出目录的父目录是符号链接 (${cur})，禁止跟随符号链接写入`;
        }
        if (!st.isDirectory() && !isDarwinRootAlias) {
          return `导出已拒绝：目标导出目录的父路径不是目录 (${cur})`;
        }
        break;
      } catch (err) {
        if (!isErrnoCode(err, "ENOENT")) {
          return `导出已拒绝：无法检查导出父目录 (${cur})`;
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  if (opts?.selectedBaseDir) {
    const normSelected = path.resolve(opts.selectedBaseDir);
    if (normSelected !== normTarget) {
      const canonicalSelected = await canonicalizeDir(normSelected);
      const canonicalTarget = await canonicalizeDir(normTarget);
      if (!isInsideDir(canonicalSelected, canonicalTarget)) {
        return `导出已拒绝：目标目录解析到所选导出目录之外 (${normTarget} -> ${canonicalTarget})`;
      }
    }
  }

  return null;
}

/**
 * Hard safety check for EVERY planned output path in `targetDir`.
 * Rejects symbolic links in any destination file or parent directory,
 * non-regular target files, unsafe relative paths, or any path that
 * resolves outside the canonical selected export folder.
 *
 * Runs unconditionally for both whole-space and module exports,
 * including after overwrite confirmation (`allowOverwrite: true`).
 */
export async function assertSafeExportPaths(
  targetDir: string,
  plannedRelPaths: string[],
  rootOpts?: ExportRootSafetyOptions,
): Promise<string | null> {
  const rootErr = await assertSafeTargetDirRoot(targetDir, rootOpts);
  if (rootErr) return rootErr;

  const normTarget = path.resolve(targetDir);
  const canonicalTarget = await canonicalizeDir(normTarget);

  for (const rawRel of plannedRelPaths) {
    const safeRel = isSafeRelativeMarkerPath(rawRel);
    if (!safeRel) {
      return `导出已拒绝：包含非法导出路径 (${rawRel})`;
    }
    const parts = safeRel.split("/");

    // Walk every intermediate parent directory segment inside targetDir
    let cur = normTarget;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = path.join(cur, parts[i]);
      let exists = false;
      try {
        const st = await fs.lstat(cur);
        exists = true;
        if (st.isSymbolicLink()) {
          return `导出已拒绝：目标父目录是符号链接 (${cur})，禁止跟随符号链接写入`;
        }
        if (!st.isDirectory()) {
          return `导出已拒绝：目标父路径已存在且不是目录 (${cur})`;
        }
      } catch (err) {
        if (!isErrnoCode(err, "ENOENT")) {
          return `导出已拒绝：无法检查目标父目录 (${cur})`;
        }
      }
      if (exists) {
        const canonicalCur = await canonicalizeDir(cur);
        if (
          canonicalCur === canonicalTarget ||
          !isInsideDir(canonicalTarget, canonicalCur)
        ) {
          return `导出已拒绝：目标父目录解析到导出目录之外 (${cur} -> ${canonicalCur})`;
        }
      } else {
        // Parent does not exist yet; remaining nested dirs do not exist either
        break;
      }
    }

    // Check destination file leaf itself
    const fullPath = path.join(normTarget, ...parts);
    try {
      const st = await fs.lstat(fullPath);
      if (st.isSymbolicLink()) {
        return `导出已拒绝：目标文件是符号链接 (${fullPath})，禁止跟随符号链接覆盖目标`;
      }
      if (!st.isFile()) {
        return `导出已拒绝：目标路径已存在且不是普通文件 (${fullPath})`;
      }
    } catch (err) {
      if (!isErrnoCode(err, "ENOENT")) {
        return `导出已拒绝：无法检查目标文件 (${fullPath})`;
      }
    }

    const canonicalLeaf = await canonicalizeDir(fullPath);
    if (
      canonicalLeaf === canonicalTarget ||
      !isInsideDir(canonicalTarget, canonicalLeaf)
    ) {
      return `导出已拒绝：目标文件解析到导出目录之外 (${fullPath} -> ${canonicalLeaf})`;
    }
  }

  return null;
}

async function ensureSafeTargetRootExists(
  targetDir: string,
  rootOpts?: ExportRootSafetyOptions,
): Promise<string> {
  const rootErr = await assertSafeTargetDirRoot(targetDir, rootOpts);
  if (rootErr) throw new Error(rootErr);
  await fs.mkdir(targetDir, { recursive: true });
  const postErr = await assertSafeTargetDirRoot(targetDir, rootOpts);
  if (postErr) throw new Error(postErr);
  return fs.realpath(targetDir);
}

async function writeFileNoFollow(
  targetDir: string,
  rel: string,
  data: Buffer,
  opts: {
    exclusive: boolean;
    rootOpts?: ExportRootSafetyOptions;
  },
): Promise<void> {
  const safeRel = isSafeRelativeMarkerPath(rel);
  if (!safeRel) {
    throw new Error(`导出已拒绝：包含非法导出路径 (${rel})`);
  }
  const safetyErr = await assertSafeExportPaths(
    targetDir,
    [safeRel],
    opts.rootOpts,
  );
  if (safetyErr) {
    throw new Error(safetyErr);
  }

  const normTarget = path.resolve(targetDir);
  const canonicalTarget = await ensureSafeTargetRootExists(
    normTarget,
    opts.rootOpts,
  );

  const parts = safeRel.split("/");
  let cur = normTarget;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = path.join(cur, parts[i]);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`导出已拒绝：目标父目录是符号链接 (${cur})`);
      }
      if (!st.isDirectory()) {
        throw new Error(`导出已拒绝：目标父路径不是目录 (${cur})`);
      }
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) {
        await fs.mkdir(cur);
      } else {
        throw err;
      }
    }
    const realCur = await fs.realpath(cur);
    if (realCur === canonicalTarget || !isInsideDir(canonicalTarget, realCur)) {
      throw new Error(
        `导出已拒绝：目标父目录解析到导出目录之外 (${cur} -> ${realCur})`,
      );
    }
  }

  const dstPath = path.join(normTarget, ...parts);
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    (opts.exclusive ? fsConstants.O_EXCL : fsConstants.O_TRUNC) |
    noFollow;

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(dstPath, flags, 0o644);
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new Error(`导出已拒绝：目标路径不是普通文件 (${dstPath})`);
    }
    let offset = 0;
    while (offset < data.length) {
      const { bytesWritten } = await handle.write(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (bytesWritten <= 0) {
        throw new Error(`写入导出文件失败 (${dstPath})`);
      }
      offset += bytesWritten;
    }
  } catch (err) {
    if (isErrnoCode(err, "ELOOP")) {
      throw new Error(
        `导出已拒绝：目标文件是符号链接 (${dstPath})，禁止跟随符号链接覆盖目标`,
      );
    }
    throw err;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function copyStagedFilesSafely(
  stageDir: string,
  targetDir: string,
  relPaths: string[],
  opts: {
    exclusive: boolean;
    rootOpts?: ExportRootSafetyOptions;
  },
): Promise<void> {
  const safetyErr = await assertSafeExportPaths(
    targetDir,
    relPaths,
    opts.rootOpts,
  );
  if (safetyErr) {
    throw new Error(safetyErr);
  }
  await ensureSafeTargetRootExists(targetDir, opts.rootOpts);
  for (const rel of relPaths) {
    const src = path.join(stageDir, ...rel.split("/"));
    const data = await fs.readFile(src);
    await writeFileNoFollow(targetDir, rel, data, opts);
  }
}

export async function runWikiExport(params: {
  rwikiBinPath: string;
  rootPath: string;
  effectiveRoot: string;
  effectiveLanguage: string;
  mode: "whole" | "modules";
  targetDirOverride?: string;
  formatOverride?: "markdown" | "json";
  splitByLanguageOverride?: boolean;
  moduleRuleIds?: string[];
  allowOverwrite?: boolean;
}): Promise<{
  ok: boolean;
  targetDir: string;
  message: string;
  results: WikiExportResultItem[];
  requiresConfirmation?: boolean;
  conflictingFiles?: string[];
}> {
  const savedConfig: SpaceExportConfig = await getSpaceExportConfig(params.rootPath);
  const format = params.formatOverride ?? savedConfig.format ?? "markdown";
  const splitByLanguage =
    params.splitByLanguageOverride ?? savedConfig.splitByLanguage ?? false;
  const allowOverwrite = Boolean(params.allowOverwrite);
  const forbiddenRoots = [params.rootPath, params.effectiveRoot];

  // Mode 1: Whole-space export — stage first, hard-reject symlinks/out-of-folder paths, check ownership/conflicts, write with O_NOFOLLOW
  if (params.mode === "whole") {
    const rawTarget =
      params.targetDirOverride?.trim() || savedConfig.defaultDir || "docs/wiki";
    const selectedBaseDir = resolveExportTargetDir(params.rootPath, rawTarget);
    const resolvedDir = resolveExportTargetDir(params.rootPath, rawTarget, {
      splitByLanguage,
      language: params.effectiveLanguage,
    });
    const rootOpts: ExportRootSafetyOptions = {
      baseRoot: params.rootPath,
      rawTargetDir: rawTarget,
      selectedBaseDir,
    };
    const validationErr =
      (await validateExportTargetDir(resolvedDir, forbiddenRoots)) ??
      (await assertSafeTargetDirRoot(resolvedDir, rootOpts));
    if (validationErr) {
      return {
        ok: false,
        targetDir: resolvedDir,
        message: validationErr,
        results: [
          {
            id: "whole",
            label: "全部文档",
            entryPrefix: "",
            targetDir: resolvedDir,
            ok: false,
            entries: 0,
            message: validationErr,
          },
        ],
      };
    }

    const tmpStageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "rwiki-whole-export-"),
    );
    try {
      // Stage into isolated empty temp directory to determine exact planned outputs
      const stageRes = await execRwiki(
        params.rwikiBinPath,
        [
          "-C",
          params.effectiveRoot,
          "export",
          "--to",
          tmpStageDir,
          "--format",
          format,
        ],
        { timeoutMs: 30_000, allowNonZero: true },
      );
      if (stageRes.exitCode !== 0) {
        const msg = (stageRes.stderr || stageRes.stdout).trim() || "导出失败";
        return {
          ok: false,
          targetDir: resolvedDir,
          message: msg,
          results: [
            {
              id: "whole",
              label: "全部文档",
              entryPrefix: "",
              targetDir: resolvedDir,
              ok: false,
              entries: 0,
              message: msg,
            },
          ],
        };
      }

      const plannedFiles = await listRelativeFiles(tmpStageDir);

      // Unconditional hard rejection of symlinks and out-of-folder destinations
      // (applies both before AND after overwrite confirmation).
      const safetyErr = await assertSafeExportPaths(
        resolvedDir,
        plannedFiles,
        rootOpts,
      );
      if (safetyErr) {
        return {
          ok: false,
          targetDir: resolvedDir,
          message: safetyErr,
          results: [
            {
              id: "whole",
              label: "全部文档",
              entryPrefix: "",
              targetDir: resolvedDir,
              ok: false,
              entries: 0,
              message: safetyErr,
            },
          ],
        };
      }

      const { conflicts, hasValidMarker } = await findExportConflicts(
        resolvedDir,
        plannedFiles,
      );

      if (conflicts.length > 0 && !allowOverwrite) {
        const msg = `导出已中止：目标目录包含 ${conflicts.length} 个非 RepoWiki 拥有或已被修改的文件，请确认是否覆盖`;
        return {
          ok: false,
          targetDir: resolvedDir,
          message: msg,
          requiresConfirmation: true,
          conflictingFiles: conflicts,
          results: [
            {
              id: "whole",
              label: "全部文档",
              entryPrefix: "",
              targetDir: resolvedDir,
              ok: false,
              entries: 0,
              message: msg,
            },
          ],
        };
      }

      try {
        const exclusive = !hasValidMarker && !allowOverwrite && conflicts.length === 0;
        await copyStagedFilesSafely(tmpStageDir, resolvedDir, plannedFiles, {
          exclusive,
          rootOpts,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "导出写入失败";
        return {
          ok: false,
          targetDir: resolvedDir,
          message: msg,
          results: [
            {
              id: "whole",
              label: "全部文档",
              entryPrefix: "",
              targetDir: resolvedDir,
              ok: false,
              entries: 0,
              message: msg,
            },
          ],
        };
      }

      let exportedCount = 0;
      try {
        if (format === "json") {
          const jsonRaw = await fs.readFile(
            path.join(tmpStageDir, "knowledge.json"),
            "utf8",
          );
          const parsed = JSON.parse(jsonRaw) as ExportedJsonPayload;
          exportedCount = Array.isArray(parsed.entries)
            ? parsed.entries.length
            : 0;
        } else {
          const markerRaw = await fs.readFile(
            path.join(tmpStageDir, EXPORT_MARKER_NAME),
            "utf8",
          );
          const marker = JSON.parse(markerRaw) as ExportedJsonPayload;
          exportedCount = Array.isArray(marker.entries)
            ? marker.entries.length
            : Array.isArray(marker.files)
              ? marker.files.filter(
                  (f) => f.endsWith(".md") && f !== "index.md",
                ).length
              : 0;
        }
      } catch {
        // non-fatal
      }

      const msg = `已导出 ${exportedCount > 0 ? `${exportedCount} 篇文档` : "Wiki"}到 ${resolvedDir}`;
      return {
        ok: true,
        targetDir: resolvedDir,
        message: msg,
        results: [
          {
            id: "whole",
            label: "全部文档",
            entryPrefix: "",
            targetDir: resolvedDir,
            ok: true,
            entries: exportedCount,
            message: msg,
          },
        ],
      };
    } finally {
      await fs.rm(tmpStageDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Mode 2: Module-level export — stage via `rwiki export` once, preflight conflicts for ALL rules, then write
  let rules: ModuleExportRule[] = savedConfig.moduleExports ?? [];
  const compositeInfo = await findCompositeByRootPath(params.rootPath);
  if (rules.length === 0 && compositeInfo) {
    rules = compositeInfo.composite.members
      .filter((m) => m.enabled && m.exportDir?.trim())
      .map((m) => ({
        id: `member-${m.id}`,
        label: m.moduleName,
        entryPrefix: m.moduleName,
        targetDir: m.exportDir!.trim(),
        enabled: true,
      }));
  }

  const selectedRules = params.moduleRuleIds?.length
    ? rules.filter((r) => params.moduleRuleIds!.includes(r.id))
    : rules.filter((r) => r.enabled);

  if (selectedRules.length === 0) {
    return {
      ok: false,
      targetDir: "",
      message: "尚未配置或启用任何模块导出规则，请先添加模块导出目标目录",
      results: [],
    };
  }

  const tmpStageDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "rwiki-mod-export-"),
  );
  try {
    const stageRes = await execRwiki(
      params.rwikiBinPath,
      [
        "-C",
        params.effectiveRoot,
        "export",
        "--to",
        tmpStageDir,
        "--format",
        format,
      ],
      { timeoutMs: 30_000, allowNonZero: true },
    );
    if (stageRes.exitCode !== 0) {
      const msg = (stageRes.stderr || stageRes.stdout).trim() || "导出暂存失败";
      return { ok: false, targetDir: "", message: msg, results: [] };
    }

    let stageMarker: ExportedJsonPayload = {};
    try {
      const rawMarker = await fs.readFile(
        path.join(tmpStageDir, EXPORT_MARKER_NAME),
        "utf8",
      );
      stageMarker = JSON.parse(rawMarker) as ExportedJsonPayload;
    } catch {
      stageMarker = {};
    }

    let stageKnowledge: ExportedJsonPayload = stageMarker;
    if (format === "json") {
      try {
        const rawKnowledge = await fs.readFile(
          path.join(tmpStageDir, "knowledge.json"),
          "utf8",
        );
        stageKnowledge = JSON.parse(rawKnowledge) as ExportedJsonPayload;
      } catch {
        stageKnowledge = stageMarker;
      }
    }

    const mdFiles =
      format === "markdown" ? await listRelativeMarkdownFiles(tmpStageDir) : [];
    const mdContents = new Map<string, string>();
    for (const rel of mdFiles) {
      mdContents.set(
        rel,
        await fs.readFile(path.join(tmpStageDir, rel), "utf8"),
      );
    }

    interface PlannedModuleWrite {
      rule: ModuleExportRule;
      resolvedDir: string;
      rootOpts: ExportRootSafetyOptions;
      validationErr: string | null;
      filesToWrite: Array<{ rel: string; data: Buffer }>;
      entryCount: number;
      conflicts: string[];
      hasValidMarker: boolean;
    }

    const plans: PlannedModuleWrite[] = [];
    const allConflicts: string[] = [];

    // Phase 1: Plan every file, hard-reject symlinks/out-of-folder targets, & check conflicts BEFORE writing anything
    for (const rule of selectedRules) {
      const matchingMember = compositeInfo?.composite.members.find(
        (m) =>
          m.moduleName === rule.entryPrefix || `member-${m.id}` === rule.id,
      );
      const baseRoot = matchingMember?.sourcePath || params.rootPath;
      const selectedBaseDir = resolveExportTargetDir(baseRoot, rule.targetDir);
      const resolvedDir = resolveExportTargetDir(baseRoot, rule.targetDir, {
        splitByLanguage,
        language: params.effectiveLanguage,
      });
      const rootOpts: ExportRootSafetyOptions = {
        baseRoot,
        rawTargetDir: rule.targetDir,
        selectedBaseDir,
      };

      const validationErr =
        (await validateExportTargetDir(resolvedDir, [
          ...forbiddenRoots,
          baseRoot,
        ])) ?? (await assertSafeTargetDirRoot(resolvedDir, rootOpts));
      if (validationErr) {
        plans.push({
          rule,
          resolvedDir,
          rootOpts,
          validationErr,
          filesToWrite: [],
          entryCount: 0,
          conflicts: [],
          hasValidMarker: false,
        });
        continue;
      }

      const filesToWrite: Array<{ rel: string; data: Buffer }> = [];
      let entryCount = 0;

      if (format === "json") {
        const allEntries = Array.isArray(stageKnowledge.entries)
          ? stageKnowledge.entries
          : [];
        const matchedEntries = allEntries.filter((e) => {
          const eid = String(e.id ?? "");
          if (matchesModuleRule(eid, rule.entryPrefix)) return true;
          const cleanPrefix = rule.entryPrefix.trim().replace(/^\/+|\/+$/g, "");
          if (!cleanPrefix) return true;
          const scopes = Array.isArray(e.scope) ? e.scope : [];
          if (
            scopes.some((s) => s.replace(/^\//, "").startsWith(`${cleanPrefix}/`))
          ) {
            return true;
          }
          const sources = Array.isArray(e.sources) ? e.sources : [];
          return sources.some((s) =>
            String(s?.path ?? "")
              .replace(/^\//, "")
              .startsWith(`${cleanPrefix}/`),
          );
        });
        entryCount = matchedEntries.length;
        const subset = {
          ...stageKnowledge,
          moduleFilter: rule.entryPrefix || "*",
          entries: matchedEntries,
        };
        const knowledgeBuf = Buffer.from(
          JSON.stringify(subset, null, 2) + "\n",
          "utf8",
        );
        filesToWrite.push({ rel: "knowledge.json", data: knowledgeBuf });
        const owned: OwnedFileStamp[] = [
          stampBuffer("knowledge.json", knowledgeBuf),
        ];
        const markerBuf = Buffer.from(
          JSON.stringify(
            {
              format: "json",
              exported: stageMarker.exported ?? new Date().toISOString(),
              moduleFilter: rule.entryPrefix || "*",
              label: rule.label,
              files: ["knowledge.json", EXPORT_MARKER_NAME],
              owned,
            },
            null,
            2,
          ) + "\n",
          "utf8",
        );
        filesToWrite.push({ rel: EXPORT_MARKER_NAME, data: markerBuf });
      } else {
        const matchedRels: string[] = [];
        for (const rel of mdFiles) {
          const entryId = rel.replace(/\.md$/, "");
          const content = mdContents.get(rel) ?? "";
          if (matchesModuleRule(entryId, rule.entryPrefix, content)) {
            matchedRels.push(rel);
          }
        }
        entryCount = matchedRels.length;

        const indexLines = [
          `# ${rule.label} Wiki`,
          "",
          `Exported from RepoWiki (${params.effectiveLanguage}) · ${matchedRels.length} entries.`,
          "",
        ];
        const writtenFiles: string[] = [];
        const owned: OwnedFileStamp[] = [];

        for (const rel of matchedRels) {
          const content = mdContents.get(rel) ?? "";
          const buf = Buffer.from(content, "utf8");
          filesToWrite.push({ rel, data: buf });
          writtenFiles.push(rel);
          owned.push(stampBuffer(rel, buf));
          const entryId = rel.replace(/\.md$/, "");
          const { title, summary } = extractTitleAndSummary(content, entryId);
          indexLines.push(
            summary
              ? `- [${title}](${rel}): ${summary}`
              : `- [${title}](${rel})`,
          );
        }

        const indexBuf = Buffer.from(indexLines.join("\n") + "\n", "utf8");
        filesToWrite.push({ rel: "index.md", data: indexBuf });
        writtenFiles.push("index.md");
        owned.push(stampBuffer("index.md", indexBuf));
        writtenFiles.push(EXPORT_MARKER_NAME);

        const markerBuf = Buffer.from(
          JSON.stringify(
            {
              format: "markdown",
              exported: stageMarker.exported ?? new Date().toISOString(),
              moduleFilter: rule.entryPrefix || "*",
              label: rule.label,
              files: writtenFiles,
              owned,
            },
            null,
            2,
          ) + "\n",
          "utf8",
        );
        filesToWrite.push({ rel: EXPORT_MARKER_NAME, data: markerBuf });
      }

      // Unconditional hard rejection of symlinks and out-of-folder destinations
      // (applies both before AND after overwrite confirmation).
      const safetyErr = await assertSafeExportPaths(
        resolvedDir,
        filesToWrite.map((f) => f.rel),
        rootOpts,
      );
      if (safetyErr) {
        plans.push({
          rule,
          resolvedDir,
          rootOpts,
          validationErr: safetyErr,
          filesToWrite: [],
          entryCount: 0,
          conflicts: [],
          hasValidMarker: false,
        });
        continue;
      }

      const { conflicts, hasValidMarker } = await findExportConflicts(
        resolvedDir,
        filesToWrite.map((f) => f.rel),
      );
      allConflicts.push(...conflicts);

      plans.push({
        rule,
        resolvedDir,
        rootOpts,
        validationErr: null,
        filesToWrite,
        entryCount,
        conflicts,
        hasValidMarker,
      });
    }

    // Hard-reject immediately if any rule targets a forbidden, symlinked, or out-of-folder path
    // (never offer overwrite confirmation and write zero files).
    const firstHardErrPlan = plans.find((p) => p.validationErr !== null);
    if (firstHardErrPlan) {
      const results: WikiExportResultItem[] = plans.map((p) => ({
        id: p.rule.id,
        label: p.rule.label,
        entryPrefix: p.rule.entryPrefix,
        targetDir: p.resolvedDir,
        ok: false,
        entries: 0,
        message: p.validationErr ?? "导出已中止：其他模块存在非法或符号链接目标路径",
      }));
      return {
        ok: false,
        targetDir: firstHardErrPlan.resolvedDir,
        message: firstHardErrPlan.validationErr!,
        results,
      };
    }

    const uniqueConflicts = [...new Set(allConflicts)].sort();
    if (uniqueConflicts.length > 0 && !allowOverwrite) {
      const results: WikiExportResultItem[] = plans.map((p) => ({
        id: p.rule.id,
        label: p.rule.label,
        entryPrefix: p.rule.entryPrefix,
        targetDir: p.resolvedDir,
        ok: false,
        entries: 0,
        message:
          p.conflicts.length > 0
            ? `存在 ${p.conflicts.length} 个冲突文件，已停止写入`
            : "等待覆盖确认",
      }));
      return {
        ok: false,
        targetDir: plans[0]?.resolvedDir ?? "",
        message: `导出已中止：目标目录包含 ${uniqueConflicts.length} 个非 RepoWiki 拥有或已被修改的文件，请确认是否覆盖`,
        requiresConfirmation: true,
        conflictingFiles: uniqueConflicts,
        results,
      };
    }

    // Phase 2: Write files with O_NOFOLLOW (all paths verified safe, conflicts either empty or confirmed)
    const results: WikiExportResultItem[] = [];
    for (const plan of plans) {
      try {
        const safetyErr = await assertSafeExportPaths(
          plan.resolvedDir,
          plan.filesToWrite.map((f) => f.rel),
          plan.rootOpts,
        );
        if (safetyErr) {
          throw new Error(safetyErr);
        }
        await ensureSafeTargetRootExists(plan.resolvedDir, plan.rootOpts);
        const exclusive =
          !plan.hasValidMarker && !allowOverwrite && plan.conflicts.length === 0;
        for (const file of plan.filesToWrite) {
          await writeFileNoFollow(plan.resolvedDir, file.rel, file.data, {
            exclusive,
            rootOpts: plan.rootOpts,
          });
        }

        results.push({
          id: plan.rule.id,
          label: plan.rule.label,
          entryPrefix: plan.rule.entryPrefix,
          targetDir: plan.resolvedDir,
          ok: true,
          entries: plan.entryCount,
          message:
            format === "json"
              ? `已导出 ${plan.entryCount} 条 JSON 词条到 ${plan.resolvedDir}`
              : `已导出 ${plan.entryCount} 篇文档到 ${plan.resolvedDir}`,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "模块导出写入失败";
        results.push({
          id: plan.rule.id,
          label: plan.rule.label,
          entryPrefix: plan.rule.entryPrefix,
          targetDir: plan.resolvedDir,
          ok: false,
          entries: 0,
          message: errMsg,
        });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    const totalEntries = results.reduce((sum, r) => sum + r.entries, 0);
    const firstFailed = results.find((r) => !r.ok);
    return {
      ok: okCount === results.length,
      targetDir: results[0]?.targetDir ?? "",
      message:
        okCount === results.length
          ? `已完成 ${okCount} 个模块导出（共 ${totalEntries} 篇文档）`
          : firstFailed?.message || `${okCount}/${results.length} 个模块导出成功`,
      results,
    };
  } finally {
    await fs.rm(tmpStageDir, { recursive: true, force: true }).catch(() => {});
  }
}
