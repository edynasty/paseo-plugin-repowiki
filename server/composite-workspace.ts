import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {
  CompositeMember,
  CompositeSpace,
  ProjectSpacesConfig,
} from "../shared/rpc";
import {
  assertConfinedNoSymlinkPath,
  canonicalizeDir,
  detectGitRepoInfo,
  emptyProjectSpaces,
  findCompositeByRootPath,
  getCompositeMirrorsBaseDir,
  isExistingDirectory,
  isInsideDir,
  sanitizeModuleName,
  stablePathId,
  updateWorkspaceRegistry,
} from "./workspace-registry";

const SKIP_MIRROR_DIRS = new Set([
  ".git",
  ".rwiki",
  ".repowiki",
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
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
]);

const mirrorSyncLocks = new Map<string, Promise<void>>();

async function withMirrorLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = mirrorSyncLocks.get(key) ?? Promise.resolve();
  const chained = prev.then(() => next, () => next);
  mirrorSyncLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (mirrorSyncLocks.get(key) === chained) {
      mirrorSyncLocks.delete(key);
    }
  }
}

/**
 * Checks whether all enabled members reside inside `projectRoot` so zero-copy
 * `shared-parent` mode can be used without writing outside the user's project.
 * Members outside `projectRoot` always use an isolated `composite-mirror`.
 */
function findSharedParentRoot(
  projectRoot: string,
  enabledMembers: CompositeMember[],
): string | null {
  if (enabledMembers.length === 0) return null;
  const allInsideProject = enabledMembers.every((m) =>
    isInsideDir(projectRoot, m.sourcePath),
  );
  return allInsideProject ? projectRoot : null;
}

