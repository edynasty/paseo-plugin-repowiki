import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { parseGithubRemoteUrl } from "./github-wiki-sync";
import { buildAugmentedEnv } from "./rwiki";
import type { WikiPushTrigger } from "../shared/rpc";
import {
  assertConfinedNoSymlinkPath,
  getGithubWikiSyncRecord,
  isExistingDirectory,
  recordGithubPagesPublishResult,
  recordPushHistory,
} from "./workspace-registry";

const execFileAsync = promisify(execFile);

export const GITHUB_PAGES_WORKFLOW_REL_PATH =
  ".github/workflows/deploy-wiki-pages.yml";
export const DEFAULT_PAGES_BRANCH = "gh-pages";

export interface GithubPagesSyncStatus {
  isGitRepo: boolean;
  remoteUrl: string;
  isGithubRemote: boolean;
  ownerRepo: string;
  defaultBranch: string;
  pagesBranch: string;
  expectedPagesUrl: string;
  pagesEnabled: boolean | null;
  pagesUrl: string;
  pagesSourceBranch: string | null;
  pagesBuildType: string | null;
  ghCliAvailable: boolean;
  ghAuthenticated: boolean;
  hasKnowledge: boolean;
  workflowRelPath: string;
  workflowExists: boolean;
  autoPublishEnabled: boolean;
  lastPublishAt: string | null;
  lastPublishOk: boolean | null;
  lastPublishUrl: string | null;
  lastPublishMessage: string | null;
  lastPublishPages: number | null;
}

export interface GithubPagesPublishResult {
  ok: boolean;
  changed: boolean;
  pages: number;
  pagesUrl: string;
  apiEnabled: boolean;
  alreadyEnabled: boolean;
  message: string;
}

export interface GithubPagesWorkflowInstallResult {
  ok: boolean;
  workflowPath: string;
  workflowRelPath: string;
  branches: string[];
  pagesUrl: string;
  message: string;
}

interface ParsedEntry {
  id: string;
  slug: string;
  href: string;
  kind: string;
  title: string;
  summary: string;
  tags: string[];
  related: string[];
  originAt: string;
  originCommit: string;
  body: string;
  relPath: string;
}

interface TocHeading {
  id: string;
  text: string;
  level: number;
}

interface NavNode {
  key: string;
  label: string;
  entry: ParsedEntry | null;
  children: NavNode[];
}

const KIND_ORDER = [
  "overview",
  "architecture",
  "module",
  "interface",
  "workflow",
  "invariant",
  "decision",
  "testing",
  "troubleshooting",
  "lesson",
];

const KIND_LABELS_ZH: Record<string, string> = {
  overview: "总览",
  architecture: "架构",
  module: "模块",
  interface: "接口",
  workflow: "流程",
  invariant: "约束",
  decision: "决策",
  testing: "测试",
  troubleshooting: "排障",
  lesson: "经验",
};

const RESERVED_SLUGS = new Set(["index", "404", "assets"]);

async function runCmd(
  bin: string,
  cwd: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: buildAugmentedEnv({ GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" }),
    });
    return {
      ok: true,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      code: 0,
    };
  } catch (err) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      message?: string;
      code?: number | string;
    };
    return {
      ok: false,
      stdout: (e.stdout ?? "").toString().trim(),
      stderr: (e.stderr ?? e.message ?? "").toString().trim(),
      code: typeof e.code === "number" ? e.code : null,
    };
  }
}

export function deriveExpectedPagesUrl(ownerRepo: string, host = "github.com"): string {
  const parts = ownerRepo.split("/").filter(Boolean);
  if (parts.length !== 2) return "";
  const [owner, repo] = parts;
  if (host === "github.com") {
    if (repo.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
      return `https://${owner.toLowerCase()}.github.io/`;
    }
    return `https://${owner.toLowerCase()}.github.io/${repo}/`;
  }
  return `https://${host}/pages/${owner}/${repo}/`;
}

function sanitizeBranchName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned || cleaned === "HEAD") return "";
  if (!/^[A-Za-z0-9._/-]+$/.test(cleaned)) return "";
  if (
    cleaned.startsWith("-") ||
    cleaned.includes("..") ||
    cleaned.startsWith("/") ||
    cleaned.endsWith("/")
  ) {
    return "";
  }
  return cleaned;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "#";
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:")
  ) {
    return trimmed;
  }
  if (/^[a-z0-9_.-]+\.html(?:#[^\s]*)?$/i.test(trimmed)) {
    return trimmed;
  }
  // Reject javascript:, data:, vbscript:, etc.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return "#";
  }
  return trimmed;
}

function unquoteYaml(val: string): string {
  const s = val.trim();
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      const parsed = JSON.parse(s);
      return typeof parsed === "string" ? parsed : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function parseEntryMarkdown(raw: string, relId: string, relPath: string): ParsedEntry {
  const normalized = raw.replace(/\r\n/g, "\n");
  let id = relId;
  let kind = "";
  let title = "";
  let summary = "";
  let originAt = "";
  let originCommit = "";
  const tags: string[] = [];
  const related: string[] = [];
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const header = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 5).replace(/^\n+/, "");
      const lines = header.split("\n");
      let currentList: "tags" | "related" | null = null;
      let inOrigin = false;
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (currentList && /^\s+-\s+/.test(line)) {
          const item = unquoteYaml(line.replace(/^\s+-\s+/, ""));
          if (item) {
            if (currentList === "tags") tags.push(item);
            else related.push(item);
          }
          i += 1;
          continue;
        }
        if (inOrigin && /^\s+[A-Za-z0-9_-]+:\s*/.test(line)) {
          const om = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
          if (om) {
            const ok = om[1];
            const ov = unquoteYaml(om[2]);
            if (ok === "at") originAt = ov;
            else if (ok === "commit") originCommit = ov;
          }
          i += 1;
          continue;
        }
        const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (m) {
          const key = m[1];
          const val = m[2].trim();
          currentList = null;
          inOrigin = false;
          if (key === "id" || key === "kind" || key === "title" || key === "summary") {
            if (val === "|" || val === ">" || val === "|-" || val === ">-") {
              const block: string[] = [];
              i += 1;
              while (i < lines.length && (lines[i].startsWith("  ") || lines[i] === "")) {
                block.push(lines[i].startsWith("  ") ? lines[i].slice(2) : "");
                i += 1;
              }
              const joined = val.startsWith(">")
                ? block
                    .map((x) => x.trim())
                    .filter(Boolean)
                    .join(" ")
                : block.join("\n").trim();
              if (key === "id" && joined) id = joined;
              else if (key === "kind") kind = joined;
              else if (key === "title") title = joined;
              else if (key === "summary") summary = joined;
              continue;
            } else if (val) {
              const u = unquoteYaml(val);
              if (key === "id") id = u;
              else if (key === "kind") kind = u;
              else if (key === "title") title = u;
              else if (key === "summary") summary = u;
            }
          } else if (key === "tags" || key === "related") {
            if (val.startsWith("[") && val.endsWith("]")) {
              const inner = val.slice(1, -1).trim();
              if (inner) {
                for (const part of inner.split(",")) {
                  const u = unquoteYaml(part);
                  if (u) {
                    if (key === "tags") tags.push(u);
                    else related.push(u);
                  }
                }
              }
            } else if (!val) {
              currentList = key;
            }
          } else if (key === "origin" && !val) {
            inOrigin = true;
          }
        }
        i += 1;
      }
    }
  }

  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) title = h1[1].trim();
  }
  if (!title) title = relId;
  if (!id) id = relId;

  return {
    id,
    slug: "",
    href: "",
    kind: kind || "module",
    title,
    summary,
    tags,
    related,
    originAt,
    originCommit,
    body,
    relPath,
  };
}

function slugifyEntryId(entryId: string): string {
  const base = entryId
    .replace(/^\/+|\/+$/g, "")
    .replace(/\//g, "--")
    .replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, "-")
    .replace(/-{3,}/g, "--");
  if (!base || RESERVED_SLUGS.has(base.toLowerCase())) {
    return `doc-${base || "entry"}`;
  }
  return base;
}

function slugifyHeading(text: string, used: Set<string>): string {
  const plain = text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const base = plain || "section";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function stripMarkdownToPlainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface MarkdownRenderContext {
  ownerRepo: string;
  branch: string;
  knownFiles: Set<string>;
  entriesById: Map<string, ParsedEntry>;
  currentEntryId: string;
}

function resolveWikiHref(
  rawTarget: string,
  ctx: MarkdownRenderContext,
): string | null {
  const [rawPath, rawHash] = rawTarget.split("#");
  const hash = rawHash ? `#${rawHash}` : "";
  const cleaned = rawPath.trim().replace(/^\.\/+/, "").replace(/\.md$/i, "");
  if (!cleaned) return null;

  if (ctx.entriesById.has(cleaned)) {
    return `${ctx.entriesById.get(cleaned)!.href}${hash}`;
  }
  // Relative from current entry's parent directory
  const curDir = ctx.currentEntryId.includes("/")
    ? ctx.currentEntryId.slice(0, ctx.currentEntryId.lastIndexOf("/"))
    : "";
  if (curDir) {
    const joined = path.posix.normalize(path.posix.join(curDir, cleaned));
    if (ctx.entriesById.has(joined)) {
      return `${ctx.entriesById.get(joined)!.href}${hash}`;
    }
  }
  return null;
}

function renderInline(text: string, ctx: MarkdownRenderContext): string {
  // Protect inline code spans first so formatting inside code is untouched.
  const tokens: string[] = [];
  const placeholder = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  let s = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const trimmed = code.trim();
    // Check source citation pattern: path/to/file.ext:10-42
    const cite = trimmed.match(/^([A-Za-z0-9_./-]+\.[A-Za-z0-9_+-]+):(\d+)(?:-(\d+))?$/);
    if (cite && ctx.ownerRepo && ctx.knownFiles.has(cite[1])) {
      const filePath = cite[1];
      const start = cite[2];
      const end = cite[3];
      const encodedPath = filePath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const encodedBranch = ctx.branch
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const anchor = end ? `#L${start}-L${end}` : `#L${start}`;
      const url = `https://github.com/${ctx.ownerRepo}/blob/${encodedBranch}/${encodedPath}${anchor}`;
      return placeholder(
        `<a class="cite-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="在 GitHub 查看源码 ${escapeHtml(trimmed)}"><code>${escapeHtml(trimmed)}</code></a>`,
      );
    }
    // Check if inline code is a direct wiki entry ID (e.g. `architecture` or `modules/daemon`)
    if (ctx.entriesById.has(trimmed) && trimmed !== ctx.currentEntryId) {
      const target = ctx.entriesById.get(trimmed)!;
      return placeholder(
        `<a class="wiki-ref" href="${escapeHtml(target.href)}" title="${escapeHtml(target.title)}"><code>${escapeHtml(trimmed)}</code></a>`,
      );
    }
    return placeholder(`<code>${escapeHtml(code)}</code>`);
  });

  // Escape HTML before parsing remaining markdown inline constructs
  s = escapeHtml(s);

  // Wiki-links [[Label|id]] or [[id]]
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, p1: string, p2?: string) => {
    const label = p2 ? p1.trim() : p1.trim();
    const targetId = (p2 ?? p1).trim();
    const entry = ctx.entriesById.get(targetId);
    if (entry) {
      return placeholder(
        `<a href="${escapeHtml(entry.href)}">${escapeHtml(label)}</a>`,
      );
    }
    return escapeHtml(label);
  });

  // Images ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, alt: string, url: string, title?: string) => {
    const safeUrl = sanitizeHref(url.replace(/&amp;/g, "&"));
    const titleAttr = title ? ` title="${title}"` : "";
    return placeholder(
      `<img src="${escapeHtml(safeUrl)}" alt="${alt}" loading="lazy"${titleAttr} />`,
    );
  });

  // Links [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, label: string, url: string, title?: string) => {
    const rawUrl = url.replace(/&amp;/g, "&");
    const wikiResolved = resolveWikiHref(rawUrl, ctx);
    const finalHref = wikiResolved ?? sanitizeHref(rawUrl);
    const isExternal = /^https?:\/\//i.test(finalHref);
    const extra = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
    const titleAttr = title ? ` title="${title}"` : "";
    return placeholder(
      `<a href="${escapeHtml(finalHref)}"${titleAttr}${extra}>${label}</a>`,
    );
  });

  // Bold + Italic, Bold, Italic, Strikethrough
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");

  // Restore placeholders (handle nested tokens safely)
  let guard = 0;
  while (s.includes("\u0000TOK") && guard < 10) {
    s = s.replace(/\u0000TOK(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? "");
    guard += 1;
  }
  return s;
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitTableCells(trimmed);
  return (
    cells.length > 0 &&
    cells.every((c) => /^:?-{3,}:?$/.test(c.trim()))
  );
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right" | ""> {
  return splitTableCells(line).map((c) => {
    const t = c.trim();
    if (t.startsWith(":") && t.endsWith(":")) return "center";
    if (t.endsWith(":")) return "right";
    if (t.startsWith(":")) return "left";
    return "";
  });
}

