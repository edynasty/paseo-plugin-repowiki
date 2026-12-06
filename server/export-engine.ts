import * as crypto from "node:crypto";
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
          ownedMap.set(item.path.replace(/\\/g, "/"), {
            path: item.path.replace(/\\/g, "/"),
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

async function isDirEmptyOrMissing(dirPath: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(dirPath);
    return entries.length === 0;
  } catch {
    return true;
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
    const rel = rawRel.replace(/\\/g, "/");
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

async function copyStagedFilesExclusively(
  stageDir: string,
  targetDir: string,
  relPaths: string[],
): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  for (const rel of relPaths) {
    const src = path.join(stageDir, ...rel.split("/"));
    const dst = path.join(targetDir, ...rel.split("/"));
    await fs.mkdir(path.dirname(dst), { recursive: true });
    const data = await fs.readFile(src);
    // Kernel-enforced wx guarantees zero overwrite of any existing file
    await fs.writeFile(dst, data, { flag: "wx" });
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

  // Mode 1: Whole-space export — stage first, check ownership/conflicts, NEVER pass --force unless confirmed
  if (params.mode === "whole") {
    const rawTarget =
      params.targetDirOverride?.trim() || savedConfig.defaultDir || "docs/wiki";
    const resolvedDir = resolveExportTargetDir(params.rootPath, rawTarget, {
      splitByLanguage,
      language: params.effectiveLanguage,
    });
    const validationErr = await validateExportTargetDir(resolvedDir, forbiddenRoots);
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

      const dirEmpty = await isDirEmptyOrMissing(resolvedDir);
      await fs.mkdir(resolvedDir, { recursive: true });

      if (dirEmpty || hasValidMarker) {
        // Safe: empty dir or valid RepoWiki export dir.
        // Only pass --force if user explicitly confirmed overwriting modified/unowned files.
        const cliArgs = [
          "-C",
          params.effectiveRoot,
          "export",
          "--to",
          resolvedDir,
          "--format",
          format,
        ];
        if (allowOverwrite && conflicts.length > 0) {
          cliArgs.push("--force");
        }
        const res = await execRwiki(params.rwikiBinPath, cliArgs, {
          timeoutMs: 30_000,
          allowNonZero: true,
        });
        if (res.exitCode !== 0) {
          const msg = (res.stderr || res.stdout).trim() || "导出失败";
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
      } else if (conflicts.length === 0) {
        // Non-empty directory with unrelated files (no conflicts): write exclusively with `wx`
        await copyStagedFilesExclusively(tmpStageDir, resolvedDir, plannedFiles);
      } else {
        // User explicitly confirmed overwriting conflicting files in a non-marker directory
        const res = await execRwiki(
          params.rwikiBinPath,
          [
            "-C",
            params.effectiveRoot,
            "export",
            "--to",
            resolvedDir,
            "--format",
            format,
            "--force",
          ],
          { timeoutMs: 30_000, allowNonZero: true },
        );
        if (res.exitCode !== 0) {
          const msg = (res.stderr || res.stdout).trim() || "导出失败";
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
      }

      let exportedCount = 0;
      try {
        if (format === "json") {
          const jsonRaw = await fs.readFile(
            path.join(resolvedDir, "knowledge.json"),
            "utf8",
          );
          const parsed = JSON.parse(jsonRaw) as ExportedJsonPayload;
          exportedCount = Array.isArray(parsed.entries)
            ? parsed.entries.length
            : 0;
        } else {
          const markerRaw = await fs.readFile(
            path.join(resolvedDir, EXPORT_MARKER_NAME),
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
      validationErr: string | null;
      filesToWrite: Array<{ rel: string; data: Buffer }>;
      entryCount: number;
      conflicts: string[];
    }

    const plans: PlannedModuleWrite[] = [];
    const allConflicts: string[] = [];

    // Phase 1: Plan every file & check ownership/conflicts BEFORE writing anything
    for (const rule of selectedRules) {
      const matchingMember = compositeInfo?.composite.members.find(
        (m) =>
          m.moduleName === rule.entryPrefix || `member-${m.id}` === rule.id,
      );
      const baseRoot = matchingMember?.sourcePath || params.rootPath;
      const resolvedDir = resolveExportTargetDir(baseRoot, rule.targetDir, {
        splitByLanguage,
        language: params.effectiveLanguage,
      });

      const validationErr = await validateExportTargetDir(resolvedDir, [
        ...forbiddenRoots,
        baseRoot,
      ]);
      if (validationErr) {
        plans.push({
          rule,
          resolvedDir,
          validationErr,
          filesToWrite: [],
          entryCount: 0,
          conflicts: [],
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

      const { conflicts } = await findExportConflicts(
        resolvedDir,
        filesToWrite.map((f) => f.rel),
      );
      allConflicts.push(...conflicts);

      plans.push({
        rule,
        resolvedDir,
        validationErr: null,
        filesToWrite,
        entryCount,
        conflicts,
      });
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
        message: p.validationErr
          ? p.validationErr
          : p.conflicts.length > 0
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

    // Phase 2: Write files (all conflicts either empty or explicitly confirmed by user)
    const results: WikiExportResultItem[] = [];
    for (const plan of plans) {
      if (plan.validationErr) {
        results.push({
          id: plan.rule.id,
          label: plan.rule.label,
          entryPrefix: plan.rule.entryPrefix,
          targetDir: plan.resolvedDir,
          ok: false,
          entries: 0,
          message: plan.validationErr,
        });
        continue;
      }

      // Read prior owned stamps so we can safely prune stale unmodified RepoWiki-owned files
      const prior = await readExistingExportMarker(plan.resolvedDir);
      const nextRelSet = new Set(plan.filesToWrite.map((f) => f.rel));

      await fs.mkdir(plan.resolvedDir, { recursive: true });
      for (const file of plan.filesToWrite) {
        const dstPath = path.join(plan.resolvedDir, ...file.rel.split("/"));
        await fs.mkdir(path.dirname(dstPath), { recursive: true });
        await fs.writeFile(dstPath, file.data);
      }

      // Conservatively prune previously owned files that are no longer in this export,
      // ONLY if their current size & SHA-256 still match the recorded stamp.
      if (prior.valid) {
        for (const [oldRel, oldStamp] of prior.ownedMap.entries()) {
          if (nextRelSet.has(oldRel) || oldRel === EXPORT_MARKER_NAME) continue;
          const oldFull = path.join(plan.resolvedDir, ...oldRel.split("/"));
          try {
            const st = await fs.lstat(oldFull);
            if (!st.isFile() || st.isSymbolicLink() || st.size !== oldStamp.size) {
              continue;
            }
            const buf = await fs.readFile(oldFull);
            const sha = crypto
              .createHash("sha256")
              .update(buf)
              .digest("hex")
              .toLowerCase();
            if (sha === oldStamp.sha256) {
              await fs.rm(oldFull, { force: true });
            }
          } catch {
            // ignore
          }
        }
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
    }

    const okCount = results.filter((r) => r.ok).length;
    const totalEntries = results.reduce((sum, r) => sum + r.entries, 0);
    return {
      ok: okCount === results.length,
      targetDir: results[0]?.targetDir ?? "",
      message:
        okCount === results.length
          ? `已完成 ${okCount} 个模块导出（共 ${totalEntries} 篇文档）`
          : `${okCount}/${results.length} 个模块导出成功`,
      results,
    };
  } finally {
    await fs.rm(tmpStageDir, { recursive: true, force: true }).catch(() => {});
  }
}
