import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type AgentToolDefinition,
  defineAgentTool,
  type PluginHandlerContext,
} from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import { z } from "zod";
import type {
  WikiChatDiffLine,
  WikiChatProposal,
  WikiChatToolTrace,
} from "../shared/rpc";
import type { RepoWikiSettingsValues } from "../shared/settings";
import { makeJobKey, resolveWikiTarget } from "./lang-workspace";
import {
  execRwiki,
  isValidEnvName,
  parseJsonSafe,
  redactSecrets,
  resolveRwikiBinary,
  type WikiJobManager,
} from "./rwiki";

const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_SESSIONS = 30;
const MAX_DIFF_DISPLAY_LINES = 140;
const MAX_API_TOOL_ROUNDS = 6;

const ENTRY_ID_RE = /^[a-zA-Z0-9._/-]+$/;

export function assertValidWikiEntryId(raw: string): string {
  const trimmed = raw.trim().replace(/\.md$/i, "");
  if (
    !trimmed ||
    trimmed.length > 200 ||
    !ENTRY_ID_RE.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.includes("..") ||
    trimmed.includes("//")
  ) {
    throw new Error(`Invalid Wiki entryId: ${raw}`);
  }
  return trimmed;
}

export async function resolveKnowledgeEntryPath(
  effectiveRoot: string,
  entryId: string,
): Promise<{ safeId: string; knowledgeReal: string; filePath: string }> {
  const safeId = assertValidWikiEntryId(entryId);
  const rwikiDir = path.join(effectiveRoot, ".rwiki");
  const rwikiStat = await fs.lstat(rwikiDir);
  if (rwikiStat.isSymbolicLink() || !rwikiStat.isDirectory()) {
    throw new Error(".rwiki is not a regular directory");
  }
  const knowledgeDir = path.join(rwikiDir, "knowledge");
  const knowledgeStat = await fs.lstat(knowledgeDir);
  if (knowledgeStat.isSymbolicLink() || !knowledgeStat.isDirectory()) {
    throw new Error(".rwiki/knowledge is not a regular directory");
  }
  const knowledgeReal = await fs.realpath(knowledgeDir);
  const filePath = path.resolve(knowledgeReal, `${safeId}.md`);
  const rel = path.relative(knowledgeReal, filePath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Entry path escapes .rwiki/knowledge");
  }
  return { safeId, knowledgeReal, filePath };
}

async function assertNoSymlinkParentsUnder(
  knowledgeReal: string,
  filePath: string,
): Promise<void> {
  const relDir = path.relative(knowledgeReal, path.dirname(filePath));
  if (relDir.startsWith("..") || path.isAbsolute(relDir)) {
    throw new Error("Target directory escapes .rwiki/knowledge");
  }
  if (!relDir || relDir === ".") return;
  const parts = relDir.split(path.sep).filter(Boolean);
  let cur = knowledgeReal;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(
          `Refusing to traverse symlink or non-directory inside .rwiki/knowledge: ${part}`,
        );
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        // Remaining segments do not exist yet
        break;
      }
      throw err;
    }
  }
}