function renderMarkdownToHtml(
  markdown: string,
  ctx: MarkdownRenderContext,
): { html: string; headings: TocHeading[]; hasMermaid: boolean } {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const headings: TocHeading[] = [];
  const usedIds = new Set<string>();
  let hasMermaid = false;
  let i = 0;

  const isBlockStart = (idx: number): boolean => {
    if (idx >= lines.length) return true;
    const l = lines[idx];
    if (!l.trim()) return true;
    if (/^\s*(?:```|~~~)/.test(l)) return true;
    if (/^#{1,6}\s+/.test(l)) return true;
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(l)) return true;
    if (/^\s*>\s?/.test(l)) return true;
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(l)) return true;
    if (
      l.includes("|") &&
      idx + 1 < lines.length &&
      isTableSeparator(lines[idx + 1])
    ) {
      return true;
    }
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`~]*)/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const lang = (fenceMatch[3] || "").toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const rawCode = codeLines.join("\n");

      if (lang === "mermaid") {
        hasMermaid = true;
        out.push(
          `<div class="mermaid-card"><div class="mermaid-header"><span>Mermaid 架构图</span></div><pre class="mermaid">${escapeHtml(rawCode)}</pre></div>`,
        );
      } else {
        const langLabel = lang || "text";
        out.push(
          `<div class="code-block"><div class="code-header"><span class="code-lang">${escapeHtml(langLabel)}</span><button type="button" class="copy-btn" data-copy-code aria-label="复制代码">复制</button></div><pre><code class="language-${escapeHtml(langLabel)}">${escapeHtml(rawCode)}</code></pre></div>`,
        );
      }
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const id = slugifyHeading(rawText, usedIds);
      const plainText = rawText
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_~]/g, "")
        .trim();
      if (level >= 2 && level <= 3) {
        headings.push({ id, text: plainText, level });
      }
      out.push(
        `<h${level} id="${escapeHtml(id)}"><a class="heading-anchor" href="#${escapeHtml(id)}" aria-hidden="true">#</a>${renderInline(rawText, ctx)}</h${level}>`,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableCells(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      const thead = headers
        .map((cell, col) => {
          const al = aligns[col] ? ` style="text-align:${aligns[col]}"` : "";
          return `<th${al}>${renderInline(cell, ctx)}</th>`;
        })
        .join("");
      const tbody = rows
        .map((row) => {
          const cols = headers
            .map((_, col) => {
              const al = aligns[col] ? ` style="text-align:${aligns[col]}"` : "";
              return `<td${al}>${renderInline(row[col] ?? "", ctx)}</td>`;
            })
            .join("");
          return `<tr>${cols}</tr>`;
        })
        .join("");
      out.push(
        `<div class="table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`,
      );
      continue;
    }

    // Blockquote / GitHub Alert
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const alertMatch = qLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
      if (alertMatch) {
        const alertType = alertMatch[1].toLowerCase();
        const alertLabels: Record<string, string> = {
          note: "说明",
          tip: "提示",
          important: "重要",
          warning: "注意",
          caution: "警示",
        };
        const inner = renderMarkdownToHtml(qLines.slice(1).join("\n"), ctx);
        if (inner.hasMermaid) hasMermaid = true;
        out.push(
          `<div class="callout callout-${alertType}"><div class="callout-title">${alertLabels[alertType] ?? alertMatch[1]}</div><div class="callout-body">${inner.html}</div></div>`,
        );
      } else {
        const inner = renderMarkdownToHtml(qLines.join("\n"), ctx);
        if (inner.hasMermaid) hasMermaid = true;
        out.push(`<blockquote>${inner.html}</blockquote>`);
      }
      continue;
    }

    // Unordered / Ordered List (with 2-level nesting support)
    const listStart = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listStart) {
      const listHtml = parseListBlock(lines, i, ctx);
      out.push(listHtml.html);
      i = listHtml.nextIndex;
      continue;
    }

    // Paragraph
    const pLines: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlockStart(i)) {
      pLines.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${renderInline(pLines.join(" "), ctx)}</p>`);
  }

  return { html: out.join("\n"), headings, hasMermaid };
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  ctx: MarkdownRenderContext,
): { html: string; nextIndex: number } {
  const firstMatch = lines[startIdx].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
  if (!firstMatch) return { html: "", nextIndex: startIdx };

  const baseIndent = firstMatch[1].length;
  const isOrdered = /^\d+\.$/.test(firstMatch[2]);
  const tag = isOrdered ? "ol" : "ul";
  const items: string[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // Allow single blank line between loose list items if next non-blank continues same indent
      if (
        i + 1 < lines.length &&
        lines[i + 1].match(/^(\s*)([-*+]|\d+\.)\s+/) &&
        (lines[i + 1].match(/^(\s*)/)?.[1].length ?? 0) === baseIndent
      ) {
        i += 1;
        continue;
      }
      break;
    }
    const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (!m) break;
    const indent = m[1].length;
    const itemOrdered = /^\d+\.$/.test(m[2]);
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // Nested list attached to previous item
      const nested = parseListBlock(lines, i, ctx);
      if (items.length > 0) {
        items[items.length - 1] = items[items.length - 1].replace(
          /<\/li>$/,
          `${nested.html}</li>`,
        );
      } else {
        items.push(`<li>${nested.html}</li>`);
      }
      i = nested.nextIndex;
      continue;
    }
    if (itemOrdered !== isOrdered) break;

    let itemText = m[3];
    i += 1;
    // Gather wrapped continuation lines
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(\s*)([-*+]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*(?:```|~~~|#|>)/.test(lines[i]) &&
      (lines[i].match(/^(\s*)/)?.[1].length ?? 0) > baseIndent
    ) {
      itemText += " " + lines[i].trim();
      i += 1;
    }

    // Check task list checkbox
    const taskMatch = itemText.match(/^\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === "x";
      items.push(
        `<li class="task-item"><input type="checkbox" disabled${checked ? " checked" : ""} /> <span>${renderInline(taskMatch[2], ctx)}</span></li>`,
      );
    } else {
      items.push(`<li>${renderInline(itemText, ctx)}</li>`);
    }
  }

  return { html: `<${tag}>${items.join("")}</${tag}>`, nextIndex: i };
}

function sortEntries(entries: ParsedEntry[]): ParsedEntry[] {
  return [...entries].sort((a, b) => {
    const rank = (e: ParsedEntry): [number, number, string] => {
      if (e.id === "overview") return [0, 0, e.id];
      if (e.id === "architecture") return [1, 0, e.id];
      const kr = KIND_ORDER.indexOf(e.kind);
      return [2, kr === -1 ? KIND_ORDER.length : kr, e.id];
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra[0] !== rb[0]) return ra[0] - rb[0];
    if (ra[1] !== rb[1]) return ra[1] - rb[1];
    return ra[2].localeCompare(rb[2]);
  });
}

