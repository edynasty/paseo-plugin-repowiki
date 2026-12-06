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
}

async function listRelativeMarkdownFiles(dir: string, prefix = ""): Promise<string[]> {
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
      result.push(...(await listRelativeMarkdownFiles(full, rel)));
    } else if (entry.isFile() && entry.name.endsWith(".md") && rel !== "index.md") {
      result.push(rel);
    }
  }
  return result.sort();
}

function matchesModuleRule(
  entryId: string,
  prefix: string,
  rawMarkdown?: string,
): boolean {
  const cleanPrefix = prefix.trim().replace(/^\/+|\/+$/g, "");
  if (!cleanPrefix) return true;
  if (entryId === cleanPrefix || entryId.startsWith(`${cleanPrefix}/`)) {
    return true;
  }
  // Also match composite member source/scope prefix in YAML frontmatter when present
  if (rawMarkdown && rawMarkdown.startsWith("---\n")) {
    const end = rawMarkdown.indexOf("\n---\n", 4);
    if (end !== -1) {
      const frontmatter = rawMarkdown.slice(4, end);
      const escaped = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:path|scope):?\\s*["']?/?${escaped}(?:/|\\b)`, "m");
      if (re.test(frontmatter)) return true;
      const listRe = new RegExp(`^\\s*-\\s*["']?/?${escaped}(?:/|\\b)`, "m");
      if (listRe.test(frontmatter)) return true;
    }
  }
  return false;
}

function extractTitleAndSummary(rawMarkdown: string, fallbackId: string): {
  title: string;
  summary: string;
} {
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
}): Promise<{
  ok: boolean;
  targetDir: string;
  message: string;
  results: WikiExportResultItem[];
}> {
  const savedConfig: SpaceExportConfig = await getSpaceExportConfig(params.rootPath);
  const format = params.formatOverride ?? savedConfig.format ?? "markdown";
  const splitByLanguage =
    params.splitByLanguageOverride ?? savedConfig.splitByLanguage ?? false;
  const forbiddenRoots = [params.rootPath, params.effectiveRoot];

  // Mode 1: Whole-space export directly via `rwiki export`
  if (params.mode === "whole") {
    const rawTarget = params.targetDirOverride?.trim() || savedConfig.defaultDir || "docs/wiki";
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

    await fs.mkdir(resolvedDir, { recursive: true });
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
          path.join(resolvedDir, "rwiki-export.json"),
          "utf8",
        );
        const marker = JSON.parse(markerRaw) as ExportedJsonPayload;
        exportedCount = Array.isArray(marker.entries)
          ? marker.entries.length
          : Array.isArray(marker.files)
            ? marker.files.filter((f) => f.endsWith(".md") && f !== "index.md").length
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
  }

  // Mode 2: Module-level export — stage via `rwiki export` once, then distribute per rule
  let rules: ModuleExportRule[] = savedConfig.moduleExports ?? [];
  // Also include composite member default exportDirs if user hasn't defined explicit rules yet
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

  const tmpStageDir = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-mod-export-"));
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
        "--force",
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
        path.join(tmpStageDir, "rwiki-export.json"),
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

    const mdFiles = format === "markdown" ? await listRelativeMarkdownFiles(tmpStageDir) : [];
    const mdContents = new Map<string, string>();
    for (const rel of mdFiles) {
      mdContents.set(
        rel,
        await fs.readFile(path.join(tmpStageDir, rel), "utf8"),
      );
    }

    const results: WikiExportResultItem[] = [];

    for (const rule of selectedRules) {
      // If rule matches a composite member by moduleName, resolve relative targetDir against that member's sourcePath
      const matchingMember = compositeInfo?.composite.members.find(
        (m) =>
          m.moduleName === rule.entryPrefix ||
          `member-${m.id}` === rule.id,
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
        results.push({
          id: rule.id,
          label: rule.label,
          entryPrefix: rule.entryPrefix,
          targetDir: resolvedDir,
          ok: false,
          entries: 0,
          message: validationErr,
        });
        continue;
      }

      await fs.mkdir(resolvedDir, { recursive: true });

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
          if (scopes.some((s) => s.replace(/^\//, "").startsWith(`${cleanPrefix}/`))) {
            return true;
          }
          const sources = Array.isArray(e.sources) ? e.sources : [];
          return sources.some((s) =>
            String(s?.path ?? "").replace(/^\//, "").startsWith(`${cleanPrefix}/`),
          );
        });
        const subset = {
          ...stageKnowledge,
          moduleFilter: rule.entryPrefix || "*",
          entries: matchedEntries,
        };
        await fs.writeFile(
          path.join(resolvedDir, "knowledge.json"),
          JSON.stringify(subset, null, 2) + "\n",
          "utf8",
        );
        await fs.writeFile(
          path.join(resolvedDir, "rwiki-export.json"),
          JSON.stringify(
            {
              format: "json",
              exported: stageMarker.exported ?? new Date().toISOString(),
              moduleFilter: rule.entryPrefix || "*",
              label: rule.label,
              files: ["knowledge.json", "rwiki-export.json"],
            },
            null,
            2,
          ) + "\n",
          "utf8",
        );
        results.push({
          id: rule.id,
          label: rule.label,
          entryPrefix: rule.entryPrefix,
          targetDir: resolvedDir,
          ok: true,
          entries: matchedEntries.length,
          message: `已导出 ${matchedEntries.length} 条 JSON 词条到 ${resolvedDir}`,
        });
      } else {
        const matchedRels: string[] = [];
        for (const rel of mdFiles) {
          const entryId = rel.replace(/\.md$/, "");
          const content = mdContents.get(rel) ?? "";
          if (matchesModuleRule(entryId, rule.entryPrefix, content)) {
            matchedRels.push(rel);
          }
        }

        const indexLines = [
          `# ${rule.label} Wiki`,
          "",
          `Exported from RepoWiki (${params.effectiveLanguage}) · ${matchedRels.length} entries.`,
          "",
        ];
        const writtenFiles: string[] = ["index.md", "rwiki-export.json"];

        for (const rel of matchedRels) {
          const dstPath = path.join(resolvedDir, rel);
          await fs.mkdir(path.dirname(dstPath), { recursive: true });
          const content = mdContents.get(rel) ?? "";
          await fs.writeFile(dstPath, content, "utf8");
          writtenFiles.push(rel);
          const entryId = rel.replace(/\.md$/, "");
          const { title, summary } = extractTitleAndSummary(content, entryId);
          indexLines.push(
            summary ? `- [${title}](${rel}): ${summary}` : `- [${title}](${rel})`,
          );
        }

        await fs.writeFile(
          path.join(resolvedDir, "index.md"),
          indexLines.join("\n") + "\n",
          "utf8",
        );
        await fs.writeFile(
          path.join(resolvedDir, "rwiki-export.json"),
          JSON.stringify(
            {
              format: "markdown",
              exported: stageMarker.exported ?? new Date().toISOString(),
              moduleFilter: rule.entryPrefix || "*",
              label: rule.label,
              files: writtenFiles,
            },
            null,
            2,
          ) + "\n",
          "utf8",
        );

        results.push({
          id: rule.id,
          label: rule.label,
          entryPrefix: rule.entryPrefix,
          targetDir: resolvedDir,
          ok: true,
          entries: matchedRels.length,
          message: `已导出 ${matchedRels.length} 篇文档到 ${resolvedDir}`,
        });
      }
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