export async function readKnowledgeEntrySafe(
  effectiveRoot: string,
  entryId: string,
): Promise<{ safeId: string; filePath: string; content: string }> {
  const { safeId, knowledgeReal, filePath } = await resolveKnowledgeEntryPath(
    effectiveRoot,
    entryId,
  );
  await assertNoSymlinkParentsUnder(knowledgeReal, filePath);
  const st = await fs.lstat(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Wiki entry is not a regular file: ${safeId}`);
  }
  const realFile = await fs.realpath(filePath);
  const realRel = path.relative(knowledgeReal, realFile);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new Error("Entry path resolves outside .rwiki/knowledge");
  }
  if (st.size > MAX_ENTRY_BYTES) {
    throw new Error(`Wiki entry exceeds size limit: ${safeId}`);
  }
  const content = await fs.readFile(realFile, "utf8");
  return { safeId, filePath: realFile, content };
}

export async function writeKnowledgeEntryAtomic(
  effectiveRoot: string,
  entryId: string,
  content: string,
): Promise<string> {
  if (Buffer.byteLength(content, "utf8") > MAX_ENTRY_BYTES) {
    throw new Error("Proposed Wiki entry content exceeds size limit");
  }
  const { knowledgeReal, filePath } = await resolveKnowledgeEntryPath(
    effectiveRoot,
    entryId,
  );
  // Reject any existing symlink intermediate directories BEFORE calling mkdir
  await assertNoSymlinkParentsUnder(knowledgeReal, filePath);
  const parentDir = path.dirname(filePath);
  await fs.mkdir(parentDir, { recursive: true });
  const parentReal = await fs.realpath(parentDir);
  const parentRel = path.relative(knowledgeReal, parentReal);
  if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) {
    throw new Error("Target directory escapes .rwiki/knowledge");
  }
  const confinedTarget = path.join(parentReal, path.basename(filePath));
  try {
    const existing = await fs.lstat(confinedTarget);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error("Refusing to overwrite symlink or non-regular file");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
  const tmpPath = path.join(
    parentReal,
    `.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}.md`,
  );
  await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    await fs.rename(tmpPath, confinedTarget);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  return confinedTarget;
}

async function deleteKnowledgeEntrySafe(
  effectiveRoot: string,
  entryId: string,
): Promise<void> {
  const { knowledgeReal, filePath } = await resolveKnowledgeEntryPath(
    effectiveRoot,
    entryId,
  );
  await assertNoSymlinkParentsUnder(knowledgeReal, filePath);
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error("Refusing to delete symlink or non-regular file");
    }
    const realFile = await fs.realpath(filePath);
    const realRel = path.relative(knowledgeReal, realFile);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error("Refusing to delete path outside .rwiki/knowledge");
    }
    await fs.unlink(realFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
}

export function computeCompactDiff(
  beforeText: string,
  afterText: string,
  contextLines = 2,
): { diffLines: WikiChatDiffLine[]; addedLines: number; removedLines: number } {
  const a = beforeText === "" ? [] : beforeText.split("\n");
  const b = afterText === "" ? [] : afterText.split("\n");

  let ops: WikiChatDiffLine[];
  if (a.length * b.length <= 250_000) {
    const n = a.length;
    const m = b.length;
    const dp = new Int32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i * (m + 1) + j] = dp[(i + 1) * (m + 1) + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * (m + 1) + j];
          const right = dp[i * (m + 1) + (j + 1)];
          dp[i * (m + 1) + j] = down >= right ? down : right;
        }
      }
    }
    ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: "context", text: a[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + (j + 1)]) {
        ops.push({ type: "remove", text: a[i] });
        i++;
      } else {
        ops.push({ type: "add", text: b[j] });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: "remove", text: a[i++] });
    }
    while (j < m) {
      ops.push({ type: "add", text: b[j++] });
    }
  } else {
    // Fast prefix/suffix trim fallback for very large files
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }
    ops = [];
    for (let i = Math.max(0, prefix - contextLines); i < prefix; i++) {
      ops.push({ type: "context", text: a[i] });
    }
    for (let i = prefix; i < a.length - suffix; i++) {
      ops.push({ type: "remove", text: a[i] });
    }
    for (let j = prefix; j < b.length - suffix; j++) {
      ops.push({ type: "add", text: b[j] });
    }
    for (
      let i = a.length - suffix;
      i < Math.min(a.length, a.length - suffix + contextLines);
      i++
    ) {
      ops.push({ type: "context", text: a[i] });
    }
  }

  let addedLines = 0;
  let removedLines = 0;
  const changedIndices = new Set<number>();
  for (let idx = 0; idx < ops.length; idx++) {
    const op = ops[idx];
    if (op.type === "add") {
      addedLines++;
      changedIndices.add(idx);
    } else if (op.type === "remove") {
      removedLines++;
      changedIndices.add(idx);
    }
  }

  const keep = new Set<number>();
  for (const idx of changedIndices) {
    for (
      let k = Math.max(0, idx - contextLines);
      k <= Math.min(ops.length - 1, idx + contextLines);
      k++
    ) {
      keep.add(k);
    }
  }

  const diffLines: WikiChatDiffLine[] = [];
  let prevIdx = -1;
  for (let idx = 0; idx < ops.length; idx++) {
    if (!keep.has(idx)) continue;
    if (prevIdx !== -1 && idx > prevIdx + 1) {
      diffLines.push({ type: "context", text: "···" });
    }
    diffLines.push(ops[idx]);
    prevIdx = idx;
    if (diffLines.length >= MAX_DIFF_DISPLAY_LINES) {
      diffLines.push({
        type: "context",
        text: `··· (${ops.length - idx - 1} more lines omitted)`,
      });
      break;
    }
  }

  return { diffLines, addedLines, removedLines };
}

export function applyTargetedEdits(
  original: string,
  edits: Array<{ oldText: string; newText: string }>,
): string {
  let next = original;
  for (let i = 0; i < edits.length; i++) {
    const { oldText, newText } = edits[i];
    if (!oldText) {
      throw new Error(`Edit #${i + 1}: oldText cannot be empty`);
    }
    const first = next.indexOf(oldText);
    if (first === -1) {
      throw new Error(
        `Edit #${i + 1}: oldText not found in entry. Read the entry first and pass exact text.`,
      );
    }
    const second = next.indexOf(oldText, first + oldText.length);
    if (second !== -1) {
      throw new Error(
        `Edit #${i + 1}: oldText matched multiple locations; include more surrounding context.`,
      );
    }
    next =
      next.slice(0, first) + newText + next.slice(first + oldText.length);
  }
  return next;
}