function buildNavTree(entries: ParsedEntry[]): NavNode[] {
  const sorted = sortEntries(entries);
  const byId = new Map<string, ParsedEntry>();
  for (const e of sorted) byId.set(e.id, e);

  const rootNodes: NavNode[] = [];
  const nodeMap = new Map<string, NavNode>();

  const ensureNode = (key: string): NavNode => {
    const existing = nodeMap.get(key);
    if (existing) return existing;
    const entry = byId.get(key) ?? null;
    const seg = key.includes("/") ? key.slice(key.lastIndexOf("/") + 1) : key;
    const node: NavNode = {
      key,
      label: entry?.title ?? seg,
      entry,
      children: [],
    };
    nodeMap.set(key, node);
    if (key.includes("/")) {
      const parentKey = key.slice(0, key.lastIndexOf("/"));
      const parent = ensureNode(parentKey);
      parent.children.push(node);
    } else {
      rootNodes.push(node);
    }
    return node;
  };

  for (const e of sorted) {
    const node = ensureNode(e.id);
    node.entry = e;
    node.label = e.title;
  }

  const sortTree = (nodes: NavNode[]) => {
    nodes.sort((a, b) => {
      if (a.entry && b.entry) {
        return sortEntries([a.entry, b.entry])[0] === a.entry ? -1 : 1;
      }
      return a.key.localeCompare(b.key);
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortTree(n.children);
    }
  };
  sortTree(rootNodes);
  return rootNodes;
}

function flattenNavEntries(nodes: NavNode[]): ParsedEntry[] {
  const result: ParsedEntry[] = [];
  const visit = (list: NavNode[]) => {
    for (const n of list) {
      if (n.entry) result.push(n.entry);
      if (n.children.length > 0) visit(n.children);
    }
  };
  visit(nodes);
  return result;
}

function nodeContainsEntry(node: NavNode, targetId: string): boolean {
  if (node.entry?.id === targetId) return true;
  return node.children.some((c) => nodeContainsEntry(c, targetId));
}

function renderNavHtml(nodes: NavNode[], activeId: string, depth = 0): string {
  const parts: string[] = [];
  for (const node of nodes) {
    const isActive = node.entry?.id === activeId;
    const hasChildren = node.children.length > 0;
    const isBranchActive = nodeContainsEntry(node, activeId);
    if (hasChildren) {
      const openAttr = isBranchActive || depth === 0 ? " open" : "";
      const summaryContent = node.entry
        ? `<a class="nav-link${isActive ? " is-active" : ""}" href="${escapeHtml(node.entry.href)}"${isActive ? ' aria-current="page"' : ""}>${escapeHtml(node.label)}</a>`
        : `<span class="nav-group-label">${escapeHtml(node.label)}</span>`;
      parts.push(
        `<details class="nav-group" data-nav-key="${escapeHtml(node.key)}"${openAttr}><summary class="nav-summary"><span class="nav-chevron" aria-hidden="true"></span>${summaryContent}</summary><div class="nav-children">${renderNavHtml(node.children, activeId, depth + 1)}</div></details>`,
      );
    } else if (node.entry) {
      parts.push(
        `<a class="nav-link nav-leaf${isActive ? " is-active" : ""}" href="${escapeHtml(node.entry.href)}"${isActive ? ' aria-current="page"' : ""}>${escapeHtml(node.label)}</a>`,
      );
    }
  }
  return parts.join("");
}

function buildStaticCss(): string {
  return `/* RepoWiki Static Site — Modern CSS with light-dark(), color-scheme & scroll-snap drawer */
:root {
  --bg-light: #ffffff;
  --bg-dark: #0b1120;
  --surface-light: #f8fafc;
  --surface-dark: #111827;
  --surface-elev-light: #f1f5f9;
  --surface-elev-dark: #1e293b;
  --fg-light: #0f172a;
  --fg-dark: #f1f5f9;
  --fg-muted-light: #475569;
  --fg-muted-dark: #94a3b8;
  --border-light: #e2e8f0;
  --border-dark: #1e293b;
  --accent-light: #2563eb;
  --accent-dark: #60a5fa;
  --accent-soft-light: #eff6ff;
  --accent-soft-dark: #172554;
  --code-bg-light: #f8fafc;
  --code-bg-dark: #0f172a;
  --code-inline-light: #f1f5f9;
  --code-inline-dark: #1e293b;
  --cite-bg-light: #ecfdf5;
  --cite-bg-dark: #064e3b;
  --cite-fg-light: #047857;
  --cite-fg-dark: #6ee7b7;
  --scroll-track-light: #f1f5f9;
  --scroll-track-dark: #0f172a;
  --scroll-thumb-light: #94a3b8;
  --scroll-thumb-dark: #475569;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --surface-elev: var(--surface-elev-light);
  --fg: var(--fg-light);
  --fg-muted: var(--fg-muted-light);
  --border: var(--border-light);
  --accent: var(--accent-light);
  --accent-soft: var(--accent-soft-light);
  --code-bg: var(--code-bg-light);
  --code-inline: var(--code-inline-light);
  --cite-bg: var(--cite-bg-light);
  --cite-fg: var(--cite-fg-light);
  --scroll-track: var(--scroll-track-light);
  --scroll-thumb: var(--scroll-thumb-light);

  color-scheme: light dark;
  --header-h: 56px;
  --sidebar-w: 276px;
  --toc-w: 224px;
  --radius: 10px;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --surface-elev: var(--surface-elev-dark);
    --fg: var(--fg-dark);
    --fg-muted: var(--fg-muted-dark);
    --border: var(--border-dark);
    --accent: var(--accent-dark);
    --accent-soft: var(--accent-soft-dark);
    --code-bg: var(--code-bg-dark);
    --code-inline: var(--code-inline-dark);
    --cite-bg: var(--cite-bg-dark);
    --cite-fg: var(--cite-fg-dark);
    --scroll-track: var(--scroll-track-dark);
    --scroll-thumb: var(--scroll-thumb-dark);
  }
}

:root:has(> head > meta[name="color-scheme"][content="dark"]) {
  color-scheme: dark;
  --bg: var(--bg-dark);
  --surface: var(--surface-dark);
  --surface-elev: var(--surface-elev-dark);
  --fg: var(--fg-dark);
  --fg-muted: var(--fg-muted-dark);
  --border: var(--border-dark);
  --accent: var(--accent-dark);
  --accent-soft: var(--accent-soft-dark);
  --code-bg: var(--code-bg-dark);
  --code-inline: var(--code-inline-dark);
  --cite-bg: var(--cite-bg-dark);
  --cite-fg: var(--cite-fg-dark);
  --scroll-track: var(--scroll-track-dark);
  --scroll-thumb: var(--scroll-thumb-dark);
}

:root:has(> head > meta[name="color-scheme"][content="light"]) {
  color-scheme: light;
  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --surface-elev: var(--surface-elev-light);
  --fg: var(--fg-light);
  --fg-muted: var(--fg-muted-light);
  --border: var(--border-light);
  --accent: var(--accent-light);
  --accent-soft: var(--accent-soft-light);
  --code-bg: var(--code-bg-light);
  --code-inline: var(--code-inline-light);
  --cite-bg: var(--cite-bg-light);
  --cite-fg: var(--cite-fg-light);
  --scroll-track: var(--scroll-track-light);
  --scroll-thumb: var(--scroll-thumb-light);
}

@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(var(--bg-light), var(--bg-dark));
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --surface-elev: light-dark(var(--surface-elev-light), var(--surface-elev-dark));
    --fg: light-dark(var(--fg-light), var(--fg-dark));
    --fg-muted: light-dark(var(--fg-muted-light), var(--fg-muted-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --accent: light-dark(var(--accent-light), var(--accent-dark));
    --accent-soft: light-dark(var(--accent-soft-light), var(--accent-soft-dark));
    --code-bg: light-dark(var(--code-bg-light), var(--code-bg-dark));
    --code-inline: light-dark(var(--code-inline-light), var(--code-inline-dark));
    --cite-bg: light-dark(var(--cite-bg-light), var(--cite-bg-dark));
    --cite-fg: light-dark(var(--cite-fg-light), var(--cite-fg-dark));
    --scroll-track: light-dark(var(--scroll-track-light), var(--scroll-track-dark));
    --scroll-thumb: light-dark(var(--scroll-thumb-light), var(--scroll-thumb-dark));
  }
}

html {
  accent-color: var(--accent);
  scrollbar-color: var(--scroll-thumb) var(--scroll-track);
  scroll-padding-top: calc(var(--header-h) + 20px);
}

*, *::before, *::after { box-sizing: border-box; }

body {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.72;
  color: var(--fg);
  background: var(--bg);
  -webkit-font-smoothing: antialiased;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Theme toggle icon visibility driven purely by CSS + meta */
.theme-toggle .icon-to-light { display: none; }
.theme-toggle .icon-to-dark { display: inline-flex; }
@media (prefers-color-scheme: dark) {
  .theme-toggle .icon-to-light { display: inline-flex; }
  .theme-toggle .icon-to-dark { display: none; }
}
:root:has(> head > meta[name="color-scheme"][content="dark"]) .theme-toggle .icon-to-light { display: inline-flex; }
:root:has(> head > meta[name="color-scheme"][content="dark"]) .theme-toggle .icon-to-dark { display: none; }
:root:has(> head > meta[name="color-scheme"][content="light"]) .theme-toggle .icon-to-light { display: none; }
:root:has(> head > meta[name="color-scheme"][content="light"]) .theme-toggle .icon-to-dark { display: inline-flex; }

/* Header */
.site-header {
  position: sticky;
  top: 0;
  z-index: 30;
  height: var(--header-h);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 20px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}

.header-left, .header-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  text-decoration: none;
  color: var(--fg);
  font-weight: 700;
  font-size: 15px;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.brand-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  text-decoration: none;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.icon-btn:hover {
  border-color: var(--accent);
  background: var(--surface-elev);
}

.search-trigger {
  min-width: 200px;
  justify-content: space-between;
  color: var(--fg-muted);
}

.kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg-muted);
}

.menu-btn {
  display: none;
  width: 34px;
  padding: 0;
}

/* Main 3-column Shell */
.layout-shell {
  max-width: 1460px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--toc-w);
  align-items: start;
}

.sidebar {
  position: sticky;
  top: var(--header-h);
  height: calc(100vh - var(--header-h));
  overflow-y: auto;
  padding: 16px 14px 32px;
  border-right: 1px solid var(--border);
  background: var(--surface);
  scrollbar-width: thin;
}

.sidebar-filter {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  margin-bottom: 12px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 12.5px;
}

.sidebar-filter:focus {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}

.nav-tree { display: flex; flex-direction: column; gap: 2px; }
.nav-group { margin: 1px 0; }
.nav-summary {
  list-style: none;
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  border-radius: 7px;
  user-select: none;
}
.nav-summary::-webkit-details-marker { display: none; }
.nav-chevron {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--fg-muted);
}
.nav-chevron::before {
  content: "▸";
  font-size: 11px;
  transition: transform 0.15s ease;
}
.nav-group[open] > .nav-summary > .nav-chevron::before {
  transform: rotate(90deg);
}
.nav-children {
  margin-left: 11px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
}

.nav-link, .nav-group-label {
  display: block;
  flex: 1;
  padding: 5px 8px;
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.45;
  color: var(--fg-muted);
  text-decoration: none;
  word-break: break-word;
}
.nav-group-label { font-weight: 600; color: var(--fg); }
.nav-link:hover { color: var(--fg); background: var(--surface-elev); }
.nav-link.is-active {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}

/* Article Content */
.content-wrap {
  min-width: 0;
  padding: 32px 44px 64px;
  max-width: 900px;
  width: 100%;
  margin: 0 auto;
}

.doc-meta-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--fg-muted);
}

.kind-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
  font-size: 11.5px;
}

.doc-title {
  margin: 0 0 14px;
  font-size: clamp(1.65rem, 2.4vw, 2.1rem);
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--fg);
}

.doc-summary {
  margin: 0 0 24px;
  padding: 14px 16px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 14px;
  line-height: 1.65;
}

.prose h1, .prose h2, .prose h3, .prose h4 {
  color: var(--fg);
  font-weight: 700;
  line-height: 1.35;
  margin-top: 1.9em;
  margin-bottom: 0.7em;
  position: relative;
}
.prose h2 {
  font-size: 1.38rem;
  padding-bottom: 0.35em;
  border-bottom: 1px solid var(--border);
}
.prose h3 { font-size: 1.12rem; }
.prose h4 { font-size: 1rem; }

.heading-anchor {
  position: absolute;
  left: -1.1em;
  color: var(--accent);
  text-decoration: none;
  opacity: 0;
  font-weight: 500;
  transition: opacity 0.15s ease;
}
.prose h1:hover .heading-anchor,
.prose h2:hover .heading-anchor,
.prose h3:hover .heading-anchor,
.prose h4:hover .heading-anchor,
.heading-anchor:focus { opacity: 1; }

.prose p { margin: 0 0 1em; }
.prose ul, .prose ol { margin: 0 0 1.1em; padding-left: 1.55em; }
.prose li { margin: 0.3em 0; }
.prose li.task-item { list-style: none; margin-left: -1.2em; }
.prose hr { border: 0; border-top: 1px solid var(--border); margin: 2em 0; }

.prose a {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: color-mix(in srgb, var(--accent) 45%, transparent);
}
.prose a:hover { text-decoration-color: var(--accent); }

.prose code {
  font-family: var(--font-mono);
  font-size: 0.87em;
  padding: 0.14em 0.38em;
  border-radius: 5px;
  background: var(--code-inline);
  word-break: break-word;
}

.prose a.cite-link {
  text-decoration: none;
}
.prose a.cite-link code {
  background: var(--cite-bg);
  color: var(--cite-fg);
  border: 1px solid color-mix(in srgb, var(--cite-fg) 22%, transparent);
}
.prose a.cite-link:hover code {
  border-color: var(--cite-fg);
}

.prose a.wiki-ref { text-decoration: none; }
.prose a.wiki-ref code {
  background: var(--accent-soft);
  color: var(--accent);
}

.code-block, .mermaid-card {
  margin: 1.25em 0;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--code-bg);
  overflow: hidden;
}

.code-header, .mermaid-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 12px;
  font-size: 11.5px;
  color: var(--fg-muted);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.code-lang { font-family: var(--font-mono); text-transform: lowercase; }

.copy-btn {
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.copy-btn:hover { color: var(--fg); border-color: var(--accent); }

.code-block pre {
  margin: 0;
  padding: 14px 16px;
  overflow-x: auto;
  line-height: 1.55;
  font-size: 13px;
}
.code-block pre code {
  padding: 0;
  background: transparent;
  word-break: normal;
}

.mermaid-card pre.mermaid {
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  white-space: pre;
}
.mermaid-card .mermaid-rendered {
  padding: 16px;
  overflow-x: auto;
  display: flex;
  justify-content: center;
}
.mermaid-card svg { max-width: 100%; height: auto; }

.table-wrap {
  margin: 1.25em 0;
  overflow-x: auto;
  border-radius: var(--radius);
  border: 1px solid var(--border);
}
.prose table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}
.prose th, .prose td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
}
.prose thead th {
  background: var(--surface);
  font-weight: 600;
  white-space: nowrap;
}
.prose tbody tr:last-child td { border-bottom: 0; }
.prose tbody tr:hover { background: color-mix(in srgb, var(--surface) 60%, transparent); }

.prose blockquote {
  margin: 1.2em 0;
  padding: 10px 16px;
  border-left: 3px solid var(--border);
  background: var(--surface);
  color: var(--fg-muted);
  border-radius: 0 8px 8px 0;
}
.prose blockquote > :last-child { margin-bottom: 0; }

.callout {
  margin: 1.2em 0;
  padding: 12px 16px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  border-left: 4px solid var(--accent);
  background: var(--surface);
}
.callout-title { font-weight: 700; font-size: 13px; margin-bottom: 6px; color: var(--accent); }
.callout-warning, .callout-caution { border-left-color: #d97706; }
.callout-warning .callout-title, .callout-caution .callout-title { color: #d97706; }
.callout-tip { border-left-color: #059669; }
.callout-tip .callout-title { color: #059669; }
.callout-body > :last-child { margin-bottom: 0; }

.prose img { max-width: 100%; height: auto; border-radius: 8px; }

/* Tags, Related, Prev/Next, Footer */
.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 28px;
}
.tag-chip {
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--fg-muted);
}

.related-box {
  margin-top: 28px;
  padding: 16px 18px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--surface);
}
.related-box h3 { margin: 0 0 10px; font-size: 13.5px; color: var(--fg); }
.related-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}
.related-card {
  display: block;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  text-decoration: none;
  color: var(--fg);
  font-size: 13px;
  font-weight: 500;
}
.related-card:hover { border-color: var(--accent); color: var(--accent); }

.pager {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 32px;
  padding-top: 22px;
  border-top: 1px solid var(--border);
}
.pager-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  text-decoration: none;
  color: var(--fg);
  background: var(--surface);
}
.pager-card:hover { border-color: var(--accent); }
.pager-card.next { text-align: right; }
.pager-label { font-size: 11.5px; color: var(--fg-muted); }
.pager-title { font-size: 13.5px; font-weight: 600; color: var(--accent); }

.site-footer {
  margin-top: 32px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--fg-muted);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}
.site-footer a { color: var(--fg-muted); }

/* Right TOC */
.toc {
  position: sticky;
  top: var(--header-h);
  max-height: calc(100vh - var(--header-h));
  overflow-y: auto;
  padding: 24px 16px 32px 12px;
  font-size: 12.5px;
  scrollbar-width: thin;
}
.toc-title {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--fg-muted);
  margin: 0 0 10px;
}
.toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-left: 1px solid var(--border);
}
.toc-item a {
  display: block;
  padding: 4px 0 4px 12px;
  color: var(--fg-muted);
  text-decoration: none;
  line-height: 1.4;
  border-left: 2px solid transparent;
  margin-left: -1px;
}
.toc-item.lvl-3 a { padding-left: 22px; font-size: 12px; }
.toc-item a:hover, .toc-item a.is-active {
  color: var(--accent);
  border-left-color: var(--accent);
}

/* Search Modal Dialog (closedby="any" + Safari fallback) */
dialog.SearchDialog {
  width: min(640px, calc(100vw - 24px));
  max-height: min(76vh, 620px);
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg);
  color: var(--fg);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
  overflow: hidden;
  margin-top: min(10vh, 72px);
}
dialog.SearchDialog::backdrop {
  background: rgba(2, 6, 23, 0.55);
  backdrop-filter: blur(3px);
}
.search-shell {
  display: flex;
  flex-direction: column;
  max-height: min(76vh, 620px);
}
.search-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.search-input {
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 15px;
  outline: none;
}
.search-results {
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.search-hit {
  display: block;
  padding: 10px 12px;
  border-radius: 9px;
  text-decoration: none;
  color: var(--fg);
  border: 1px solid transparent;
}
.search-hit:hover, .search-hit.is-selected {
  background: var(--surface);
  border-color: var(--accent);
}
.search-hit-title { font-weight: 600; font-size: 14px; color: var(--accent); }
.search-hit-meta { font-size: 11.5px; color: var(--fg-muted); margin-top: 2px; }
.search-hit-snippet { font-size: 12.5px; color: var(--fg-muted); margin-top: 4px; line-height: 1.45; }
.search-empty { padding: 24px 16px; text-align: center; color: var(--fg-muted); font-size: 13.5px; }

/* Mobile Navigation Drawer (<dialog> + scroll-snap + scroll-driven backdrop) */
.Drawer {
  --drawer-width: min(20em, 80dvw, 100dvw - 24px);
  --drawer-backdrop: 0;
  inset: 0;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  overflow: visible;
}
.Drawer::backdrop {
  background: #000;
  opacity: calc(var(--drawer-backdrop) / 2);
}
.Drawer-scroller {
  position: relative;
  display: grid;
  grid-template-columns: var(--drawer-width) 100%;
  overflow-x: scroll;
  overscroll-behavior: none;
  scrollbar-width: none;
  scroll-snap-type: x mandatory;
}
@media (prefers-reduced-motion: no-preference) {
  .Drawer-scroller { scroll-behavior: smooth; }
}
.Drawer-scroller::after {
  content: "";
  scroll-snap-align: end;
  scroll-initial-target: nearest;
}
.Drawer-sheet {
  display: grid;
  grid-template-rows: auto 1fr;
  height: 100svh;
  background: var(--surface);
  color: var(--fg);
  border-right: 1px solid var(--border);
  overflow-y: auto;
  scroll-snap-align: start;
  padding: 14px;
}
.Drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border);
  font-weight: 700;
}

@supports (animation-timeline: scroll()) {
  .Drawer {
    timeline-scope: --drawer-fade;
    animation: fade-drawer-backdrop linear both;
    animation-timeline: --drawer-fade;
  }
  .Drawer-scroller {
    scroll-timeline: --drawer-fade x;
  }
  @property --drawer-backdrop {
    syntax: "<number>";
    inherits: true;
    initial-value: 0;
  }
  @keyframes fade-drawer-backdrop {
    0% { --drawer-backdrop: 1; }
    100% { --drawer-backdrop: 0; }
  }
}

@supports not (scrollbar-color: auto) {
  .sidebar, .toc { scrollbar-width: auto; }
  .sidebar::-webkit-scrollbar, .toc::-webkit-scrollbar { width: 8px; height: 8px; }
  .sidebar::-webkit-scrollbar-thumb, .toc::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 4px; }
  .sidebar::-webkit-scrollbar-track, .toc::-webkit-scrollbar-track { background: var(--scroll-track); }
}

/* Responsive Breakpoints */
@media (max-width: 1180px) {
  .layout-shell { grid-template-columns: var(--sidebar-w) minmax(0, 1fr); }
  .toc { display: none; }
}
@media (max-width: 860px) {
  .layout-shell { grid-template-columns: minmax(0, 1fr); }
  .sidebar { display: none; }
  .menu-btn { display: inline-flex; }
  .content-wrap { padding: 20px 18px 48px; }
  .search-trigger { min-width: auto; }
  .search-trigger .search-label, .search-trigger .kbd { display: none; }
  .pager { grid-template-columns: minmax(0, 1fr); }
}
`;
}

function buildStaticAppJs(): string {
  return `(() => {
  const THEME_KEY = "rwiki-color-scheme";
  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  const darkMql = window.matchMedia("(prefers-color-scheme: dark)");

  function getStoredScheme() {
    try {
      const v = localStorage.getItem(THEME_KEY);
      return v === "light" || v === "dark" ? v : null;
    } catch {
      return null;
    }
  }

  function getResolvedScheme() {
    const stored = getStoredScheme();
    if (stored) return stored;
    return darkMql.matches ? "dark" : "light";
  }

  function applySchemeMeta(stored) {
    if (!metaScheme) return;
    metaScheme.content = stored ?? "light dark";
  }

  // Two-state toggle following modern dark-mode-toggle semantics:
  // Target = opposite of currently rendered scheme; if target matches OS default, remove stored override.
  const themeBtn = document.getElementById("theme-toggle");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const currentRendered = getResolvedScheme();
      const target = currentRendered === "dark" ? "light" : "dark";
      const systemScheme = darkMql.matches ? "dark" : "light";
      let nextStored = null;
      if (target !== systemScheme) {
        nextStored = target;
        try { localStorage.setItem(THEME_KEY, target); } catch {}
      } else {
        try { localStorage.removeItem(THEME_KEY); } catch {}
      }
      applySchemeMeta(nextStored);
      void renderMermaidDiagrams();
    });
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_KEY) return;
    applySchemeMeta(getStoredScheme());
    void renderMermaidDiagrams();
  });

  // React to OS theme changes (never clears explicit stored preference)
  darkMql.addEventListener("change", () => {
    if (!getStoredScheme()) {
      void renderMermaidDiagrams();
    }
  });

  // Sidebar quick filter
  const filterInput = document.getElementById("sidebar-filter");
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      const q = filterInput.value.trim().toLowerCase();
      const nav = document.getElementById("desktop-nav");
      if (!nav) return;
      const links = nav.querySelectorAll("a.nav-link");
      links.forEach((a) => {
        const match = !q || (a.textContent || "").toLowerCase().includes(q);
        a.style.display = match ? "" : "none";
      });
      const groups = nav.querySelectorAll("details.nav-group");
      groups.forEach((g) => {
        if (!q) {
          g.style.display = "";
          return;
        }
        const anyVisible = Array.from(g.querySelectorAll("a.nav-link")).some(
          (a) => a.style.display !== "none",
        );
        g.style.display = anyVisible ? "" : "none";
        if (anyVisible) g.open = true;
      });
    });
  }

  // Copy code buttons
  document.querySelectorAll("[data-copy-code]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const block = btn.closest(".code-block");
      const code = block?.querySelector("pre code")?.textContent ?? "";
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        const orig = btn.textContent;
        btn.textContent = "已复制";
        setTimeout(() => { btn.textContent = orig; }, 1600);
      } catch {
        btn.textContent = "复制失败";
        setTimeout(() => { btn.textContent = "复制"; }, 1600);
      }
    });
  });

  // TOC active scroll-spy
  const tocLinks = Array.from(document.querySelectorAll(".toc-item a"));
  if (tocLinks.length > 0 && "IntersectionObserver" in window) {
    const headingEls = tocLinks
      .map((a) => document.getElementById((a.getAttribute("href") || "").slice(1)))
      .filter(Boolean);
    const linkById = new Map(
      tocLinks.map((a) => [(a.getAttribute("href") || "").slice(1), a]),
    );
    const tocObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          const activeId = visible[0].target.id;
          tocLinks.forEach((a) => a.classList.remove("is-active"));
          linkById.get(activeId)?.classList.add("is-active");
        }
      },
      { rootMargin: "-64px 0px -72% 0px", threshold: 0 },
    );
    headingEls.forEach((el) => tocObserver.observe(el));
  }

  // Search Modal Dialog (closedby="any" + Safari fallback + keyboard nav)
  const searchDialog = document.getElementById("search-dialog");
  const searchOpenBtn = document.getElementById("search-open");
  const searchCloseBtn = document.getElementById("search-close");
  const searchInput = document.getElementById("search-input");
  const searchResults = document.getElementById("search-results");
  let selectedIdx = 0;

  function openSearch() {
    if (!searchDialog) return;
    if (!searchDialog.open) searchDialog.showModal();
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
    renderSearchResults(searchInput?.value ?? "");
  }

  if (searchOpenBtn) searchOpenBtn.addEventListener("click", openSearch);
  if (searchCloseBtn) searchCloseBtn.addEventListener("click", () => searchDialog?.close());

  // Mandatory light-dismiss fallback for browsers without closedby (Safari)
  if (searchDialog && !("closedBy" in HTMLDialogElement.prototype)) {
    searchDialog.addEventListener("click", (event) => {
      if (event.target !== searchDialog) return;
      const rect = searchDialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) searchDialog.close();
    });
  }

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
      return;
    }
    if (
      event.key === "/" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !(document.activeElement instanceof HTMLInputElement) &&
      !(document.activeElement instanceof HTMLTextAreaElement)
    ) {
      event.preventDefault();
      openSearch();
    }
  });

  function scoreDoc(doc, terms) {
    const title = (doc.title || "").toLowerCase();
    const summary = (doc.summary || "").toLowerCase();
    const tags = (doc.tags || []).join(" ").toLowerCase();
    const headings = (doc.headings || []).join(" ").toLowerCase();
    const text = (doc.text || "").toLowerCase();
    let score = 0;
    for (const t of terms) {
      let matched = false;
      if (title.includes(t)) { score += 12; matched = true; }
      if (headings.includes(t)) { score += 6; matched = true; }
      if (tags.includes(t)) { score += 5; matched = true; }
      if (summary.includes(t)) { score += 4; matched = true; }
      if (text.includes(t)) { score += 2; matched = true; }
      if (!matched) return 0;
    }
    return score;
  }

  function buildSnippet(doc, firstTerm) {
    const source = doc.summary || doc.text || "";
    if (!firstTerm) return source.slice(0, 140);
    const lower = (doc.text || "").toLowerCase();
    const pos = lower.indexOf(firstTerm);
    if (pos === -1) return source.slice(0, 140);
    const start = Math.max(0, pos - 40);
    const end = Math.min(doc.text.length, pos + 110);
    return (start > 0 ? "…" : "") + doc.text.slice(start, end) + (end < doc.text.length ? "…" : "");
  }

  function renderSearchResults(query) {
    if (!searchResults) return;
    const docs = Array.isArray(window.__RWIKI_SEARCH_INDEX__)
      ? window.__RWIKI_SEARCH_INDEX__
      : [];
    const q = query.trim().toLowerCase();
    const terms = q ? q.split(/\\s+/).filter(Boolean) : [];
    const hits = terms.length === 0
      ? docs.slice(0, 10)
      : docs
          .map((d) => ({ doc: d, score: scoreDoc(d, terms) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 16)
          .map((x) => x.doc);

    selectedIdx = 0;
    if (hits.length === 0) {
      searchResults.innerHTML = '<div class="search-empty">未找到匹配的文档条目</div>';
      return;
    }
    searchResults.innerHTML = "";
    hits.forEach((doc, idx) => {
      const a = document.createElement("a");
      a.className = "search-hit" + (idx === 0 ? " is-selected" : "");
      a.href = doc.href;
      const tEl = document.createElement("div");
      tEl.className = "search-hit-title";
      tEl.textContent = doc.title;
      const mEl = document.createElement("div");
      mEl.className = "search-hit-meta";
      mEl.textContent = doc.id + (doc.kind ? " · " + doc.kind : "");
      const sEl = document.createElement("div");
      sEl.className = "search-hit-snippet";
      sEl.textContent = buildSnippet(doc, terms[0] || "");
      a.append(tEl, mEl, sEl);
      searchResults.appendChild(a);
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
    searchInput.addEventListener("keydown", (event) => {
      const links = Array.from(searchResults?.querySelectorAll(".search-hit") ?? []);
      if (links.length === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        selectedIdx = (selectedIdx + 1) % links.length;
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        selectedIdx = (selectedIdx - 1 + links.length) % links.length;
      } else if (event.key === "Enter") {
        event.preventDefault();
        links[selectedIdx]?.click();
        return;
      } else {
        return;
      }
      links.forEach((el, idx) => el.classList.toggle("is-selected", idx === selectedIdx));
      links[selectedIdx]?.scrollIntoView({ block: "nearest" });
    });
  }

  // Mobile Navigation Drawer (<dialog> + scroll-snap + IntersectionObserver + fallbacks)
  const drawer = document.getElementById("mobile-drawer");
  const drawerOpenBtn = document.getElementById("drawer-open");
  const drawerCloseBtn = document.getElementById("drawer-close");
  const scroller = drawer?.querySelector(".Drawer-scroller");
  const sheet = drawer?.querySelector(".Drawer-sheet");

  if (drawer && drawerOpenBtn && drawerCloseBtn && scroller && sheet) {
    async function openDrawer() {
      drawer.showModal();
      if (!CSS.supports("scroll-initial-target", "nearest")) {
        scroller.scrollTo({ left: scroller.offsetWidth, behavior: "instant" });
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      }
      scroller.scrollTo({ left: 0, behavior: "auto" });
    }

    function closeDrawer() {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: "auto" });
    }

    if (!CSS.supports("animation-timeline: scroll()")) {
      scroller.addEventListener("scroll", () => {
        const w = sheet.offsetWidth || 1;
        const ratio = Math.max(0, Math.min(1, 1 - scroller.scrollLeft / w));
        drawer.style.setProperty("--drawer-backdrop", String(ratio));
      });
    }

    const visibleThreshold = Math.min(0.05, 1 / Math.max(window.innerWidth, 320));
    const drawerObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        if (entry.intersectionRatio < visibleThreshold && drawer.open) {
          drawer.close();
          drawerOpenBtn.setAttribute("aria-expanded", "false");
        }
        if (entry.intersectionRatio === 1) {
          drawerOpenBtn.setAttribute("aria-expanded", "true");
        }
      },
      { root: drawer, threshold: [visibleThreshold, 1] },
    );
    drawerObserver.observe(sheet);

    drawerOpenBtn.addEventListener("click", openDrawer);
    drawerCloseBtn.addEventListener("click", closeDrawer);
    drawer.addEventListener("click", (event) => {
      if (!sheet.contains(event.target)) closeDrawer();
    });
    drawer.addEventListener("cancel", (event) => {
      if (event.cancelable) {
        event.preventDefault();
        closeDrawer();
      }
    });
  }

  // Progressive Mermaid rendering (gracefully keeps code block if offline)
  let mermaidModPromise = null;
  let mermaidRenderSeq = 0;

  async function renderMermaidDiagrams() {
    const blocks = Array.from(document.querySelectorAll(".mermaid-card"));
    if (blocks.length === 0) return;

    // Cache original source on first pass
    for (const card of blocks) {
      if (!card.dataset.mermaidSrc) {
        const pre = card.querySelector("pre.mermaid");
        if (pre) card.dataset.mermaidSrc = pre.textContent ?? "";
      }
    }

    try {
      if (!mermaidModPromise) {
        mermaidModPromise = import(
          "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs"
        );
      }
      const mod = await mermaidModPromise;
      const mermaid = mod.default ?? mod;
      const theme = getResolvedScheme() === "dark" ? "dark" : "default";
      mermaid.initialize({
        startOnLoad: false,
        theme,
        securityLevel: "strict",
        fontFamily: "inherit",
      });
      for (const card of blocks) {
        const src = card.dataset.mermaidSrc;
        if (!src) continue;
        try {
          mermaidRenderSeq += 1;
          const { svg } = await mermaid.render("rwiki-mmd-" + mermaidRenderSeq, src);
          const existingPre = card.querySelector("pre.mermaid");
          let container = card.querySelector(".mermaid-rendered");
          if (!container) {
            container = document.createElement("div");
            container.className = "mermaid-rendered";
            card.appendChild(container);
          }
          container.innerHTML = svg;
          if (existingPre) existingPre.style.display = "none";
        } catch {
          // Leave clean code block fallback visible for this diagram
        }
      }
    } catch {
      // Offline or diagram syntax edge case: leave clean styled code fallback visible
    }
  }

  void renderMermaidDiagrams();
})();
`;
}

function renderHtmlPage(params: {
  entry: ParsedEntry;
  repoName: string;
  ownerRepo: string;
  branch: string;
  shortSha: string;
  syncedAt: string;
  totalPages: number;
  navHtml: string;
  bodyHtml: string;
  headings: TocHeading[];
  relatedEntries: ParsedEntry[];
  prevEntry: ParsedEntry | null;
  nextEntry: ParsedEntry | null;
}): string {
  const {
    entry,
    repoName,
    ownerRepo,
    branch,
    shortSha,
    syncedAt,
    totalPages,
    navHtml,
    bodyHtml,
    headings,
    relatedEntries,
    prevEntry,
    nextEntry,
  } = params;

  const repoHref = ownerRepo ? `https://github.com/${ownerRepo}` : "";
  const kindLabel = KIND_LABELS_ZH[entry.kind] ?? entry.kind;
  const pageTitle = `${entry.title} · ${repoName} Wiki`;

  const tocHtml =
    headings.length > 0
      ? `<aside class="toc" aria-label="本页目录"><div class="toc-title">本页目录</div><ul class="toc-list">${headings
          .map(
            (h) =>
              `<li class="toc-item lvl-${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`,
          )
          .join("")}</ul></aside>`
      : `<aside class="toc" aria-hidden="true"></aside>`;

  const tagsHtml =
    entry.tags.length > 0
      ? `<div class="tag-row">${entry.tags
          .map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`)
          .join("")}</div>`
      : "";

  const relatedHtml =
    relatedEntries.length > 0
      ? `<section class="related-box"><h3>相关文档</h3><div class="related-grid">${relatedEntries
          .map(
            (r) =>
              `<a class="related-card" href="${escapeHtml(r.href)}">${escapeHtml(r.title)}</a>`,
          )
          .join("")}</div></section>`
      : "";

  const pagerHtml =
    prevEntry || nextEntry
      ? `<nav class="pager" aria-label="相邻页面">${
          prevEntry
            ? `<a class="pager-card prev" href="${escapeHtml(prevEntry.href)}"><span class="pager-label">← 上一篇</span><span class="pager-title">${escapeHtml(prevEntry.title)}</span></a>`
            : "<div></div>"
        }${
          nextEntry
            ? `<a class="pager-card next" href="${escapeHtml(nextEntry.href)}"><span class="pager-label">下一篇 →</span><span class="pager-title">${escapeHtml(nextEntry.title)}</span></a>`
            : "<div></div>"
        }</nav>`
      : "";

  const summaryHtml = entry.summary
    ? `<p class="doc-summary">${escapeHtml(entry.summary)}</p>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <script>
    try {
      const s = localStorage.getItem("rwiki-color-scheme");
      if (s === "light" || s === "dark") {
        document.querySelector('meta[name="color-scheme"]').content = s;
      }
    } catch {}
  </script>
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(entry.summary || pageTitle)}" />
  <link rel="stylesheet" href="assets/style.css" />
</head>
<body>
  <header class="site-header">
    <div class="header-left">
      <button type="button" id="drawer-open" class="icon-btn menu-btn" aria-label="打开文档导航" aria-expanded="false" aria-controls="mobile-drawer">☰</button>
      <a class="brand" href="index.html">
        <span>${escapeHtml(repoName)}</span>
        <span class="brand-badge">Wiki · ${totalPages}</span>
      </a>
    </div>
    <div class="header-right">
      <button type="button" id="search-open" class="icon-btn search-trigger" aria-label="搜索 Wiki 文档">
        <span class="search-label">搜索文档...</span>
        <span class="kbd">⌘K</span>
      </button>
      ${
        repoHref
          ? `<a class="icon-btn" href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer" aria-label="打开 GitHub 仓库">GitHub ↗</a>`
          : ""
      }
      <button type="button" id="theme-toggle" class="icon-btn theme-toggle" title="切换浅色/深色主题">
        <span class="icon-to-dark" aria-hidden="true">☾</span>
        <span class="icon-to-dark sr-only">切换到深色主题</span>
        <span class="icon-to-light" aria-hidden="true">☀</span>
        <span class="icon-to-light sr-only">切换到浅色主题</span>
      </button>
    </div>
  </header>

  <div class="layout-shell">
    <aside class="sidebar" aria-label="文档目录">
      <input id="sidebar-filter" class="sidebar-filter" type="search" placeholder="筛选目录..." aria-label="筛选侧边栏目录" />
      <nav id="desktop-nav" class="nav-tree">${navHtml}</nav>
    </aside>

    <main class="content-wrap">
      <article>
        <div class="doc-meta-top">
          <span class="kind-pill">${escapeHtml(kindLabel)}</span>
          <span>${escapeHtml(entry.id)}</span>
          ${entry.originAt ? `<span>· 更新于 ${escapeHtml(entry.originAt.slice(0, 10))}</span>` : ""}
        </div>
        <h1 class="doc-title">${escapeHtml(entry.title)}</h1>
        ${summaryHtml}
        <div class="prose">