function makeCompositeSlug(name: string, id: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${base || "composite"}-${id.slice(0, 8)}`;
}

export async function upsertCompositeSpace(input: {
  projectRootPath: string;
  id?: string;
  name: string;
  forceMirror?: boolean;
  members: Array<{
    id?: string;
    moduleName: string;
    sourcePath: string;
    enabled?: boolean;
    exportDir?: string;
  }>;
}): Promise<{
  ok: boolean;
  error: string | null;
  composite: CompositeSpace | null;
  spaces: ProjectSpacesConfig;
}> {
  const canonicalProject = await canonicalizeDir(input.projectRootPath);
  const name = input.name.trim();
  if (!name) {
    return {
      ok: false,
      error: "组合 Wiki 名称不能为空",
      composite: null,
      spaces: emptyProjectSpaces(),
    };
  }
  if (!input.members.length) {
    return {
      ok: false,
      error: "请至少添加一个目录或 Git 仓库成员",
      composite: null,
      spaces: emptyProjectSpaces(),
    };
  }

  const normalizedMembers: CompositeMember[] = [];
  const usedModuleNames = new Set<string>();
  const usedSourcePaths = new Set<string>();

  for (const m of input.members) {
    const rawPath = m.sourcePath.trim();
    if (!rawPath) continue;
    const canonicalSource = await canonicalizeDir(rawPath);
    if (!(await isExistingDirectory(canonicalSource))) {
      return {
        ok: false,
        error: `成员目录不存在: ${rawPath}`,
        composite: null,
        spaces: emptyProjectSpaces(),
      };
    }
    if (usedSourcePaths.has(canonicalSource)) {
      continue;
    }
    usedSourcePaths.add(canonicalSource);

    const gitInfo = await detectGitRepoInfo(canonicalSource);
    let modName = sanitizeModuleName(
      m.moduleName || path.basename(canonicalSource),
      path.basename(canonicalSource) || "module",
    );
    // Avoid moduleName collisions within the same composite
    if (usedModuleNames.has(modName)) {
      let idx = 2;
      while (usedModuleNames.has(`${modName}-${idx}`)) idx++;
      modName = `${modName}-${idx}`;
    }
    usedModuleNames.add(modName);

    normalizedMembers.push({
      id: m.id?.trim() || stablePathId(canonicalSource),
      moduleName: modName,
      sourcePath: canonicalSource,
      isGitRepo: gitInfo.isGitRepo,
      enabled: m.enabled ?? true,
      exportDir: m.exportDir?.trim() || undefined,
    });
  }

  const enabledMembers = normalizedMembers.filter((m) => m.enabled);
  if (enabledMembers.length === 0) {
    return {
      ok: false,
      error: "请至少启用一个成员目录",
      composite: null,
      spaces: emptyProjectSpaces(),
    };
  }

  const now = new Date().toISOString();
  const compositeId = input.id?.trim() || crypto.randomUUID().slice(0, 12);

  const { data, result } = await updateWorkspaceRegistry((reg) => {
    const spaces = reg.projectSpaces[canonicalProject] ?? emptyProjectSpaces();
    const existing = spaces.composites.find((c) => c.id === compositeId);

    const candidateSharedParent = input.forceMirror
      ? null
      : findSharedParentRoot(canonicalProject, enabledMembers);

    // Ensure no other shared-parent composite already claims the same parent root
    let sharedParentClaimedByOther = false;
    if (candidateSharedParent) {
      for (const ps of Object.values(reg.projectSpaces)) {
        for (const c of ps.composites ?? []) {
          if (
            c.id !== compositeId &&
            c.mode === "shared-parent" &&
            c.rootPath === candidateSharedParent
          ) {
            sharedParentClaimedByOther = true;
            break;
          }
        }
        if (sharedParentClaimedByOther) break;
      }
    }

    const useSharedParent = Boolean(
      candidateSharedParent && !sharedParentClaimedByOther,
    );
    const mode: "shared-parent" | "composite-mirror" = useSharedParent
      ? "shared-parent"
      : "composite-mirror";

    const mirrorsBaseDir = getCompositeMirrorsBaseDir();
    const canReuseMirrorRoot =
      existing?.mode === "composite-mirror" &&
      Boolean(existing.rootPath) &&
      isInsideDir(mirrorsBaseDir, existing.rootPath);

    const rootPath = useSharedParent
      ? candidateSharedParent!
      : canReuseMirrorRoot
        ? existing!.rootPath
        : path.join(mirrorsBaseDir, makeCompositeSlug(name, compositeId));

    const composite: CompositeSpace = {
      id: compositeId,
      name,
      mode,
      rootPath,
      sharedParentRoot: useSharedParent ? candidateSharedParent! : undefined,
      members: normalizedMembers,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) {
      const idx = spaces.composites.findIndex((c) => c.id === compositeId);
      spaces.composites[idx] = composite;
    } else {
      spaces.composites.push(composite);
    }
    spaces.composites.sort((a, b) => a.name.localeCompare(b.name));
    reg.projectSpaces[canonicalProject] = spaces;
    return composite;
  });

  // Apply config immediately so shared-parent .rwiki/config.yaml stays in sync if already initialized
  try {
    await prepareCompositeForRun(result.rootPath, { syncMirrorIfInitialized: false });
  } catch {
    // Non-fatal during save; will run again before init/generate/update
  }

  return {
    ok: true,
    error: null,
    composite: result,
    spaces: data.projectSpaces[canonicalProject] ?? emptyProjectSpaces(),
  };
}

export async function removeCompositeSpace(input: {
  projectRootPath: string;
  compositeId: string;
  cleanupMirror?: boolean;
}): Promise<ProjectSpacesConfig> {
  const canonicalProject = await canonicalizeDir(input.projectRootPath);
  let removedMirrorRoot: string | null = null;

  const { data } = await updateWorkspaceRegistry((reg) => {
    const spaces = reg.projectSpaces[canonicalProject];
    if (!spaces) return;
    const target = spaces.composites.find((c) => c.id === input.compositeId);
    if (target) {
      if (target.mode === "composite-mirror" && input.cleanupMirror) {
        removedMirrorRoot = target.rootPath;
      }
      if (spaces.lastActiveRootPath === target.rootPath) {
        spaces.lastActiveRootPath = canonicalProject;
      }
    }
    spaces.composites = spaces.composites.filter((c) => c.id !== input.compositeId);
    reg.projectSpaces[canonicalProject] = spaces;
  });

  if (removedMirrorRoot) {
    try {
      const { resolvedTarget } = await assertConfinedNoSymlinkPath(
        getCompositeMirrorsBaseDir(),
        removedMirrorRoot,
        "Composite mirror root",
      );
      await fs.rm(resolvedTarget, { recursive: true, force: true }).catch(() => {});
    } catch {
      // Refuse to delete paths outside plugin-owned composite-wikis/ or containing symlinks
    }
  }

  return data.projectSpaces[canonicalProject] ?? emptyProjectSpaces();
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Updates `modules:` and optional `exclude:` sections in `<dir>/.rwiki/config.yaml`
 * while preserving `version`, `name`, `language`, `include`, and `ignore_files`.
 * Only writes when `<dir>/.rwiki/config.yaml` already exists or `createIfMissing` is true.
 */
export async function syncRwikiConfigModulesAndExclude(
  dir: string,
  modules: string[],
  excludes: string[],
  options?: { createIfMissing?: boolean; projectName?: string; defaultLanguage?: string },
): Promise<void> {
  const canonicalDir = await canonicalizeDir(dir);
  const rwikiDir = path.join(canonicalDir, ".rwiki");
  const cfgPath = path.join(rwikiDir, "config.yaml");

  // Reject symlinked .rwiki or config.yaml to prevent writing outside the workspace
  try {
    const rwikiStat = await fs.lstat(rwikiDir);
    if (rwikiStat.isSymbolicLink() || !rwikiStat.isDirectory()) {
      throw new Error(`Refusing to modify non-directory or symlinked .rwiki: ${rwikiDir}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  let existing = "";
  let fileExists = false;
  try {
    const cfgStat = await fs.lstat(cfgPath);
    if (cfgStat.isSymbolicLink() || !cfgStat.isFile()) {
      throw new Error(`Refusing to modify symlinked or non-file config.yaml: ${cfgPath}`);
    }
    existing = await fs.readFile(cfgPath, "utf8");
    fileExists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      fileExists = false;
    } else {
      throw err;
    }
  }

  if (!fileExists && !options?.createIfMissing) {
    return;
  }

  if (!fileExists) {
    await fs.mkdir(path.join(rwikiDir, "knowledge"), { recursive: true });
    existing = [
      "version: 1",
      options?.projectName ? `name: ${yamlQuote(options.projectName)}` : "",
      `language: ${yamlQuote(options?.defaultLanguage || "zh-CN")}`,
    ]
      .filter(Boolean)
      .join("\n")
      .concat("\n");
  }

  // Strip existing top-level `modules:` and `exclude:` YAML list blocks cleanly
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skippingKey: "modules" | "exclude" | null = null;
  for (const line of lines) {
    const topKeyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:/);
    if (topKeyMatch) {
      const key = topKeyMatch[1];
      if (key === "modules" || key === "exclude") {
        skippingKey = key;
        continue;
      }
      skippingKey = null;
      kept.push(line);
      continue;
    }
    if (skippingKey) {
      // Skip list items and indented lines belonging to the replaced block
      if (/^\s*-\s+/.test(line) || /^\s+#/.test(line) || line.trim() === "") {
        continue;
      }
      skippingKey = null;
    }
    kept.push(line);
  }

  // Trim trailing blank lines
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === "") {
    kept.pop();
  }

  if (modules.length > 0) {
    kept.push("modules:");
    for (const m of modules) {
      kept.push(`  - ${yamlQuote(m)}`);
    }
  }
  if (excludes.length > 0) {
    kept.push("exclude:");
    for (const ex of excludes) {
      kept.push(`  - ${yamlQuote(ex)}`);
    }
  }

  const nextContent = kept.join("\n") + "\n";
  const tmpPath = `${cfgPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(tmpPath, nextContent, "utf8");
  await fs.rename(tmpPath, cfgPath);
}

/**
 * Incrementally mirrors `srcDir` into `dstDir`:
 * - Copies regular files whose size or mtimeMs differ (preserves .gitignore / .rwikiignore / .ignore)
 * - Never follows symlinks
 * - Skips `.git`, `.rwiki`, `node_modules`, and generated build directories
 * - Prunes stale files/dirs in `dstDir` that no longer exist in `srcDir`
 */
async function syncDirIncremental(
  srcDir: string,
  dstDir: string,
  mirrorRoot: string,
): Promise<void> {
  const { resolvedTarget: safeDstDir } = await assertConfinedNoSymlinkPath(
    mirrorRoot,
    dstDir,
    "Mirror directory",
  );
  await fs.mkdir(safeDstDir, { recursive: true });
  const dstDirStat = await fs.lstat(safeDstDir);
  if (dstDirStat.isSymbolicLink() || !dstDirStat.isDirectory()) {
    throw new Error(`Mirror target is not a real directory: ${safeDstDir}`);
  }

  const srcEntries = await fs.readdir(srcDir, { withFileTypes: true });
  const keepNames = new Set<string>();

  for (const entry of srcEntries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory() && SKIP_MIRROR_DIRS.has(entry.name)) continue;
    if (entry.name === ".git" || entry.name === ".rwiki" || entry.name === ".repowiki") {
      continue;
    }
    keepNames.add(entry.name);
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(safeDstDir, entry.name);

    if (entry.isDirectory()) {
      await syncDirIncremental(srcPath, dstPath, mirrorRoot);
    } else if (entry.isFile()) {
      const srcStat = await fs.lstat(srcPath);
      if (srcStat.isSymbolicLink() || !srcStat.isFile()) continue;

      let needsCopy = true;
      let dstIsSymlinkOrDir = false;
      try {
        const dstStat = await fs.lstat(dstPath);
        if (dstStat.isSymbolicLink() || dstStat.isDirectory()) {
          dstIsSymlinkOrDir = true;
          needsCopy = true;
        } else if (
          dstStat.isFile() &&
          dstStat.size === srcStat.size &&
          Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 10
        ) {
          needsCopy = false;
        }
      } catch {
        needsCopy = true;
      }
      if (needsCopy) {
        if (dstIsSymlinkOrDir) {
          await fs.rm(dstPath, { recursive: true, force: true });
        }
        const tmpDst = `${dstPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
        try {
          await fs.copyFile(srcPath, tmpDst);
          await fs.utimes(tmpDst, srcStat.atime, srcStat.mtime).catch(() => {});
          await fs.rename(tmpDst, dstPath);
        } catch (err) {
          await fs.rm(tmpDst, { force: true }).catch(() => {});
          throw err;
        }
      }
    }
  }

  // Prune files/dirs in dstDir removed from srcDir
  const dstEntries = await fs.readdir(safeDstDir, { withFileTypes: true });
  for (const entry of dstEntries) {
    if (!keepNames.has(entry.name)) {
      const candidate = path.join(safeDstDir, entry.name);
      if (isInsideDir(mirrorRoot, candidate)) {
        await fs.rm(candidate, { recursive: true, force: true });
      }
    }
  }
}