function extractTitleFromMarkdown(content: string, fallback: string): string {
  const fmTitle = content.match(/^title:\s*(.+)$/m);
  if (fmTitle?.[1]) {
    return fmTitle[1].trim().replace(/^["']|["']$/g, "");
  }
  const h1 = content.match(/^#\s+(.+)$/m);
  if (h1?.[1]) {
    return h1[1].trim();
  }
  return fallback;
}

function buildEntryWithFrontmatter(params: {
  entryId: string;
  kind: string;
  title: string;
  summary: string;
  scope?: string[];
  content: string;
}): string {
  const trimmed = params.content.trimStart();
  if (trimmed.startsWith("---\n") || trimmed.startsWith("---\r\n")) {
    return trimmed.endsWith("\n") ? trimmed : `${trimmed}\n`;
  }
  const safeYamlStr = (s: string) => JSON.stringify(s);
  const lines = [
    "---",
    `id: ${params.entryId}`,
    `kind: ${params.kind || "guide"}`,
    `title: ${safeYamlStr(params.title)}`,
    `summary: ${safeYamlStr(params.summary)}`,
    "basis: manual",
    "managed: false",
  ];
  if (params.scope && params.scope.length > 0) {
    lines.push("scope:");
    for (const s of params.scope) {
      lines.push(`  - ${safeYamlStr(s)}`);
    }
  }
  lines.push("---", "", trimmed);
  const joined = lines.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}\n`;
}

interface InternalProposal {
  public: WikiChatProposal;
  effectiveRoot: string;
  rootPath: string;
  language: string;
  beforeContent: string | null;
  afterContent: string | null;
}

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

interface WikiChatSession {
  sessionId: string;
  rootPath: string;
  effectiveRoot: string;
  language: string;
  autoApply: boolean;
  activeEntryId: string | null;
  paseoAgentId: string | null;
  paseoProviderKey: string | null;
  apiMessages: OpenAIMessage[];
  proposals: Map<string, InternalProposal>;
  turnTraces: WikiChatToolTrace[];
  turnProposalIds: string[];
  updatedAt: number;
}

export interface WikiChatSendInput {
  sessionId: string;
  rootPath: string;
  language?: string;
  activeEntryId?: string | null;
  message: string;
  autoApply: boolean;
}

export interface WikiChatSendOutput {
  ok: boolean;
  sessionId: string;
  reply: string;
  engine: string;
  model: string;
  toolTraces: WikiChatToolTrace[];
  proposals: WikiChatProposal[];
  error: string | null;
}

export const WIKI_CHAT_SYSTEM_PROMPT = [
  "You are the RepoWiki Assistant embedded beside the Wiki reader.",
  "Your job is to help the user understand, review, and refine their repository Wiki entries in .rwiki/knowledge.",
  "",
  "CRITICAL RULES:",
  "1. ALWAYS use the provided `repowiki_*` tools to read, search, edit, create, refresh, or verify Wiki entries.",
  "2. NEVER directly write, edit, or delete files inside .rwiki/knowledge using shell commands or generic filesystem edit tools — ALWAYS call `repowiki_propose_edit`, `repowiki_propose_create`, or `repowiki_refresh_entry` so the user receives a structured review card with diff, Apply/Discard, and Undo.",
  "3. Before calling `repowiki_propose_edit`, ALWAYS read the entry first with `repowiki_read_entry` and prefer targeted `edits` patches (`[{ oldText, newText }]`) over rewriting the whole file.",
  "4. Preserve YAML frontmatter and factual source citations when editing.",
  "5. Keep answers concise, well-structured, and in the same language as the user's message.",
].join("\n");

const AGENT_PRESET_TO_PASEO_PROVIDER: Record<string, string> = {
  agy: "antigravity",
  codex: "codex",
  claude: "claude",
  omp: "omp",
  opencode: "opencode",
};

export class WikiChatManager {
  private readonly sessions = new Map<string, WikiChatSession>();
  private readonly readSettings: () => Promise<RepoWikiSettingsValues>;
  private readonly jobManager: WikiJobManager;

  constructor(
    readSettings: () => Promise<RepoWikiSettingsValues>,
    jobManager: WikiJobManager,
  ) {
    this.readSettings = readSettings;
    this.jobManager = jobManager;
  }

  getSession(sessionId: string): WikiChatSession | undefined {
    return this.sessions.get(sessionId);
  }

  private evictIfNeeded(): void {
    if (this.sessions.size < MAX_SESSIONS) return;
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, s] of this.sessions.entries()) {
      if (s.updatedAt < oldestTime) {
        oldestTime = s.updatedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      this.sessions.delete(oldestKey);
    }
  }

  private getOrCreateSession(
    sessionId: string,
    rootPath: string,
    effectiveRoot: string,
    language: string,
  ): WikiChatSession {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      if (existing.effectiveRoot !== effectiveRoot) {
        existing.effectiveRoot = effectiveRoot;
        existing.rootPath = rootPath;
        existing.language = language;
        existing.paseoAgentId = null;
        existing.paseoProviderKey = null;
        existing.apiMessages = [];
      }
      existing.updatedAt = Date.now();
      return existing;
    }
    this.evictIfNeeded();
    const created: WikiChatSession = {
      sessionId,
      rootPath,
      effectiveRoot,
      language,
      autoApply: false,
      activeEntryId: null,
      paseoAgentId: null,
      paseoProviderKey: null,
      apiMessages: [],
      proposals: new Map(),
      turnTraces: [],
      turnProposalIds: [],
      updatedAt: Date.now(),
    };
    this.sessions.set(sessionId, created);
    return created;
  }

  private async runRwikiVerify(
    effectiveRoot: string,
    settings: RepoWikiSettingsValues,
  ): Promise<{ ok: boolean; message: string }> {
    const bin = await resolveRwikiBinary(settings.rwikiPath);
    if (!bin.available) {
      return { ok: true, message: "rwiki CLI unavailable (skipped verify)" };
    }
    const res = await execRwiki(
      bin.path,
      ["-C", effectiveRoot, "--json", "verify"],
      { timeoutMs: 12_000, allowNonZero: true },
    );
    const parsed = parseJsonSafe<{
      ok?: boolean;
      errors?: number;
      warnings?: number;
      checked?: number;
    }>(res.stdout);
    if (parsed) {
      const ok = Boolean(parsed.ok);
      return {
        ok,
        message: ok
          ? `verify OK (${parsed.checked ?? 0} checked, ${parsed.warnings ?? 0} warnings)`
          : `verify failed (${parsed.errors ?? 0} errors, ${parsed.warnings ?? 0} warnings)`,
      };
    }
    return {
      ok: res.exitCode === 0,
      message: (res.stderr || res.stdout).trim().slice(0, 240) || "verify completed",
    };
  }

  private async executeWikiTool(
    session: WikiChatSession,
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<{ text: string; isError?: boolean }> {
    const settings = await this.readSettings();
    const recordTrace = (summary: string, ok: boolean) => {
      session.turnTraces.push({ name, summary, ok });
    };

    try {
      switch (name) {
        case "repowiki_list_entries": {
          const bin = await resolveRwikiBinary(settings.rwikiPath);
          if (!bin.available) {
            recordTrace("rwiki unavailable", false);
            return { text: `rwiki CLI not found at ${bin.path}`, isError: true };
          }
          const res = await execRwiki(
            bin.path,
            ["-C", session.effectiveRoot, "--json", "overview"],
            { timeoutMs: 10_000, allowNonZero: true },
          );
          const parsed = parseJsonSafe<{
            intro?: Array<{ id?: string; title?: string; kind?: string; freshness?: string }>;
            catalog?: Array<{
              kind?: string;
              entries?: Array<{ id?: string; title?: string; kind?: string; freshness?: string }>;
            }>;
          }>(res.stdout);
          const list: Array<{ id: string; title: string; kind: string; freshness: string }> = [];
          const seen = new Set<string>();
          for (const e of parsed?.intro ?? []) {
            if (e.id && !seen.has(e.id)) {
              seen.add(e.id);
              list.push({
                id: e.id,
                title: e.title ?? e.id,
                kind: e.kind ?? "overview",
                freshness: e.freshness ?? "unknown",
              });
            }
          }
          for (const g of parsed?.catalog ?? []) {
            for (const e of g.entries ?? []) {
              if (e.id && !seen.has(e.id)) {
                seen.add(e.id);
                list.push({
                  id: e.id,
                  title: e.title ?? e.id,
                  kind: e.kind ?? g.kind ?? "module",
                  freshness: e.freshness ?? "unknown",
                });
              }
            }
          }
          recordTrace(`${list.length} entries`, true);
          return { text: JSON.stringify({ count: list.length, entries: list }, null, 2) };
        }

        case "repowiki_read_entry": {
          const entryId = String(rawArgs.entryId ?? session.activeEntryId ?? "");
          const { safeId, content } = await readKnowledgeEntrySafe(
            session.effectiveRoot,
            entryId,
          );
          recordTrace(safeId, true);
          const truncated =
            content.length > 24_000
              ? `${content.slice(0, 24_000)}\n\n... (truncated, ${content.length} chars total)`
              : content;
          return { text: truncated };
        }

        case "repowiki_search": {
          const query = String(rawArgs.query ?? "").trim();
          if (!query) {
            recordTrace("empty query", false);
            return { text: "query is required", isError: true };
          }
          const bin = await resolveRwikiBinary(settings.rwikiPath);
          if (!bin.available) {
            recordTrace("rwiki unavailable", false);
            return { text: `rwiki CLI not found at ${bin.path}`, isError: true };
          }
          const res = await execRwiki(
            bin.path,
            ["-C", session.effectiveRoot, "--json", "search", "--", query],
            { timeoutMs: 10_000, allowNonZero: true },
          );
          recordTrace(`"${query.slice(0, 40)}"`, res.exitCode === 0);
          return {
            text: (res.stdout || res.stderr || "No results").slice(0, 14_000),
            isError: res.exitCode !== 0,
          };
        }

        case "repowiki_propose_edit": {
          const entryId = String(rawArgs.entryId ?? session.activeEntryId ?? "");
          const summary =
            String(rawArgs.summary ?? "").trim() || "Update Wiki entry";
          const { safeId, content: beforeContent } = await readKnowledgeEntrySafe(
            session.effectiveRoot,
            entryId,
          );

          let afterContent: string;
          const edits = Array.isArray(rawArgs.edits)
            ? (rawArgs.edits as Array<{ oldText: string; newText: string }>)
            : null;
          if (edits && edits.length > 0) {
            afterContent = applyTargetedEdits(beforeContent, edits);
          } else if (typeof rawArgs.content === "string" && rawArgs.content.trim()) {
            afterContent = rawArgs.content;
            if (!afterContent.endsWith("\n")) afterContent += "\n";
          } else {
            recordTrace(`${safeId} (missing edits/content)`, false);
            return {
              text: "Provide either non-empty `edits` array or full `content` string.",
              isError: true,
            };
          }

          if (afterContent === beforeContent) {
            recordTrace(`${safeId} (no changes)`, true);
            return { text: "No changes detected compared to the current file." };
          }
          if (!afterContent.trimStart().startsWith("---")) {
            recordTrace(`${safeId} (missing frontmatter)`, false);
            return {
              text: "Refused edit: resulting markdown is missing YAML frontmatter (`---`). Preserve existing frontmatter.",
              isError: true,
            };
          }

          const diff = computeCompactDiff(beforeContent, afterContent);
          const proposalId = `prop-${crypto.randomBytes(6).toString("hex")}`;
          const title = extractTitleFromMarkdown(afterContent, safeId);
          const internal: InternalProposal = {
            public: {
              id: proposalId,
              kind: "edit_entry",
              entryId: safeId,
              title,
              summary,
              status: "pending",
              diffLines: diff.diffLines,
              addedLines: diff.addedLines,
              removedLines: diff.removedLines,
              appliedAt: null,
              verifyOk: null,
              verifyMessage: null,
              canRevert: false,
            },
            effectiveRoot: session.effectiveRoot,
            rootPath: session.rootPath,
            language: session.language,
            beforeContent,
            afterContent,
          };
          session.proposals.set(proposalId, internal);
          session.turnProposalIds.push(proposalId);

          if (session.autoApply) {
            const applied = await this.applyProposalInternal(internal, settings);
            recordTrace(
              `${safeId} (+${diff.addedLines}/-${diff.removedLines}, auto-applied)`,
              applied.ok,
            );
            return {
              text: applied.ok
                ? `Auto-applied edit to ${safeId} (+${diff.addedLines}/-${diff.removedLines}). ${internal.public.verifyMessage ?? ""}`
                : `Failed to auto-apply edit to ${safeId}: ${applied.message}`,
              isError: !applied.ok,
            };
          }

          recordTrace(
            `${safeId} (+${diff.addedLines}/-${diff.removedLines}, pending review)`,
            true,
          );
          return {
            text: `Created edit proposal ${proposalId} for ${safeId} (+${diff.addedLines}/-${diff.removedLines}). Awaiting user confirmation in the review card.`,
          };
        }

        case "repowiki_propose_create": {
          const entryId = String(rawArgs.entryId ?? "");
          const safeId = assertValidWikiEntryId(entryId);
          const { filePath } = await resolveKnowledgeEntryPath(
            session.effectiveRoot,
            safeId,
          );
          let exists = false;
          try {
            await fs.lstat(filePath);
            exists = true;
          } catch {
            exists = false;
          }
          if (exists) {
            recordTrace(`${safeId} already exists`, false);
            return {
              text: `Entry ${safeId} already exists. Use repowiki_propose_edit instead.`,
              isError: true,
            };
          }

          const title = String(rawArgs.title ?? safeId).trim() || safeId;
          const kind = String(rawArgs.kind ?? "guide").trim() || "guide";
          const summary =
            String(rawArgs.summary ?? "").trim() || `Create ${title}`;
          const scope = Array.isArray(rawArgs.scope)
            ? rawArgs.scope.map((s) => String(s)).filter(Boolean)
            : undefined;
          const rawContent = String(rawArgs.content ?? "");
          if (!rawContent.trim()) {
            return { text: "content is required", isError: true };
          }
          const afterContent = buildEntryWithFrontmatter({
            entryId: safeId,
            kind,
            title,
            summary,
            scope,
            content: rawContent,
          });
          const diff = computeCompactDiff("", afterContent);
          const proposalId = `prop-${crypto.randomBytes(6).toString("hex")}`;
          const internal: InternalProposal = {
            public: {
              id: proposalId,
              kind: "create_entry",
              entryId: safeId,
              title,
              summary,
              status: "pending",
              diffLines: diff.diffLines,
              addedLines: diff.addedLines,
              removedLines: 0,
              appliedAt: null,
              verifyOk: null,
              verifyMessage: null,
              canRevert: false,
            },
            effectiveRoot: session.effectiveRoot,
            rootPath: session.rootPath,
            language: session.language,
            beforeContent: null,
            afterContent,
          };
          session.proposals.set(proposalId, internal);
          session.turnProposalIds.push(proposalId);

          if (session.autoApply) {
            const applied = await this.applyProposalInternal(internal, settings);
            recordTrace(`${safeId} (+${diff.addedLines}, auto-created)`, applied.ok);
            return {
              text: applied.ok
                ? `Auto-created entry ${safeId} (+${diff.addedLines} lines). ${internal.public.verifyMessage ?? ""}`
                : `Failed to auto-create ${safeId}: ${applied.message}`,
              isError: !applied.ok,
            };
          }

          recordTrace(`${safeId} (+${diff.addedLines}, pending review)`, true);
          return {
            text: `Created new entry proposal ${proposalId} for ${safeId} (+${diff.addedLines} lines). Awaiting user confirmation in the review card.`,
          };
        }

        case "repowiki_refresh_entry": {
          const entryId = assertValidWikiEntryId(
            String(rawArgs.entryId ?? session.activeEntryId ?? ""),
          );
          const summary =
            String(rawArgs.summary ?? "").trim() ||
            `Regenerate ${entryId} from latest source code`;
          const proposalId = `prop-${crypto.randomBytes(6).toString("hex")}`;
          const internal: InternalProposal = {
            public: {
              id: proposalId,
              kind: "refresh_entry",
              entryId,
              title: entryId,
              summary,
              status: "pending",
              diffLines: [
                {
                  type: "context",
                  text: `rwiki generate --only ${entryId}`,
                },
              ],
              addedLines: 0,
              removedLines: 0,
              appliedAt: null,
              verifyOk: null,
              verifyMessage: null,
              canRevert: false,
            },
            effectiveRoot: session.effectiveRoot,
            rootPath: session.rootPath,
            language: session.language,
            beforeContent: null,
            afterContent: null,
          };
          session.proposals.set(proposalId, internal);
          session.turnProposalIds.push(proposalId);

          if (session.autoApply) {
            const applied = await this.applyProposalInternal(internal, settings);
            recordTrace(`${entryId} (refresh started)`, applied.ok);
            return {
              text: applied.ok
                ? `Started regeneration job for ${entryId}.`
                : `Failed to start regeneration for ${entryId}: ${applied.message}`,
              isError: !applied.ok,
            };
          }

          recordTrace(`${entryId} (refresh pending review)`, true);
          return {
            text: `Created refresh proposal ${proposalId} to regenerate ${entryId}. Awaiting user confirmation.`,
          };
        }

        case "repowiki_verify": {
          const v = await this.runRwikiVerify(session.effectiveRoot, settings);
          recordTrace(v.message, v.ok);
          return { text: v.message, isError: !v.ok };
        }

        default:
          recordTrace("unknown tool", false);
          return { text: `Unknown tool: ${name}`, isError: true };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordTrace(msg.slice(0, 80), false);
      return { text: msg, isError: true };
    }
  }

  /**
   * Returns AgentToolDefinition[] bound to a chat session for injection via
   * Paseo's `agent.open.before` lifecycle hook.
   */
  createAgentTools(sessionId: string): AgentToolDefinition[] {
    const run = async (
      name: string,
      input: Record<string, unknown>,
    ): Promise<{ text: string; isError?: boolean }> => {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return { text: "Wiki chat session expired; please resend.", isError: true };
      }
      return this.executeWikiTool(session, name, input);
    };

    return [
      defineAgentTool({
        name: "repowiki_list_entries",
        title: "List RepoWiki Entries",
        description:
          "List all Wiki entries (id, title, kind, freshness) in the current RepoWiki knowledge base.",
        input: z.object({}),
        execute: () => run("repowiki_list_entries", {}),
      }),
      defineAgentTool({
        name: "repowiki_read_entry",
        title: "Read RepoWiki Entry",
        description:
          "Read the full markdown (YAML frontmatter + body) of a Wiki entry by its entryId.",
        input: z.object({
          entryId: z.string().describe("Wiki entry id, e.g. overview or modules/auth"),
        }),
        execute: (input) => run("repowiki_read_entry", input),
      }),
      defineAgentTool({
        name: "repowiki_search",
        title: "Search RepoWiki",
        description: "Full-text search across the RepoWiki knowledge base.",
        input: z.object({
          query: z.string().describe("Search query string"),
        }),
        execute: (input) => run("repowiki_search", input),
      }),
      defineAgentTool({
        name: "repowiki_propose_edit",
        title: "Propose Edit to Wiki Entry",
        description:
          "Propose a modification to an existing Wiki entry. Prefer targeted `edits` patches (`[{ oldText, newText }]`) after reading the entry. Shows a review card to the user (or auto-applies if Auto-Apply is enabled).",
        input: z.object({
          entryId: z.string().describe("Target Wiki entry id"),
          summary: z.string().describe("Short 1-sentence summary of what changed"),
          edits: z
            .array(
              z.object({
                oldText: z.string().describe("Exact existing text to replace"),
                newText: z.string().describe("Replacement text"),
              }),
            )
            .optional()
            .describe("Ordered exact-match replacements"),
          content: z
            .string()
            .optional()
            .describe("Full replacement markdown (including YAML frontmatter) if not using edits"),
        }),
        execute: (input) => run("repowiki_propose_edit", input),
      }),
      defineAgentTool({
        name: "repowiki_propose_create",
        title: "Propose Creating New Wiki Entry",
        description:
          "Propose creating a new Wiki entry in .rwiki/knowledge. Shows a review card to the user (or auto-applies if Auto-Apply is enabled).",
        input: z.object({
          entryId: z.string().describe("New Wiki entry id, e.g. guides/deployment"),
          title: z.string().describe("Human-readable entry title"),
          kind: z
            .string()
            .default("guide")
            .describe("Entry kind (overview, module, guide, concept, decision, architecture)"),
          summary: z.string().describe("Concise 1-sentence summary"),
          scope: z.array(z.string()).optional().describe("Relevant repo paths"),
          content: z.string().describe("Markdown body (frontmatter added automatically if omitted)"),
        }),
        execute: (input) => run("repowiki_propose_create", input),
      }),
      defineAgentTool({
        name: "repowiki_refresh_entry",
        title: "Propose Refreshing Wiki Entry",
        description:
          "Propose regenerating a stale Wiki entry from source code via `rwiki generate --only <entryId>`.",
        input: z.object({
          entryId: z.string().describe("Wiki entry id to regenerate"),
          summary: z.string().describe("Why this entry should be regenerated"),
        }),
        execute: (input) => run("repowiki_refresh_entry", input),
      }),
      defineAgentTool({
        name: "repowiki_verify",
        title: "Verify RepoWiki",
        description:
          "Run `rwiki verify` to validate Wiki frontmatter, links, and source anchors.",
        input: z.object({}),
        execute: () => run("repowiki_verify", {}),
      }),
    ];
  }

  private async resolvePaseoProviderConfig(
    settings: RepoWikiSettingsValues,
    paseo: PaseoApi,
  ): Promise<{
    providerId: string;
    model: string;
    thinkingOptionId?: string;
    agyAccount?: string;
  } | null> {
    if (settings.executorMode === "paseo" && settings.paseoProvider) {
      return {
        providerId: settings.paseoProvider,
        model: settings.paseoModel || "",
        thinkingOptionId: settings.paseoReasoningEffort || undefined,
        agyAccount:
          settings.paseoProvider === "antigravity"
            ? settings.agyAccount || undefined
            : undefined,
      };
    }

    // Try mapping agentPreset (e.g. agy -> antigravity) or picking first ready Paseo provider
    try {
      const snap = await paseo.providers.snapshot();
      const entries = snap.entries ?? [];
      const ready = entries.filter(
        (e) => e.enabled !== false && String(e.status) === "available",
      );
      if (ready.length === 0) return null;

      if (settings.executorMode === "agent") {
        const mapped = AGENT_PRESET_TO_PASEO_PROVIDER[settings.agentPreset];
        const found = ready.find((e) => e.provider === mapped);
        if (found) {
          return {
            providerId: found.provider,
            model: settings.agentModel || "",
            thinkingOptionId: settings.agentReasoningEffort || undefined,
            agyAccount:
              found.provider === "antigravity"
                ? settings.agyAccount || undefined
                : undefined,
          };
        }
      }

      const first = ready[0];
      return {
        providerId: first.provider,
        model: "",
        agyAccount:
          first.provider === "antigravity"
            ? settings.agyAccount || undefined
            : undefined,
      };
    } catch {
      return null;
    }
  }

  private async runPaseoAgentTurn(
    session: WikiChatSession,
    promptText: string,
    settings: RepoWikiSettingsValues,
    paseo: PaseoApi,
  ): Promise<{ reply: string; engine: string; model: string }> {
    const providerCfg = await this.resolvePaseoProviderConfig(settings, paseo);
    if (!providerCfg) {
      throw new Error("NO_PASEO_PROVIDER");
    }
    const providerSpec = providerCfg.model
      ? `${providerCfg.providerId}/${providerCfg.model}`
      : providerCfg.providerId;
    const providerKey = JSON.stringify(providerCfg);

    let agentHandle =
      session.paseoAgentId && session.paseoProviderKey === providerKey
        ? paseo.agents.ref(session.paseoAgentId)
        : null;

    if (!agentHandle) {
      if (session.paseoAgentId) {
        await paseo.agents.ref(session.paseoAgentId).archive().catch(() => {});
      }
      const metadata: Record<string, string | number | boolean | Record<string, string>> = {
        "repowiki.chat": {
          sessionId: session.sessionId,
          rootPath: session.rootPath,
          effectiveRoot: session.effectiveRoot,
          language: session.language,
        },
      };
      if (providerCfg.agyAccount) {
        metadata["antigravity-accounts.account"] = providerCfg.agyAccount;
      }
      agentHandle = await paseo.agents.create({
        background: true,
        cwd: session.effectiveRoot,
        title: "RepoWiki Chat",
        config: {
          provider: providerSpec,
          ...(providerCfg.thinkingOptionId
            ? { thinkingOptionId: providerCfg.thinkingOptionId }
            : {}),
        },
        metadata,
      });
      session.paseoAgentId = agentHandle.id;
      session.paseoProviderKey = providerKey;
    }

    let runRes = await agentHandle.run(promptText, { timeoutMs: 120_000 });

    // If the cached background agent was archived/gone, recreate once and retry.
    if (runRes.status === "error" && !session.turnTraces.length && session.paseoAgentId) {
      const msg = (runRes.error ?? "").toLowerCase();
      if (msg.includes("not found") || msg.includes("archived") || msg.includes("closed")) {
        session.paseoAgentId = null;
        session.paseoProviderKey = null;
        return this.runPaseoAgentTurn(session, promptText, settings, paseo);
      }
    }

    if (runRes.status === "error") {
      throw new Error(runRes.error || "Background agent turn failed");
    }
    if (runRes.status === "timeout") {
      throw new Error("Wiki assistant timed out waiting for model response");
    }

    let reply = (runRes.lastMessage ?? "").trim();
    if (!reply) {
      try {
        const page = await agentHandle.timeline.refetch({
          direction: "tail",
          limit: 20,
          wholeTurns: true,
        });
        const chunks: string[] = [];
        for (const entry of page.entries ?? []) {
          const item = (entry as { item?: { type?: string; text?: string } }).item;
          if (item?.type === "assistant_message" && typeof item.text === "string") {
            chunks.push(item.text);
          }
        }
        reply = chunks.join("\n\n").trim();
      } catch {
        // ignore fallback timeline errors
      }
    }

    if (!reply && session.turnProposalIds.length > 0) {
      reply = "已生成修改建议卡片，请在下方查看 Diff 并决定是否应用。";
    }

    return {
      reply: reply || "已完成处理。",
      engine: `paseo:${providerCfg.providerId}`,
      model: providerCfg.model || providerCfg.providerId,
    };
  }

  private getOpenAIToolSpecs() {
    return [
      {
        type: "function",
        function: {
          name: "repowiki_list_entries",
          description: "List all Wiki entries in the knowledge base.",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_read_entry",
          description: "Read the full markdown of a Wiki entry by entryId.",
          parameters: {
            type: "object",
            properties: { entryId: { type: "string" } },
            required: ["entryId"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_search",
          description: "Search Wiki entries by query.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_propose_edit",
          description:
            "Propose an edit to an existing Wiki entry using targeted `edits` patches or full `content`.",
          parameters: {
            type: "object",
            properties: {
              entryId: { type: "string" },
              summary: { type: "string" },
              edits: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    oldText: { type: "string" },
                    newText: { type: "string" },
                  },
                  required: ["oldText", "newText"],
                },
              },
              content: { type: "string" },
            },
            required: ["entryId", "summary"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_propose_create",
          description: "Propose creating a new Wiki entry.",
          parameters: {
            type: "object",
            properties: {
              entryId: { type: "string" },
              title: { type: "string" },
              kind: { type: "string" },
              summary: { type: "string" },
              scope: { type: "array", items: { type: "string" } },
              content: { type: "string" },
            },
            required: ["entryId", "title", "summary", "content"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_refresh_entry",
          description: "Propose regenerating an entry via `rwiki generate --only`.",
          parameters: {
            type: "object",
            properties: {
              entryId: { type: "string" },
              summary: { type: "string" },
            },
            required: ["entryId", "summary"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "repowiki_verify",
          description: "Run `rwiki verify` on the knowledge base.",
          parameters: { type: "object", properties: {} },
        },
      },
    ];
  }

  private async runDirectApiTurn(
    session: WikiChatSession,
    promptText: string,
    settings: RepoWikiSettingsValues,
  ): Promise<{ reply: string; engine: string; model: string }> {
    const baseUrl = (settings.baseUrl || "").trim().replace(/\/+$/, "");
    const model = (settings.model || "").trim();
    const envVarName = (settings.apiKeyEnv || "").trim();
    const apiKey =
      (settings.apiKey || "").trim() ||
      (envVarName && isValidEnvName(envVarName)
        ? (process.env[envVarName] ?? "").trim()
        : "");

    if (!baseUrl || !model) {
      throw new Error(
        "Direct API 未配置 Base URL 或 Model，请在「Provider 设置」中配置 Paseo Provider 或 Direct API。",
      );
    }

    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl);
    } catch {
      throw new Error("Direct API Base URL 格式无效。");
    }
    if (parsedBaseUrl.protocol !== "https:" && parsedBaseUrl.protocol !== "http:") {
      throw new Error("Direct API Base URL 必须使用 http:// 或 https:// 协议。");
    }

    if (session.apiMessages.length === 0) {
      session.apiMessages.push({
        role: "system",
        content: WIKI_CHAT_SYSTEM_PROMPT,
      });
    }
    session.apiMessages.push({ role: "user", content: promptText });
    // Trim very old turns while keeping system message
    if (session.apiMessages.length > 26) {
      session.apiMessages = [
        session.apiMessages[0],
        ...session.apiMessages.slice(-20),
      ];
    }

    const endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
    const tools = this.getOpenAIToolSpecs();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    let finalReply = "";
    for (let round = 0; round < MAX_API_TOOL_ROUNDS; round++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120_000);
      let resp: Response;
      try {
        resp = await fetch(endpoint, {
          method: "POST",
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            model,
            messages: session.apiMessages,
            tools,
            tool_choice: "auto",
            temperature: 0.2,
          }),
        });
      } finally {
        clearTimeout(timer);
      }
      if (!resp.ok) {
        const rawErr = await resp.text().catch(() => resp.statusText);
        const safeErr = redactSecrets(rawErr, apiKey ? [apiKey] : []);
        throw new Error(`API error (${resp.status}): ${safeErr.slice(0, 300)}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id: string;
              type: "function";
              function: { name: string; arguments: string };
            }>;
          };
        }>;
      };
      const msg = data.choices?.[0]?.message;
      if (!msg) {
        throw new Error("Empty response from chat completions endpoint");
      }

      session.apiMessages.push({
        role: "assistant",
        content: msg.content ?? null,
        ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
      });

      if (!msg.tool_calls || msg.tool_calls.length === 0) {
        finalReply = (msg.content ?? "").trim();
        break;
      }

      for (const tc of msg.tool_calls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<
            string,
            unknown
          >;
        } catch {
          parsedArgs = {};
        }
        const toolRes = await this.executeWikiTool(
          session,
          tc.function.name,
          parsedArgs,
        );
        session.apiMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: toolRes.text,
        });
      }
    }

    return {
      reply:
        finalReply ||
        (session.turnProposalIds.length > 0
          ? "已生成修改建议卡片，请在下方查看 Diff 并决定是否应用。"
          : "已完成处理。"),
      engine: "direct-api",
      model,
    };
  }

  async sendMessage(
    input: WikiChatSendInput,
    paseo?: PaseoApi,
  ): Promise<WikiChatSendOutput> {
    const settings = await this.readSettings();
    const target = await resolveWikiTarget(input.rootPath, input.language);
    const effectiveRoot = target.effectiveRoot;

    const session = this.getOrCreateSession(
      input.sessionId,
      input.rootPath,
      effectiveRoot,
      target.effectiveLanguage,
    );
    session.autoApply = input.autoApply;
    session.activeEntryId = input.activeEntryId ?? null;
    session.turnTraces = [];
    session.turnProposalIds = [];

    const contextHeader = [
      `[Wiki Context] root=${session.effectiveRoot}`,
      `language=${session.language}`,
      session.activeEntryId
        ? `activeEntryId=${session.activeEntryId}`
        : "activeEntryId=(overview)",
      `autoApply=${session.autoApply ? "on" : "off"}`,
    ].join(" | ");
    const promptText = `${contextHeader}\n\n${input.message.trim()}`;

    try {
      let result: { reply: string; engine: string; model: string };
      if (settings.executorMode === "api") {
        result = await this.runDirectApiTurn(session, promptText, settings);
      } else if (paseo) {
        try {
          result = await this.runPaseoAgentTurn(
            session,
            promptText,
            settings,
            paseo,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg === "NO_PASEO_PROVIDER" && settings.baseUrl && settings.model) {
            result = await this.runDirectApiTurn(session, promptText, settings);
          } else if (msg === "NO_PASEO_PROVIDER") {
            throw new Error(
              "未检测到可用的 Paseo Provider，请在「Provider 设置」中选择一个已就绪的 Provider 或配置 Direct API。",
            );
          } else {
            throw err;
          }
        }
      } else {
        result = await this.runDirectApiTurn(session, promptText, settings);
      }

      const proposals = session.turnProposalIds
        .map((id) => session.proposals.get(id)?.public)
        .filter((p): p is WikiChatProposal => Boolean(p));

      return {
        ok: true,
        sessionId: session.sessionId,
        reply: result.reply,
        engine: result.engine,
        model: result.model,
        toolTraces: [...session.turnTraces],
        proposals,
        error: null,
      };
    } catch (err) {
      const secrets = settings.apiKey ? [settings.apiKey] : [];
      const errMsg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        secrets,
      );
      const proposals = session.turnProposalIds
        .map((id) => session.proposals.get(id)?.public)
        .filter((p): p is WikiChatProposal => Boolean(p));
      return {
        ok: false,
        sessionId: session.sessionId,
        reply: "",
        engine: settings.executorMode,
        model: settings.paseoModel || settings.model || "",
        toolTraces: [...session.turnTraces],
        proposals,
        error: errMsg,
      };
    }
  }

  private async applyProposalInternal(
    internal: InternalProposal,
    settings: RepoWikiSettingsValues,
  ): Promise<{ ok: boolean; message: string; refreshTriggered?: boolean }> {
    const p = internal.public;
    if (p.kind === "refresh_entry") {
      const snap = await this.jobManager.startAction(settings, {
        rootPath: internal.rootPath,
        effectiveRoot: internal.effectiveRoot,
        jobKey: makeJobKey(internal.rootPath, internal.language),
        action: "generate",
        language: internal.language,
        only: p.entryId,
      });
      p.status = "applied";
      p.appliedAt = new Date().toISOString();
      p.canRevert = false;
      p.verifyOk = true;
      p.verifyMessage = snap.summary || `Started regeneration for ${p.entryId}`;
      return {
        ok: true,
        message: `已触发条目 ${p.entryId} 重新生成`,
        refreshTriggered: true,
      };
    }

    if (internal.afterContent === null) {
      return { ok: false, message: "Proposal content is empty" };
    }

    await writeKnowledgeEntryAtomic(
      internal.effectiveRoot,
      p.entryId,
      internal.afterContent,
    );
    const verify = await this.runRwikiVerify(internal.effectiveRoot, settings);
    p.status = "applied";
    p.appliedAt = new Date().toISOString();
    p.canRevert = true;
    p.verifyOk = verify.ok;
    p.verifyMessage = verify.message;
    return {
      ok: true,
      message: `已应用到 ${p.entryId}（${verify.message}）`,
    };
  }

  async handleProposalAction(
    sessionId: string,
    proposalId: string,
    action: "apply" | "discard" | "revert",
  ): Promise<{
    ok: boolean;
    proposal: WikiChatProposal | null;
    message: string;
    refreshTriggered?: boolean;
  }> {
    const session = this.sessions.get(sessionId);
    const internal = session?.proposals.get(proposalId);
    if (!session || !internal) {
      return {
        ok: false,
        proposal: null,
        message: "该修改建议已过期或不存在，请重新让助手生成。",
      };
    }

    const p = internal.public;
    const settings = await this.readSettings();

    try {
      if (action === "discard") {
        if (p.status !== "pending") {
          return {
            ok: false,
            proposal: { ...p },
            message: `当前状态为 ${p.status}，无法放弃`,
          };
        }
        p.status = "discarded";
        return {
          ok: true,
          proposal: { ...p },
          message: `已放弃对 ${p.entryId} 的修改建议`,
        };
      }

      if (action === "apply") {
        if (p.status !== "pending" && p.status !== "reverted") {
          return {
            ok: false,
            proposal: { ...p },
            message: `当前状态为 ${p.status}，无需重复应用`,
          };
        }
        const res = await this.applyProposalInternal(internal, settings);
        return {
          ok: res.ok,
          proposal: { ...p },
          message: res.message,
          refreshTriggered: res.refreshTriggered,
        };
      }

      // revert
      if (p.status !== "applied" || !p.canRevert) {
        return {
          ok: false,
          proposal: { ...p },
          message: "该修改不支持撤销或尚未应用",
        };
      }
      if (internal.beforeContent !== null) {
        await writeKnowledgeEntryAtomic(
          internal.effectiveRoot,
          p.entryId,
          internal.beforeContent,
        );
      } else {
        await deleteKnowledgeEntrySafe(internal.effectiveRoot, p.entryId);
      }
      p.status = "reverted";
      p.canRevert = false;
      p.verifyOk = null;
      p.verifyMessage = "Reverted";
      return {
        ok: true,
        proposal: { ...p },
        message: `已撤销对 ${p.entryId} 的修改`,
      };
    } catch (err) {
      return {
        ok: false,
        proposal: { ...p },
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async resetSession(sessionId: string, paseo?: PaseoApi): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (!existing) return;
    if (existing.paseoAgentId && paseo) {
      await paseo.agents.ref(existing.paseoAgentId).archive().catch(() => {});
    }
    this.sessions.delete(sessionId);
  }

  async shutdownAll(): Promise<void> {
    this.sessions.clear();
  }
}