${bodyHtml}
        </div>
        ${tagsHtml}
        ${relatedHtml}
        ${pagerHtml}
      </article>
      <footer class="site-footer">
        <span>由 RepoWiki 自动生成 · ${
          repoHref
            ? `<a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ownerRepo)}</a>`
            : escapeHtml(repoName)
        } (${escapeHtml(branch)} @ <code>${escapeHtml(shortSha)}</code>)</span>
        <span>发布时间：${escapeHtml(syncedAt)}</span>
      </footer>
    </main>

    ${tocHtml}
  </div>

  <dialog id="mobile-drawer" class="Drawer" aria-label="移动端文档导航">
    <div class="Drawer-scroller">
      <nav class="Drawer-sheet">
        <div class="Drawer-head">
          <span>${escapeHtml(repoName)} Wiki</span>
          <button type="button" id="drawer-close" class="icon-btn" aria-label="关闭导航" autofocus>✕</button>
        </div>
        <div class="nav-tree">${navHtml}</div>
      </nav>
    </div>
  </dialog>

  <dialog id="search-dialog" class="SearchDialog" closedby="any" aria-label="全文搜索 Wiki">
    <div class="search-shell">
      <div class="search-head">
        <input id="search-input" class="search-input" type="search" placeholder="搜索标题、标签、正文关键词..." autocomplete="off" />
        <button type="button" id="search-close" class="icon-btn" aria-label="关闭搜索">Esc</button>
      </div>
      <div id="search-results" class="search-results" role="region" aria-live="polite"></div>
    </div>
  </dialog>

  <script defer src="assets/search-index.js"></script>
  <script defer src="assets/app.js"></script>