export async function syncCompositeMirror(
  composite: CompositeSpace,
): Promise<void> {
  await withMirrorLock(composite.id, async () => {
    const mirrorsBaseDir = getCompositeMirrorsBaseDir();
    await fs.mkdir(mirrorsBaseDir, { recursive: true });
    const { resolvedTarget: safeRoot } = await assertConfinedNoSymlinkPath(
      mirrorsBaseDir,
      composite.rootPath,
      "Composite mirror root",
    );
    await fs.mkdir(safeRoot, { recursive: true });
    const rootStat = await fs.lstat(safeRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`Composite mirror root is not a real directory: ${safeRoot}`);
    }

    const enabled = composite.members.filter((m) => m.enabled);
    const activeTopSegments = new Set<string>([".rwiki"]);
    const safeModuleGlobs: string[] = [];

    for (const member of enabled) {
      const safeModName = sanitizeModuleName(
        member.moduleName,
        path.basename(member.sourcePath) || "module",
      );
      const parts = safeModName.split("/").filter(Boolean);
      if (parts.length === 0) continue;
      const topSegment = parts[0]!;
      if (topSegment === ".rwiki" || topSegment === ".git" || topSegment === ".repowiki") {
        continue;
      }
      activeTopSegments.add(topSegment);
      safeModuleGlobs.push(safeModName);

      const { resolvedTarget: memberDst } = await assertConfinedNoSymlinkPath(
        safeRoot,
        path.join(safeRoot, ...parts),
        `Composite member "${safeModName}"`,
      );
      if (await isExistingDirectory(member.sourcePath)) {
        await syncDirIncremental(member.sourcePath, memberDst, safeRoot);
      }
    }

    // Prune top-level entries for disabled/removed members while strictly keeping `.rwiki/`
    const rootEntries = await fs.readdir(safeRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.name === ".rwiki") continue;
      if (!activeTopSegments.has(entry.name)) {
        const candidate = path.join(safeRoot, entry.name);
        if (isInsideDir(safeRoot, candidate)) {
          await fs.rm(candidate, { recursive: true, force: true });
        }
      }
    }

    await syncRwikiConfigModulesAndExclude(safeRoot, safeModuleGlobs, [], {
      createIfMissing: false,
      projectName: composite.name,
    });
  });
}