</body>
</html>
`;
}

function render404Page(repoName: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>404 · ${escapeHtml(repoName)} Wiki</title>
  <link rel="stylesheet" href="assets/style.css" />
</head>
<body>
  <main class="content-wrap" style="text-align:center;padding-top:18vh;">
    <h1 class="doc-title">页面未找到 (404)</h1>
    <p style="color:var(--fg-muted);margin-bottom:24px;">该文档可能已移动或重命名。</p>
    <a class="icon-btn" href="index.html">返回 ${escapeHtml(repoName)} Wiki 首页</a>
  </main>
</body>
</html>
`;
}

export async function renderKnowledgeToStaticSite(options: {
  rootPath: string;
  outDir: string;
  ownerRepo: string;
  branch: string;
  repoName: string;
  headSha: string;
}): Promise<{ pages: number; entryIds: string[] }> {
  const { rootPath, outDir, ownerRepo, branch, repoName, headSha } = options;
  const rwikiDir = path.join(rootPath, ".rwiki");
  const rwikiStat = await fs.lstat(rwikiDir);
  if (rwikiStat.isSymbolicLink() || !rwikiStat.isDirectory()) {
    throw new Error(".rwiki is a symbolic link or not a regular directory");
  }
  const knowledgeDir = path.join(rwikiDir, "knowledge");
  const knowledgeStat = await fs.lstat(knowledgeDir);
  if (knowledgeStat.isSymbolicLink() || !knowledgeStat.isDirectory()) {
    throw new Error(".rwiki/knowledge is a symbolic link or not a regular directory");
  }

  const lsFilesRes = await runCmd("git", rootPath, ["ls-files"], 8_000);
  const knownFiles = new Set(
    lsFilesRes.ok
      ? lsFilesRes.stdout
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  );

  const entries: ParsedEntry[] = [];
  const walk = async (dir: string, prefix: string, depth: number) => {
    if (depth > 6) return;
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        await walk(full, prefix ? `${prefix}/${item.name}` : item.name, depth + 1);
      } else if (item.isFile() && item.name.endsWith(".md")) {
        const st = await fs.lstat(full).catch(() => null);
        if (!st || st.isSymbolicLink() || !st.isFile() || st.size > 4 * 1024 * 1024) {
          continue;
        }
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        const relId = rel.replace(/\.md$/i, "");
        const raw = await fs.readFile(full, "utf8");
        entries.push(parseEntryMarkdown(raw, relId, rel));
      }
    }
  };
  await walk(knowledgeDir, "", 0);

  if (entries.length === 0) {
    throw new Error("未在 .rwiki/knowledge 中找到任何 Markdown 文档。");
  }

  const sortedEntries = sortEntries(entries);
  const homeEntry =
    sortedEntries.find((e) => e.id === "overview") ??
    sortedEntries.find((e) => e.id === "architecture") ??
    sortedEntries[0];

  const usedSlugs = new Set<string>(["index", "404"]);
  for (const e of sortedEntries) {
    if (e.id === homeEntry.id) {
      e.slug = "index";
      e.href = "index.html";
      continue;
    }
    let candidate = slugifyEntryId(e.id);
    let n = 2;
    while (usedSlugs.has(candidate.toLowerCase())) {
      candidate = `${slugifyEntryId(e.id)}-${n}`;
      n += 1;
    }
    usedSlugs.add(candidate.toLowerCase());
    e.slug = candidate;
    e.href = `${candidate}.html`;
  }

  const entriesById = new Map<string, ParsedEntry>();
  for (const e of sortedEntries) entriesById.set(e.id, e);

  const navTree = buildNavTree(sortedEntries);
  const orderedFlat = flattenNavEntries(navTree);

  const assetsDir = path.join(outDir, "assets");
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.writeFile(path.join(outDir, ".nojekyll"), "", "utf8");
  await fs.writeFile(path.join(assetsDir, "style.css"), buildStaticCss(), "utf8");
  await fs.writeFile(path.join(assetsDir, "app.js"), buildStaticAppJs(), "utf8");
  await fs.writeFile(path.join(outDir, "404.html"), render404Page(repoName), "utf8");

  const shortSha = headSha ? headSha.slice(0, 7) : "local";
  const syncedAt = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";

  const searchIndex: Array<{
    id: string;
    href: string;
    title: string;
    summary: string;
    kind: string;
    tags: string[];
    headings: string[];
    text: string;
  }> = [];

  for (let idx = 0; idx < orderedFlat.length; idx += 1) {
    const entry = orderedFlat[idx];
    // Strip a leading duplicate H1 if it matches title
    const cleanedBody = entry.body.replace(/^#\s+[^\n]+\n+/, (match) => {
      const h1Text = match.replace(/^#\s+/, "").trim();
      return h1Text === entry.title ? "" : match;
    });

    const rendered = renderMarkdownToHtml(cleanedBody, {
      ownerRepo,
      branch,
      knownFiles,
      entriesById,
      currentEntryId: entry.id,
    });

    const relatedEntries = entry.related
      .map((rid) => entriesById.get(rid))
      .filter((r): r is ParsedEntry => Boolean(r && r.id !== entry.id));

    const navHtml = renderNavHtml(navTree, entry.id);
    const html = renderHtmlPage({
      entry,
      repoName,
      ownerRepo,
      branch,
      shortSha,
      syncedAt,
      totalPages: orderedFlat.length,
      navHtml,
      bodyHtml: rendered.html,
      headings: rendered.headings,
      relatedEntries,
      prevEntry: idx > 0 ? orderedFlat[idx - 1] : null,
      nextEntry: idx + 1 < orderedFlat.length ? orderedFlat[idx + 1] : null,
    });

    await fs.writeFile(path.join(outDir, entry.href), html, "utf8");

    searchIndex.push({
      id: entry.id,
      href: entry.href,
      title: entry.title,
      summary: entry.summary,
      kind: KIND_LABELS_ZH[entry.kind] ?? entry.kind,
      tags: entry.tags,
      headings: rendered.headings.map((h) => h.text),
      text: stripMarkdownToPlainText(entry.body).slice(0, 2600),
    });
  }

  const indexJson = JSON.stringify(searchIndex);
  await fs.writeFile(path.join(assetsDir, "search-index.json"), indexJson, "utf8");
  await fs.writeFile(
    path.join(assetsDir, "search-index.js"),
    `window.__RWIKI_SEARCH_INDEX__=${indexJson.replace(/</g, "\\u003c")};\n`,
    "utf8",
  );

  return {
    pages: orderedFlat.length,
    entryIds: orderedFlat.map((e) => e.id),
  };
}

// ---------------------------------------------------------------------------
// GitHub Pages API probe & auto-activation via `gh api`
// ---------------------------------------------------------------------------

interface PagesApiProbe {
  ghCliAvailable: boolean;
  ghAuthenticated: boolean;
  enabled: boolean | null;
  htmlUrl: string | null;
  sourceBranch: string | null;
  buildType: string | null;
  checkedAt: number;
}

const pagesProbeCache = new Map<string, PagesApiProbe>();
const PAGES_PROBE_TTL_MS = 30_000;

async function probeGithubPagesApi(
  cwd: string,
  ownerRepo: string,
  forceRefresh = false,
): Promise<PagesApiProbe> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = pagesProbeCache.get(ownerRepo);
    if (cached && now - cached.checkedAt < PAGES_PROBE_TTL_MS) {
      return cached;
    }
  }

  const apiRes = await runCmd("gh", cwd, ["api", `repos/${ownerRepo}/pages`], 15_000);
  if (apiRes.ok) {
    try {
      const parsed = JSON.parse(apiRes.stdout) as {
        html_url?: string;
        build_type?: string;
        source?: { branch?: string; path?: string };
      };
      const res: PagesApiProbe = {
        ghCliAvailable: true,
        ghAuthenticated: true,
        enabled: true,
        htmlUrl: typeof parsed.html_url === "string" ? parsed.html_url : null,
        sourceBranch:
          typeof parsed.source?.branch === "string" ? parsed.source.branch : null,
        buildType: typeof parsed.build_type === "string" ? parsed.build_type : null,
        checkedAt: now,
      };
      pagesProbeCache.set(ownerRepo, res);
      return res;
    } catch {
      // fall through
    }
  }

  const combined = `${apiRes.stderr}\n${apiRes.stdout}`.toLowerCase();
  if (
    combined.includes("enoent") ||
    combined.includes("spawn gh") ||
    combined.includes("command not found")
  ) {
    const res: PagesApiProbe = {
      ghCliAvailable: false,
      ghAuthenticated: false,
      enabled: null,
      htmlUrl: null,
      sourceBranch: null,
      buildType: null,
      checkedAt: now,
    };
    pagesProbeCache.set(ownerRepo, res);
    return res;
  }

  if (
    combined.includes("not logged into") ||
    combined.includes("gh auth login") ||
    combined.includes("http 401") ||
    combined.includes("bad credentials")
  ) {
    const res: PagesApiProbe = {
      ghCliAvailable: true,
      ghAuthenticated: false,
      enabled: null,
      htmlUrl: null,
      sourceBranch: null,
      buildType: null,
      checkedAt: now,
    };
    pagesProbeCache.set(ownerRepo, res);
    return res;
  }

  const notFound = combined.includes("404") || combined.includes("not found");
  const res: PagesApiProbe = {
    ghCliAvailable: true,
    ghAuthenticated: true,
    enabled: notFound ? false : null,
    htmlUrl: null,
    sourceBranch: null,
    buildType: null,
    checkedAt: now,
  };
  pagesProbeCache.set(ownerRepo, res);
  return res;
}