/**
 * Prepares a composite Wiki space before `init` / `generate` / `update`:
 * - `shared-parent`: computes `modules` + unselected sibling `exclude` in `<root>/.rwiki/config.yaml`
 * - `composite-mirror`: runs incremental file sync into `<root>/<moduleName>/` and updates `modules`
 */
export async function prepareCompositeForRun(
  rootPath: string,
  options?: { syncMirrorIfInitialized?: boolean; createConfigIfMissing?: boolean; defaultLanguage?: string },
): Promise<{ isComposite: boolean; composite: CompositeSpace | null }> {
  const found = await findCompositeByRootPath(rootPath);
  if (!found) {
    return { isComposite: false, composite: null };
  }
  const { composite } = found;
  const enabled = composite.members.filter((m) => m.enabled);

  if (composite.mode === "shared-parent") {
    const parentRoot = composite.sharedParentRoot || composite.rootPath;
    const moduleRelPaths = enabled
      .map((m) => path.relative(parentRoot, m.sourcePath).replace(/\\/g, "/"))
      .filter((rel) => Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel)));

    // Compute unselected direct sibling directories under parentRoot to exclude cleanly
    const selectedTopDirs = new Set(
      moduleRelPaths.map((rel) => rel.split("/")[0]!).filter(Boolean),
    );
    const excludes: string[] = [];
    try {
      const entries = await fs.readdir(parentRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (entry.name === ".git" || entry.name === ".rwiki" || entry.name === ".repowiki") {
          continue;
        }
        if (!selectedTopDirs.has(entry.name)) {
          excludes.push(`${entry.name}/**`);
        }
      }
    } catch {
      // non-fatal
    }
    excludes.sort();

    await syncRwikiConfigModulesAndExclude(parentRoot, moduleRelPaths, excludes, {
      createIfMissing: options?.createConfigIfMissing ?? false,
      projectName: composite.name,
      defaultLanguage: options?.defaultLanguage,
    });
  } else {
    if (options?.syncMirrorIfInitialized !== false) {
      await syncCompositeMirror(composite);
    }
  }

  return { isComposite: true, composite };
}