export async function inspectGithubPagesSync(
  rootPath: string,
  options?: { probeRemote?: boolean },
): Promise<GithubPagesSyncStatus> {
  const syncRec = await getGithubWikiSyncRecord(rootPath);
  if (!rootPath.trim() || !(await isExistingDirectory(rootPath))) {
    return {
      isGitRepo: false,
      remoteUrl: "",
      isGithubRemote: false,
      ownerRepo: "",
      defaultBranch: "main",
      pagesBranch: DEFAULT_PAGES_BRANCH,
      expectedPagesUrl: "",
      pagesEnabled: null,
      pagesUrl: "",
      pagesSourceBranch: null,
      pagesBuildType: null,
      ghCliAvailable: false,
      ghAuthenticated: false,
      hasKnowledge: false,
      workflowRelPath: GITHUB_PAGES_WORKFLOW_REL_PATH,
      workflowExists: false,
      autoPublishEnabled: syncRec.autoPublishPages,
      lastPublishAt: syncRec.lastPagesAt,
      lastPublishOk: syncRec.lastPagesOk,
      lastPublishUrl: syncRec.lastPagesUrl,
      lastPublishMessage: syncRec.lastPagesMessage,
      lastPublishPages: syncRec.lastPagesCount,
    };
  }

  const [insideRes, remoteRes, originHeadRes, curBranchRes] = await Promise.all([
    runCmd("git", rootPath, ["rev-parse", "--is-inside-work-tree"], 5_000),
    runCmd("git", rootPath, ["remote", "get-url", "origin"], 5_000),
    runCmd("git", rootPath, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], 5_000),
    runCmd("git", rootPath, ["rev-parse", "--abbrev-ref", "HEAD"], 5_000),
  ]);

  const isGitRepo = insideRes.ok && insideRes.stdout === "true";
  const remoteUrl = remoteRes.ok ? remoteRes.stdout : "";
  const parsed = parseGithubRemoteUrl(remoteUrl);
  const originBranch = originHeadRes.ok
    ? originHeadRes.stdout.replace(/^origin\//, "")
    : "";
  const defaultBranch =
    sanitizeBranchName(originBranch) ||
    sanitizeBranchName(curBranchRes.ok ? curBranchRes.stdout : "") ||
    "main";
  const expectedPagesUrl = parsed
    ? deriveExpectedPagesUrl(parsed.ownerRepo, parsed.host)
    : "";

  let hasKnowledge = false;
  try {
    const kDir = path.join(rootPath, ".rwiki", "knowledge");
    const st = await fs.lstat(kDir);
    if (!st.isSymbolicLink() && st.isDirectory()) {
      const items = await fs.readdir(kDir);
      hasKnowledge = items.some((n) => n !== ".gitkeep");
    }
  } catch {
    hasKnowledge = false;
  }

  let workflowExists = false;
  try {
    const st = await fs.lstat(path.join(rootPath, GITHUB_PAGES_WORKFLOW_REL_PATH));
    workflowExists = !st.isSymbolicLink() && st.isFile();
  } catch {
    workflowExists = false;
  }

  let probe: PagesApiProbe | null = null;
  if (isGitRepo && parsed) {
    probe = await probeGithubPagesApi(
      rootPath,
      parsed.ownerRepo,
      Boolean(options?.probeRemote),
    );
  }

  const pagesUrl = probe?.htmlUrl || syncRec.lastPagesUrl || expectedPagesUrl;

  return {
    isGitRepo,
    remoteUrl,
    isGithubRemote: Boolean(parsed),
    ownerRepo: parsed?.ownerRepo ?? "",
    defaultBranch,
    pagesBranch: DEFAULT_PAGES_BRANCH,
    expectedPagesUrl,
    pagesEnabled: probe?.enabled ?? null,
    pagesUrl,
    pagesSourceBranch: probe?.sourceBranch ?? null,
    pagesBuildType: probe?.buildType ?? null,
    ghCliAvailable: probe?.ghCliAvailable ?? false,
    ghAuthenticated: probe?.ghAuthenticated ?? false,
    hasKnowledge,
    workflowRelPath: GITHUB_PAGES_WORKFLOW_REL_PATH,
    workflowExists,
    autoPublishEnabled: syncRec.autoPublishPages,
    lastPublishAt: syncRec.lastPagesAt,
    lastPublishOk: syncRec.lastPagesOk,
    lastPublishUrl: syncRec.lastPagesUrl,
    lastPublishMessage: syncRec.lastPagesMessage,
    lastPublishPages: syncRec.lastPagesCount,
  };
}

async function copyDirContents(srcDir: string, dstDir: string): Promise<void> {
  await fs.mkdir(dstDir, { recursive: true });
  const items = await fs.readdir(srcDir, { withFileTypes: true });
  for (const item of items) {
    const src = path.join(srcDir, item.name);
    const dst = path.join(dstDir, item.name);
    if (item.isDirectory()) {
      await copyDirContents(src, dst);
    } else if (item.isFile()) {
      await fs.copyFile(src, dst);
    }
  }
}

async function clearDirExceptGit(dir: string): Promise<void> {
  const items = await fs.readdir(dir, { withFileTypes: true });
  for (const item of items) {
    if (item.name === ".git") continue;
    await fs.rm(path.join(dir, item.name), { recursive: true, force: true });
  }
}

const pagesPublishLocks = new Map<string, Promise<unknown>>();

export function publishGithubPagesNow(
  rootPath: string,
  options?: { branch?: string; trigger?: WikiPushTrigger; runId?: string | null },
): Promise<GithubPagesPublishResult> {
  const key = path.resolve(rootPath);
  const prev = pagesPublishLocks.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => publishGithubPagesNowInternal(rootPath, options));
  pagesPublishLocks.set(key, next);
  return next;
}

async function publishGithubPagesNowInternal(
  rootPath: string,
  options?: { branch?: string; trigger?: WikiPushTrigger; runId?: string | null },
): Promise<GithubPagesPublishResult> {
  const startedAt = Date.now();
  const trigger: WikiPushTrigger = options?.trigger ?? "manual";
  const runId = options?.runId ?? null;
  const pagesBranch =
    sanitizeBranchName(options?.branch || DEFAULT_PAGES_BRANCH) ||
    DEFAULT_PAGES_BRANCH;
  const status = await inspectGithubPagesSync(rootPath, { probeRemote: true });

  if (!status.isGitRepo || !status.isGithubRemote) {
    const msg = "当前目录不是 GitHub 仓库，无法发布到 GitHub Pages。";
    await recordPushHistory(rootPath, {
      target: "github-pages",
      trigger,
      ok: false,
      changed: false,
      pages: 0,
      branch: pagesBranch,
      commit: null,
      url: null,
      runId,
      durationMs: Date.now() - startedAt,
      message: msg,
    }).catch(() => {});
    return {
      ok: false,
      changed: false,
      pages: 0,
      pagesUrl: "",
      apiEnabled: false,
      alreadyEnabled: false,
      message: msg,
    };
  }

  if (!status.hasKnowledge) {
    const msg = "当前仓库尚无 .rwiki/knowledge 知识条目，请先生成 Wiki。";
    await recordPushHistory(rootPath, {
      target: "github-pages",
      trigger,
      ok: false,
      changed: false,
      pages: 0,
      branch: pagesBranch,
      commit: null,
      url: status.pagesUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
      message: msg,
    }).catch(() => {});
    return {
      ok: false,
      changed: false,
      pages: 0,
      pagesUrl: status.pagesUrl,
      apiEnabled: false,
      alreadyEnabled: false,
      message: msg,
    };
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-gh-pages-"));
  const buildDir = path.join(tmpRoot, "site");
  const repoDir = path.join(tmpRoot, "repo");

  try {
    const headRes = await runCmd("git", rootPath, ["rev-parse", "HEAD"], 5_000);
    const headSha = headRes.ok ? headRes.stdout : "";
    const repoName = status.ownerRepo.split("/")[1] || path.basename(rootPath);

    await fs.mkdir(buildDir, { recursive: true });
    const rendered = await renderKnowledgeToStaticSite({
      rootPath,
      outDir: buildDir,
      ownerRepo: status.ownerRepo,
      branch: status.defaultBranch,
      repoName,
      headSha,
    });

    // Check if remote pagesBranch already exists
    const lsRemote = await runCmd(
      "git",
      rootPath,
      ["ls-remote", "--heads", "--", status.remoteUrl, pagesBranch],
      15_000,
    );
    const remoteBranchExists = lsRemote.ok && Boolean(lsRemote.stdout.trim());

    await fs.mkdir(repoDir, { recursive: true });
    if (remoteBranchExists) {
      const cloneRes = await runCmd(
        "git",
        repoDir,
        [
          "clone",
          "--depth",
          "1",
          "--single-branch",
          "--branch",
          pagesBranch,
          "--",
          status.remoteUrl,
          ".",
        ],
        45_000,
      );
      if (!cloneRes.ok) {
        const msg = `克隆 ${pagesBranch} 分支失败：${cloneRes.stderr || cloneRes.stdout}`;
        await recordGithubPagesPublishResult(rootPath, {
          ok: false,
          url: status.pagesUrl || null,
          message: msg,
          pages: 0,
          changed: false,
          trigger,
          branch: pagesBranch,
          commit: null,
          runId,
          durationMs: Date.now() - startedAt,
        });
        return {
          ok: false,
          changed: false,
          pages: 0,
          pagesUrl: status.pagesUrl,
          apiEnabled: false,
          alreadyEnabled: false,
          message: msg,
        };
      }
      await clearDirExceptGit(repoDir);
    } else {
      await runCmd("git", repoDir, ["init"], 8_000);
      await runCmd("git", repoDir, ["checkout", "-b", pagesBranch], 8_000);
      await runCmd("git", repoDir, ["remote", "add", "--", "origin", status.remoteUrl], 8_000);
    }

    await copyDirContents(buildDir, repoDir);

    const statusRes = await runCmd("git", repoDir, ["status", "--porcelain"], 8_000);
    let changed = Boolean(statusRes.stdout.trim());
    let pushedCommit: string | null = null;

    if (changed) {
      const nameRes = await runCmd("git", rootPath, ["config", "user.name"], 5_000);
      const emailRes = await runCmd("git", rootPath, ["config", "user.email"], 5_000);
      const userName = (nameRes.ok && nameRes.stdout) || "RepoWiki Bot";
      const userEmail =
        (emailRes.ok && emailRes.stdout) || "repowiki@users.noreply.github.com";

      await runCmd("git", repoDir, ["config", "--", "user.name", userName], 5_000);
      await runCmd("git", repoDir, ["config", "--", "user.email", userEmail], 5_000);
      await runCmd("git", repoDir, ["add", "-A"], 15_000);

      const commitMsg = `docs(pages): publish ${rendered.pages} RepoWiki pages (${headSha ? headSha.slice(0, 7) : "local"})`;
      const commitRes = await runCmd("git", repoDir, ["commit", "-m", commitMsg], 20_000);
      if (!commitRes.ok) {
        const msg = `提交静态站变更失败：${commitRes.stderr || commitRes.stdout}`;
        await recordGithubPagesPublishResult(rootPath, {
          ok: false,
          url: status.pagesUrl || null,
          message: msg,
          pages: rendered.pages,
          changed: false,
          trigger,
          branch: pagesBranch,
          commit: null,
          runId,
          durationMs: Date.now() - startedAt,
        });
        return {
          ok: false,
          changed: false,
          pages: rendered.pages,
          pagesUrl: status.pagesUrl,
          apiEnabled: false,
          alreadyEnabled: false,
          message: msg,
        };
      }

      const pushRes = await runCmd(
        "git",
        repoDir,
        ["push", "origin", `HEAD:${pagesBranch}`],
        60_000,
      );
      if (!pushRes.ok) {
        const msg = `推送到 ${pagesBranch} 分支失败：${pushRes.stderr || pushRes.stdout}`;
        await recordGithubPagesPublishResult(rootPath, {
          ok: false,
          url: status.pagesUrl || null,
          message: msg,
          pages: rendered.pages,
          changed: false,
          trigger,
          branch: pagesBranch,
          commit: null,
          runId,
          durationMs: Date.now() - startedAt,
        });
        return {
          ok: false,
          changed: false,
          pages: rendered.pages,
          pagesUrl: status.pagesUrl,
          apiEnabled: false,
          alreadyEnabled: false,
          message: msg,
        };
      }
      const pushedShaRes = await runCmd("git", repoDir, ["rev-parse", "HEAD"], 5_000);
      if (pushedShaRes.ok && pushedShaRes.stdout) {
        pushedCommit = pushedShaRes.stdout;
      }
    }

    // Step 2: Ensure GitHub Pages is enabled via official `gh api` (0 clicks!)
    let finalUrl = status.pagesUrl || status.expectedPagesUrl;
    let apiEnabled = false;
    let alreadyEnabled = false;
    let apiNote = "";

    const postProbe = await probeGithubPagesApi(rootPath, status.ownerRepo, true);
    if (postProbe.enabled === true) {
      apiEnabled = true;
      alreadyEnabled = true;
      if (postProbe.htmlUrl) finalUrl = postProbe.htmlUrl;
      if (
        postProbe.sourceBranch &&
        postProbe.sourceBranch !== pagesBranch
      ) {
        apiNote = `（注意：仓库 Pages 当前配置源为 ${postProbe.sourceBranch} 分支 / ${postProbe.buildType ?? "legacy"}，未覆盖原有设置）`;
      }
    } else if (postProbe.ghCliAvailable && postProbe.ghAuthenticated) {
      const enableRes = await runCmd(
        "gh",
        rootPath,
        [
          "api",
          "-X",
          "POST",
          `repos/${status.ownerRepo}/pages`,
          "-f",
          "build_type=legacy",
          "-f",
          `source[branch]=${pagesBranch}`,
          "-f",
          "source[path]=/",
        ],
        20_000,
      );
      if (enableRes.ok) {
        apiEnabled = true;
        try {
          const created = JSON.parse(enableRes.stdout) as { html_url?: string };
          if (created.html_url) finalUrl = created.html_url;
        } catch {
          // keep expected url
        }
        pagesProbeCache.set(status.ownerRepo, {
          ghCliAvailable: true,
          ghAuthenticated: true,
          enabled: true,
          htmlUrl: finalUrl,
          sourceBranch: pagesBranch,
          buildType: "legacy",
          checkedAt: Date.now(),
        });
        apiNote = "（已自动通过 GitHub API 开启 Pages，首次部署约 30-60 秒生效）";
      } else {
        const errText = `${enableRes.stderr} ${enableRes.stdout}`.trim();
        if (errText.toLowerCase().includes("409") || errText.toLowerCase().includes("already")) {
          apiEnabled = true;
          alreadyEnabled = true;
        } else {
          apiNote = `（${pagesBranch} 分支已推送，但自动开启 Pages API 返回错误：${errText.slice(0, 180)}；私有仓库免费版可能不支持 Pages）`;
        }
      }
    } else {
      apiNote = postProbe.ghCliAvailable
        ? "（gh-pages 已推送；运行 `gh auth login` 后可全自动开启 Pages，或在仓库 Settings -> Pages 选择 gh-pages）"
        : "（gh-pages 已推送；未检测到 gh CLI，请在仓库 Settings -> Pages 选择 gh-pages 分支）";
    }

    const msg = changed
      ? `已发布 ${rendered.pages} 篇 Wiki 到 GitHub Pages：${finalUrl}${apiNote}`
      : `GitHub Pages 静态站已是最新（${rendered.pages} 篇）：${finalUrl}${apiNote}`;

    await recordGithubPagesPublishResult(rootPath, {
      ok: true,
      url: finalUrl,
      message: msg,
      pages: rendered.pages,
      changed,
      trigger,
      branch: pagesBranch,
      commit: pushedCommit,
      runId,
      durationMs: Date.now() - startedAt,
    });

    return {
      ok: true,
      changed,
      pages: rendered.pages,
      pagesUrl: finalUrl,
      apiEnabled,
      alreadyEnabled,
      message: msg,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export function buildGithubPagesWorkflowYaml(branches: string[]): string {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const b of branches) {
    const safe = sanitizeBranchName(b);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      normalized.push(safe);
    }
  }
  if (normalized.length === 0) {
    normalized.push("main", "master");
  }
  const branchLines = normalized
    .map((b) => `      - ${JSON.stringify(b)}`)
    .join("\n");

  return `name: Deploy RepoWiki to GitHub Pages

"on":
  push:
    branches:
${branchLines}
    paths:
      - ".rwiki/knowledge/**"
      - ".github/workflows/deploy-wiki-pages.yml"
  workflow_dispatch:

permissions:
  contents: write
  pages: write
  id-token: write

concurrency:
  group: deploy-repowiki-pages
  cancel-in-progress: false

jobs:
  deploy-pages:
    name: Build & Publish .rwiki/knowledge to gh-pages
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: "22"

      - name: Check knowledge entries
        id: check
        run: |
          if [ ! -d ".rwiki/knowledge" ] || [ -z "$(find .rwiki/knowledge -type f -name '*.md' -print -quit)" ]; then
            echo "No Markdown entries found in .rwiki/knowledge; skipping Pages deploy."
            echo "has_entries=false" >> "$GITHUB_OUTPUT"
          else
            echo "has_entries=true" >> "$GITHUB_OUTPUT"
          fi

      - name: Render static Wiki site
        if: steps.check.outputs.has_entries == 'true'
        env:
          REPO_SLUG: \${{ github.repository }}
          REF_NAME: \${{ github.ref_name }}
          COMMIT_SHA: \${{ github.sha }}
        run: |
          if [ -f "scripts/publish-github-pages.mjs" ]; then
            node scripts/publish-github-pages.mjs . --dry-run _rwiki_site
          else
            node - <<'NODE'
            const fs = require("node:fs");
            const path = require("node:path");
            const { execFileSync } = require("node:child_process");

            const root = process.cwd();
            const kDir = path.join(root, ".rwiki", "knowledge");
            const outDir = path.join(root, "_rwiki_site");
            const ownerRepo = process.env.REPO_SLUG || "";
            const branch = process.env.REF_NAME || "main";
            const shortSha = (process.env.COMMIT_SHA || "local").slice(0, 7);
            const repoName = ownerRepo.split("/")[1] || path.basename(root);

            fs.mkdirSync(outDir, { recursive: true });
            fs.writeFileSync(path.join(outDir, ".nojekyll"), "");

            const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
            const entries = [];
            function walk(dir, prefix) {
              for (const it of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, it.name);
                if (it.isDirectory()) walk(full, prefix ? prefix + "/" + it.name : it.name);
                else if (it.isFile() && it.name.endsWith(".md")) {
                  const rel = prefix ? prefix + "/" + it.name : it.name;
                  const id = rel.replace(/\\.md$/i, "");
                  const raw = fs.readFileSync(full, "utf8").replace(/\\r\\n/g, "\\n");
                  let title = id, summary = "", body = raw;
                  if (raw.startsWith("---\\n")) {
                    const end = raw.indexOf("\\n---\\n", 4);
                    if (end !== -1) {
                      const fm = raw.slice(4, end);
                      body = raw.slice(end + 5).replace(/^\\n+/, "");
                      const tm = fm.match(/^title:\\s*(.+)$/m);
                      const sm = fm.match(/^summary:\\s*(.+)$/m);
                      if (tm) title = tm[1].trim().replace(/^["']|["']$/g, "");
                      if (sm) summary = sm[1].trim().replace(/^["']|["']$/g, "");
                    }
                  }
                  entries.push({ id, title, summary, body });
                }
              }
            }
            walk(kDir, "");
            entries.sort((a, b) => (a.id === "overview" ? -1 : b.id === "overview" ? 1 : a.id.localeCompare(b.id)));
            const home = entries.find((e) => e.id === "overview") || entries[0];
            for (const e of entries) {
              e.href = e.id === home.id ? "index.html" : e.id.replace(/\\//g, "--").replace(/[^A-Za-z0-9._\\u4e00-\\u9fff-]/g, "-") + ".html";
            }
            const nav = entries.map((e) => '<a style="display:block;padding:6px 10px;border-radius:6px;text-decoration:none;color:inherit" href="' + esc(e.href) + '">' + esc(e.title) + '</a>').join("");
            for (const e of entries) {
              const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>' + esc(e.title) + ' · ' + esc(repoName) + ' Wiki</title><style>:root{color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}body{margin:0;display:grid;grid-template-columns:260px minmax(0,1fr);min-height:100vh}aside{border-right:1px solid color-mix(in srgb,CanvasText 15%,transparent);padding:16px}main{padding:28px 36px;max-width:860px}pre{white-space:pre-wrap;font-family:inherit;line-height:1.7}@media(max-width:800px){body{grid-template-columns:1fr}aside{border-right:0;border-bottom:1px solid color-mix(in srgb,CanvasText 15%,transparent)}}</style></head><body><aside><h3>' + esc(repoName) + ' Wiki</h3>' + nav + '</aside><main><h1>' + esc(e.title) + '</h1>' + (e.summary ? '<blockquote>' + esc(e.summary) + '</blockquote>' : '') + '<pre>' + esc(e.body) + '</pre><hr><small>RepoWiki · ' + esc(ownerRepo) + ' (' + esc(branch) + ' @ ' + esc(shortSha) + ')</small></main></body></html>';
              fs.writeFileSync(path.join(outDir, e.href), html);
            }
            console.log("Rendered " + entries.length + " pages.");
            NODE
          fi

      - name: Push to gh-pages branch
        if: steps.check.outputs.has_entries == 'true'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          set -eu
          REMOTE_URL="https://x-access-token:\${GH_TOKEN}@\${GITHUB_SERVER_URL#https://}/\${GITHUB_REPOSITORY}.git"
          rm -rf _gh_pages_repo
          if git ls-remote --heads "$REMOTE_URL" gh-pages | grep -q gh-pages; then
            git clone --depth 1 --single-branch --branch gh-pages "$REMOTE_URL" _gh_pages_repo
            find _gh_pages_repo -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
          else
            mkdir -p _gh_pages_repo
            git -C _gh_pages_repo init
            git -C _gh_pages_repo checkout -b gh-pages
            git -C _gh_pages_repo remote add origin "$REMOTE_URL"
          fi
          cp -R _rwiki_site/. _gh_pages_repo/
          cd _gh_pages_repo
          if [ -n "$(git status --porcelain)" ]; then
            git config user.name "github-actions[bot]"
            git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
            git add -A
            git commit -m "docs(pages): deploy RepoWiki (\${GITHUB_SHA::7})"
            git push origin HEAD:gh-pages
          fi

      - name: Ensure GitHub Pages is enabled
        if: steps.check.outputs.has_entries == 'true'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          if ! gh api "repos/\${GITHUB_REPOSITORY}/pages" >/dev/null 2>&1; then
            gh api -X POST "repos/\${GITHUB_REPOSITORY}/pages" \
              -f build_type=legacy \
              -f source[branch]=gh-pages \
              -f source[path]=/ || true
          fi
`;
}

export async function installGithubPagesWorkflow(
  rootPath: string,
  requestedBranches?: string[],
): Promise<GithubPagesWorkflowInstallResult> {
  const status = await inspectGithubPagesSync(rootPath);
  if (!(await isExistingDirectory(rootPath))) {
    return {
      ok: false,
      workflowPath: "",
      workflowRelPath: GITHUB_PAGES_WORKFLOW_REL_PATH,
      branches: [],
      pagesUrl: "",
      message: `目录不存在：${rootPath}`,
    };
  }

  const branches =
    requestedBranches && requestedBranches.length > 0
      ? requestedBranches
      : Array.from(new Set([status.defaultBranch, "main", "master"].filter(Boolean)));

  const workflowsDir = path.join(rootPath, ".github", "workflows");
  const workflowPath = path.join(workflowsDir, "deploy-wiki-pages.yml");

  await assertConfinedNoSymlinkPath(
    rootPath,
    path.join(rootPath, ".github"),
    ".github directory",
  );
  await assertConfinedNoSymlinkPath(
    rootPath,
    workflowsDir,
    ".github/workflows directory",
  );
  await assertConfinedNoSymlinkPath(
    rootPath,
    workflowPath,
    "GitHub Actions Pages workflow file",
  );

  await fs.mkdir(workflowsDir, { recursive: true });
  const content = buildGithubPagesWorkflowYaml(branches);
  const tmpPath = `${workflowPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o644 });
  await fs.rename(tmpPath, workflowPath);

  return {
    ok: true,
    workflowPath,
    workflowRelPath: GITHUB_PAGES_WORKFLOW_REL_PATH,
    branches,
    pagesUrl: status.pagesUrl || status.expectedPagesUrl,
    message: `已生成 ${GITHUB_PAGES_WORKFLOW_REL_PATH}（监听分支：${branches.join(", ")}）`,
  };
}
