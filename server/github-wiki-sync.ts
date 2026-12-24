import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { WikiPushTrigger } from "../shared/rpc";
import {
  assertConfinedNoSymlinkPath,
  getGithubWikiSyncRecord,
  isExistingDirectory,
  recordGithubWikiPushResult,
  recordPushHistory,
} from "./workspace-registry";

const execFileAsync = promisify(execFile);

export const GITHUB_WIKI_WORKFLOW_REL_PATH = ".github/workflows/sync-wiki.yml";

export interface GithubWikiSyncStatus {
  isGitRepo: boolean;
  remoteUrl: string;
  isGithubRemote: boolean;
  ownerRepo: string;
  wikiUrl: string;
  defaultBranch: string;
  workflowRelPath: string;
  workflowExists: boolean;
  workflowTracked: boolean;
  workflowDirty: boolean;
  uncommittedKnowledgeCount: number;
  wikiRepoInitialized: boolean | null;
  hasKnowledge: boolean;
  autoPushEnabled: boolean;
  lastPushAt: string | null;
  lastPushOk: boolean | null;
  lastPushMessage: string | null;
  lastPushPages: number | null;
}

export interface GithubWikiSyncInstallResult {
  ok: boolean;
  workflowPath: string;
  workflowRelPath: string;
  branches: string[];
  wikiUrl: string;
  message: string;
}

export interface GithubWikiPushResult {
  ok: boolean;
  changed: boolean;
  pages: number;
  wikiUrl: string;
  wikiNotInitialized: boolean;
  message: string;
}

async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 5_000,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

async function runGitDetailed(
  cwd: string,
  args: string[],
  timeoutMs = 20_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? "").toString().trim(),
      stderr: (e.stderr ?? e.message ?? "").toString().trim(),
    };
  }
}

export function deriveGithubWikiGitUrl(remoteUrl: string): string | null {
  const raw = remoteUrl.trim();
  if (!raw) return null;
  const parsed = parseGithubRemoteUrl(raw);
  if (!parsed) return null;
  // Preserve SSH vs HTTPS protocol so the user's existing git credentials work.
  if (/^git@/i.test(raw) || /^ssh:\/\//i.test(raw)) {
    return raw.replace(/\.git\/?$/i, "").replace(/\/+$/, "") + ".wiki.git";
  }
  return `https://${parsed.host}/${parsed.ownerRepo}.wiki.git`;
}

const wikiInitProbeCache = new Map<
  string,
  { initialized: boolean; checkedAt: number }
>();
const WIKI_PROBE_TTL_MS = 60_000;

async function probeGithubWikiRepoInitialized(
  cwd: string,
  wikiGitUrl: string,
  forceRefresh = false,
): Promise<boolean | null> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = wikiInitProbeCache.get(wikiGitUrl);
    if (cached && now - cached.checkedAt < WIKI_PROBE_TTL_MS) {
      return cached.initialized;
    }
  }
  const res = await runGitDetailed(cwd, ["ls-remote", "--", wikiGitUrl], 8_000);
  if (res.ok) {
    wikiInitProbeCache.set(wikiGitUrl, { initialized: true, checkedAt: now });
    return true;
  }
  const combined = `${res.stderr}\n${res.stdout}`.toLowerCase();
  if (
    combined.includes("repository not found") ||
    combined.includes("not found") ||
    combined.includes("does not appear to be a git repository")
  ) {
    wikiInitProbeCache.set(wikiGitUrl, { initialized: false, checkedAt: now });
    return false;
  }
  return null;
}

export function parseGithubRemoteUrl(remoteUrl: string): {
  host: string;
  ownerRepo: string;
  wikiUrl: string;
} | null {
  const raw = remoteUrl.trim();
  if (!raw || raw.startsWith("-")) return null;

  const isSafeOwnerRepo = (ownerRepo: string): boolean => {
    const parts = ownerRepo.split("/");
    if (parts.length !== 2) return false;
    const [owner, repo] = parts;
    if (!owner || !repo) return false;
    if (
      owner === "." ||
      owner === ".." ||
      repo === "." ||
      repo === ".." ||
      owner.startsWith("-") ||
      repo.startsWith("-")
    ) {
      return false;
    }
    return true;
  };

  // HTTPS / HTTP: https://github.com/owner/repo(.git)
  const httpsMatch = raw.match(
    /^https?:\/\/(?:[A-Za-z0-9._:@%-]+@)?([^/]+)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
  );
  if (httpsMatch) {
    const host = httpsMatch[1].toLowerCase();
    const ownerRepo = httpsMatch[2];
    if (
      (host === "github.com" || host.endsWith(".github.com")) &&
      isSafeOwnerRepo(ownerRepo)
    ) {
      return {
        host,
        ownerRepo,
        wikiUrl: `https://${host}/${ownerRepo}/wiki`,
      };
    }
    return null;
  }

  // SCP-style SSH: git@github.com:owner/repo(.git)
  const scpMatch = raw.match(
    /^(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?([A-Za-z0-9.-]+):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
  );
  if (scpMatch) {
    const host = scpMatch[1].toLowerCase();
    const ownerRepo = scpMatch[2];
    if (
      (host === "github.com" || host.endsWith(".github.com")) &&
      isSafeOwnerRepo(ownerRepo)
    ) {
      return {
        host,
        ownerRepo,
        wikiUrl: `https://${host}/${ownerRepo}/wiki`,
      };
    }
    return null;
  }

  // ssh://git@github.com/owner/repo(.git)
  const sshUrlMatch = raw.match(
    /^ssh:\/\/(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?([^/:]+)(?::\d+)?\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
  );
  if (sshUrlMatch) {
    const host = sshUrlMatch[1].toLowerCase();
    const ownerRepo = sshUrlMatch[2];
    if (
      (host === "github.com" || host.endsWith(".github.com")) &&
      isSafeOwnerRepo(ownerRepo)
    ) {
      return {
        host,
        ownerRepo,
        wikiUrl: `https://${host}/${ownerRepo}/wiki`,
      };
    }
  }
  return null;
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

export function buildGithubWikiSyncWorkflowYaml(branches: string[]): string {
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

  return `name: Sync RepoWiki to GitHub Wiki

"on":
  push:
    branches:
${branchLines}
    paths:
      - ".rwiki/knowledge/**"
      - ".rwiki/config.yaml"
      - ".github/workflows/sync-wiki.yml"
  workflow_dispatch:

permissions:
  contents: write

concurrency:
  group: sync-github-wiki
  cancel-in-progress: false

jobs:
  sync-wiki:
    name: Sync .rwiki/knowledge to GitHub Wiki
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Check knowledge directory
        id: check
        run: |
          if [ ! -d ".rwiki/knowledge" ] || [ -z "$(find .rwiki/knowledge -type f -name '*.md' -print -quit)" ]; then
            echo "No Markdown entries found in .rwiki/knowledge; skipping wiki sync."
            echo "has_entries=false" >> "$GITHUB_OUTPUT"
          else
            echo "has_entries=true" >> "$GITHUB_OUTPUT"
          fi

      - name: Clone GitHub Wiki repository
        if: steps.check.outputs.has_entries == 'true'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          set -eu
          WIKI_URL="https://x-access-token:\${GH_TOKEN}@\${GITHUB_SERVER_URL#https://}/\${GITHUB_REPOSITORY}.wiki.git"
          if ! git clone --depth 1 "$WIKI_URL" _wiki_repo 2>clone_err.log; then
            echo "::error::Failed to clone GitHub Wiki repository (\${GITHUB_REPOSITORY}.wiki.git)."
            echo "Please ensure GitHub Wiki is enabled in Settings -> Features -> Wikis and at least one initial page has been created in the GitHub web UI."
            sed 's/x-access-token:[^@]*@/x-access-token:***@/g' clone_err.log >&2
            exit 1
          fi
          rm -f clone_err.log

      - name: Render RepoWiki entries for GitHub Wiki
        if: steps.check.outputs.has_entries == 'true'
        env:
          REPO_SLUG: \${{ github.repository }}
          SERVER_URL: \${{ github.server_url }}
          REF_NAME: \${{ github.ref_name }}
          COMMIT_SHA: \${{ github.sha }}
        run: |
          python3 - <<'PY'
          import datetime
          import json
          import os
          import pathlib
          import re
          import urllib.parse

          REPO_ROOT = pathlib.Path(".").resolve()
          KNOWLEDGE_DIR = REPO_ROOT / ".rwiki" / "knowledge"
          WIKI_DIR = REPO_ROOT / "_wiki_repo"
          MANIFEST_NAME = ".rwiki-wiki-manifest.json"

          REPO_SLUG = os.environ.get("REPO_SLUG", "").strip()
          SERVER_URL = os.environ.get("SERVER_URL", "https://github.com").rstrip("/")
          REF_NAME = os.environ.get("REF_NAME", "main").strip() or "main"
          COMMIT_SHA = os.environ.get("COMMIT_SHA", "").strip()
          SHORT_SHA = COMMIT_SHA[:7] if COMMIT_SHA else "local"

          KIND_ORDER = [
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
          ]

          def unquote_yaml(val: str) -> str:
              s = val.strip()
              if len(s) >= 2 and s[0] == "'" and s[-1] == "'":
                  return s[1:-1].replace("''", "'")
              if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
                  try:
                      return json.loads(s)
                  except Exception:
                      return s[1:-1]
              return s

          def parse_entry(md_path: pathlib.Path) -> dict:
              raw = md_path.read_text(encoding="utf-8")
              rel_id = md_path.relative_to(KNOWLEDGE_DIR).as_posix()
              if rel_id.endswith(".md"):
                  rel_id = rel_id[:-3]

              meta = {
                  "id": rel_id,
                  "kind": "",
                  "title": "",
                  "summary": "",
                  "related": [],
              }
              body = raw
              if raw.startswith("---\\n"):
                  end_idx = raw.find("\\n---\\n", 4)
                  if end_idx != -1:
                      header = raw[4:end_idx]
                      body = raw[end_idx + 5 :]
                      current_list = None
                      lines = header.splitlines()
                      i = 0
                      while i < len(lines):
                          line = lines[i]
                          if current_list and re.match(r"^\\s+-\\s+", line):
                              item = re.sub(r"^\\s+-\\s+", "", line).strip()
                              if item:
                                  meta[current_list].append(unquote_yaml(item))
                              i += 1
                              continue
                          m = re.match(r"^([A-Za-z0-9_-]+):\\s*(.*)$", line)
                          if m:
                              key, val = m.group(1), m.group(2).strip()
                              current_list = None
                              if key in ("id", "kind", "title", "summary"):
                                  if val in ("|", ">", "|-", ">-"):
                                      block = []
                                      i += 1
                                      while i < len(lines) and (lines[i].startswith("  ") or lines[i] == ""):
                                          block.append(lines[i][2:] if lines[i].startswith("  ") else "")
                                          i += 1
                                      meta[key] = " ".join(x.strip() for x in block if x.strip()) if val.startswith(">") else "\\n".join(block).strip()
                                      continue
                                  elif val:
                                      meta[key] = unquote_yaml(val)
                              elif key == "related":
                                  if val.startswith("[") and val.endswith("]"):
                                      inner = val[1:-1].strip()
                                      if inner:
                                          meta["related"] = [unquote_yaml(p) for p in inner.split(",") if p.strip()]
                                  elif not val:
                                      current_list = "related"
                          i += 1

              body = body.lstrip("\\n")
              if not meta["title"]:
                  h1 = re.search(r"^#\\s+(.+)$", body, re.MULTILINE)
                  meta["title"] = h1.group(1).strip() if h1 else rel_id
              if not meta["id"]:
                  meta["id"] = rel_id
              meta["body"] = body
              return meta

          def page_slug(entry_id: str) -> str:
              if entry_id == "overview":
                  return "Home"
              return entry_id.replace("/", "--")

          CITATION_RE = re.compile(r"\`([A-Za-z0-9_./-]+\\.[A-Za-z0-9_+-]+):(\\d+)(?:-(\\d+))?\`")

          def linkify_citations(body: str) -> str:
              if not REPO_SLUG:
                  return body
              out_lines = []
              in_fence = False
              for line in body.splitlines(keepends=True):
                  stripped = line.lstrip()
                  if stripped.startswith("\`\`\`") or stripped.startswith("~~~"):
                      in_fence = not in_fence
                      out_lines.append(line)
                      continue
                  if in_fence:
                      out_lines.append(line)
                      continue

                  def repl(match: re.Match) -> str:
                      rel_path, start, end = match.group(1), match.group(2), match.group(3)
                      candidate = (REPO_ROOT / rel_path).resolve()
                      try:
                          candidate.relative_to(REPO_ROOT)
                      except ValueError:
                          return match.group(0)
                      if not candidate.is_file():
                          return match.group(0)
                      encoded_path = "/".join(urllib.parse.quote(seg) for seg in rel_path.split("/"))
                      anchor = f"#L{start}-L{end}" if end else f"#L{start}"
                      url = f"{SERVER_URL}/{REPO_SLUG}/blob/{urllib.parse.quote(REF_NAME, safe='/')}/{encoded_path}{anchor}"
                      return f"[\`{rel_path}:{start}{('-' + end) if end else ''}\`]({url})"

                  out_lines.append(CITATION_RE.sub(repl, line))
              return "".join(out_lines)

          def sort_key(entry: dict):
              eid = entry["id"]
              if eid == "overview":
                  return (0, 0, eid)
              if eid == "architecture":
                  return (1, 0, eid)
              kind_rank = KIND_ORDER.index(entry["kind"]) if entry["kind"] in KIND_ORDER else len(KIND_ORDER)
              return (2, kind_rank, eid)

          entries = [parse_entry(p) for p in sorted(KNOWLEDGE_DIR.rglob("*.md"))]
          entries_by_id = {e["id"]: e for e in entries}

          top_level = []
          children_map: dict[str, list[dict]] = {}
          orphan_nested = []
          for e in sorted(entries, key=sort_key):
              eid = e["id"]
              if "/" in eid:
                  parent_id = eid.split("/", 1)[0]
                  if parent_id in entries_by_id:
                      children_map.setdefault(parent_id, []).append(e)
                  else:
                      orphan_nested.append(e)
              else:
                  top_level.append(e)

          for k in children_map:
              children_map[k].sort(key=lambda x: x["id"])

          def render_catalog_tree(include_home: bool = True) -> str:
              lines = []
              for e in top_level:
                  if not include_home and e["id"] == "overview":
                      continue
                  slug = page_slug(e["id"])
                  lines.append(f"- [{e['title']}]({slug})")
                  for child in children_map.get(e["id"], []):
                      cslug = page_slug(child["id"])
                      lines.append(f"  - [{child['title']}]({cslug})")
              if orphan_nested:
                  grouped: dict[str, list[dict]] = {}
                  for e in orphan_nested:
                      prefix = e["id"].split("/", 1)[0]
                      grouped.setdefault(prefix, []).append(e)
                  for prefix in sorted(grouped):
                      lines.append(f"- **{prefix}**")
                      for child in sorted(grouped[prefix], key=lambda x: x["id"]):
                          lines.append(f"  - [{child['title']}]({page_slug(child['id'])})")
              return "\\n".join(lines)

          def render_entry_page(e: dict) -> str:
              parts = []
              body = linkify_citations(e["body"]).strip()
              if not re.match(r"^#\\s+", body):
                  parts.append(f"# {e['title']}")
              if e["summary"]:
                  parts.append(f"> {e['summary']}")
              if body:
                  parts.append(body)

              rel_links = []
              for rid in e.get("related", []):
                  if rid in entries_by_id and rid != e["id"]:
                      target = entries_by_id[rid]
                      rel_links.append(f"- [{target['title']}]({page_slug(rid)})")
              if rel_links:
                  parts.append("## Related Pages\\n\\n" + "\\n".join(rel_links))
              return "\\n\\n".join(parts).rstrip() + "\\n"

          generated_files: set[str] = set()

          overview_entry = entries_by_id.get("overview")
          for e in entries:
              if e["id"] == "overview":
                  continue
              fname = f"{page_slug(e['id'])}.md"
              (WIKI_DIR / fname).write_text(render_entry_page(e), encoding="utf-8")
              generated_files.add(fname)

          home_parts = []
          if overview_entry:
              home_parts.append(render_entry_page(overview_entry).rstrip())
              home_parts.append("---\\n\\n## Wiki Catalog\\n\\n" + render_catalog_tree(include_home=False))
          else:
              repo_title = REPO_SLUG.split("/")[-1] if REPO_SLUG else REPO_ROOT.name
              home_parts.append(f"# {repo_title} Wiki\\n\\n## Wiki Catalog\\n\\n" + render_catalog_tree(include_home=True))
          (WIKI_DIR / "Home.md").write_text("\\n\\n".join(home_parts).rstrip() + "\\n", encoding="utf-8")
          generated_files.add("Home.md")

          sidebar_lines = ["### Navigation", "", render_catalog_tree(include_home=True)]
          (WIKI_DIR / "_Sidebar.md").write_text("\\n".join(sidebar_lines).rstrip() + "\\n", encoding="utf-8")
          generated_files.add("_Sidebar.md")

          now_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
          footer = f"_Auto-synced from \`.rwiki/knowledge/\` (\`{SHORT_SHA}\`) on {now_utc} by RepoWiki._\\n"
          (WIKI_DIR / "_Footer.md").write_text(footer, encoding="utf-8")
          generated_files.add("_Footer.md")

          manifest_path = WIKI_DIR / MANIFEST_NAME
          previous_files: list[str] = []
          if manifest_path.is_file():
              try:
                  previous_files = json.loads(manifest_path.read_text(encoding="utf-8")).get("files", [])
              except Exception:
                  previous_files = []

          for old_name in previous_files:
              if old_name not in generated_files and "/" not in old_name and ".." not in old_name:
                  old_path = WIKI_DIR / old_name
                  if old_path.is_file():
                      old_path.unlink()

          manifest_path.write_text(
              json.dumps({"managedBy": "RepoWiki", "files": sorted(generated_files)}, indent=2) + "\\n",
              encoding="utf-8",
          )
          print(f"Rendered {len(generated_files)} GitHub Wiki files from {len(entries)} knowledge entries.")
          PY

      - name: Commit and push to GitHub Wiki
        if: steps.check.outputs.has_entries == 'true'
        working-directory: _wiki_repo
        run: |
          set -eu
          if [ -z "$(git status --porcelain)" ]; then
            echo "GitHub Wiki is already up to date."
            exit 0
          fi
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add -A
          git commit -m "docs(wiki): sync RepoWiki (\${GITHUB_SHA::7})"
          git push
`;
}

export async function inspectGithubWikiSync(
  rootPath: string,
  options?: { probeRemote?: boolean },
): Promise<GithubWikiSyncStatus> {
  const emptyRecord = await getGithubWikiSyncRecord(rootPath);
  if (!rootPath.trim() || !(await isExistingDirectory(rootPath))) {
    return {
      isGitRepo: false,
      remoteUrl: "",
      isGithubRemote: false,
      ownerRepo: "",
      wikiUrl: "",
      defaultBranch: "main",
      workflowRelPath: GITHUB_WIKI_WORKFLOW_REL_PATH,
      workflowExists: false,
      workflowTracked: false,
      workflowDirty: false,
      uncommittedKnowledgeCount: 0,
      wikiRepoInitialized: null,
      hasKnowledge: false,
      autoPushEnabled: emptyRecord.autoPush,
      lastPushAt: emptyRecord.lastPushAt,
      lastPushOk: emptyRecord.lastPushOk,
      lastPushMessage: emptyRecord.lastPushMessage,
      lastPushPages: emptyRecord.lastPushPages,
    };
  }

  const [
    insideTree,
    remoteUrl,
    originHead,
    curBranch,
    workflowLs,
    workflowPorcelain,
    knowledgePorcelain,
  ] = await Promise.all([
    runGit(rootPath, ["rev-parse", "--is-inside-work-tree"]),
    runGit(rootPath, ["remote", "get-url", "origin"]),
    runGit(rootPath, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
    runGit(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(rootPath, ["ls-files", "--", GITHUB_WIKI_WORKFLOW_REL_PATH]),
    runGit(rootPath, [
      "status",
      "--porcelain",
      "--",
      GITHUB_WIKI_WORKFLOW_REL_PATH,
    ]),
    runGit(rootPath, [
      "status",
      "--porcelain",
      "-uall",
      "--",
      ".rwiki/knowledge",
    ]),
  ]);

  const isGitRepo = insideTree === "true";
  const parsed = parseGithubRemoteUrl(remoteUrl);
  const originBranch = originHead.replace(/^origin\//, "");
  const defaultBranch =
    sanitizeBranchName(originBranch) ||
    sanitizeBranchName(curBranch) ||
    "main";

  const workflowPath = path.join(rootPath, GITHUB_WIKI_WORKFLOW_REL_PATH);
  let workflowExists = false;
  try {
    const st = await fs.lstat(workflowPath);
    workflowExists = !st.isSymbolicLink() && st.isFile();
  } catch {
    workflowExists = false;
  }

  const workflowTracked = Boolean(workflowLs.trim());
  const workflowDirty = Boolean(workflowPorcelain.trim());
  const uncommittedKnowledgeCount = knowledgePorcelain
    ? knowledgePorcelain
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.endsWith(".gitkeep")).length
    : 0;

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

  let wikiRepoInitialized: boolean | null = null;
  const wikiGitUrl = deriveGithubWikiGitUrl(remoteUrl);
  if (isGitRepo && wikiGitUrl) {
    wikiRepoInitialized = await probeGithubWikiRepoInitialized(
      rootPath,
      wikiGitUrl,
      Boolean(options?.probeRemote),
    );
  }

  return {
    isGitRepo,
    remoteUrl,
    isGithubRemote: Boolean(parsed),
    ownerRepo: parsed?.ownerRepo ?? "",
    wikiUrl: parsed?.wikiUrl ?? "",
    defaultBranch,
    workflowRelPath: GITHUB_WIKI_WORKFLOW_REL_PATH,
    workflowExists,
    workflowTracked,
    workflowDirty,
    uncommittedKnowledgeCount,
    wikiRepoInitialized,
    hasKnowledge,
    autoPushEnabled: emptyRecord.autoPush,
    lastPushAt: emptyRecord.lastPushAt,
    lastPushOk: emptyRecord.lastPushOk,
    lastPushMessage: emptyRecord.lastPushMessage,
    lastPushPages: emptyRecord.lastPushPages,
  };
}

// ---------------------------------------------------------------------------
// Direct Local Renderer & Pusher to GitHub Wiki (<owner>/<repo>.wiki.git)
// ---------------------------------------------------------------------------

interface ParsedWikiEntry {
  id: string;
  pageName: string;
  title: string;
  summary: string;
  kind: string;
  body: string;
  relPath: string;
}

function parseEntryFrontmatter(raw: string, fallbackId: string): {
  title: string;
  summary: string;
  kind: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  let title = "";
  let summary = "";
  let kind = "";
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const fm = normalized.slice(4, endIdx);
      for (const line of fm.split("\n")) {
        const m = line.match(/^([A-Za-z_]+):\s*(.*)$/);
        if (!m) continue;
        const k = m[1].trim();
        const v = m[2].trim().replace(/^["']|["']$/g, "");
        if (k === "title") title = v;
        else if (k === "summary") summary = v;
        else if (k === "kind") kind = v;
      }
      body = normalized.slice(endIdx + 5).replace(/^\n+/, "");
    }
  }
  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) title = h1[1].trim();
  }
  if (!title) title = fallbackId;
  return { title, summary, kind, body };
}

function entryIdToWikiPageName(entryId: string): string {
  return entryId
    .replace(/^\/+|\/+$/g, "")
    .replace(/\//g, "--")
    .replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, "-");
}

function rewriteBodyForGithubWiki(
  body: string,
  ownerRepo: string,
  branch: string,
  knownFileSet: Set<string>,
): string {
  const lines = body.split("\n");
  const out: string[] = [];
  let inFence = false;
  const citeRe = /`([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?`/g;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    out.push(
      line.replace(citeRe, (match, filePath: string, start: string, end?: string) => {
        if (!knownFileSet.has(filePath)) return match;
        const anchor = end ? `#L${start}-L${end}` : `#L${start}`;
        const url = `https://github.com/${ownerRepo}/blob/${encodeURIComponent(branch)}/${filePath}${anchor}`;
        return `[\`${filePath}:${start}${end ? `-${end}` : ""}\`](${url})`;
      }),
    );
  }
  return out.join("\n");
}

async function renderKnowledgeToGithubWikiDir(
  rootPath: string,
  wikiDir: string,
  ownerRepo: string,
  branch: string,
  repoName: string,
  headSha: string,
): Promise<{ pages: number }> {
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
  const trackedOut = await runGit(rootPath, ["ls-files"]);
  const knownFiles = new Set(
    trackedOut
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
  );

  const entries: ParsedWikiEntry[] = [];
  const walk = async (dir: string, prefix: string, depth: number) => {
    if (depth > 5) return;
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
        const id = rel.replace(/\.md$/i, "");
        const raw = await fs.readFile(full, "utf8");
        const parsed = parseEntryFrontmatter(raw, id);
        entries.push({
          id,
          pageName: entryIdToWikiPageName(id),
          title: parsed.title,
          summary: parsed.summary,
          kind: parsed.kind,
          body: rewriteBodyForGithubWiki(parsed.body, ownerRepo, branch, knownFiles),
          relPath: rel,
        });
      }
    }
  };
  await walk(knowledgeDir, "", 0);
  entries.sort((a, b) => a.id.localeCompare(b.id));

  const manifestPath = path.join(wikiDir, ".repowiki-managed.json");
  let prevManaged: string[] = [];
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      prevManaged = parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    prevManaged = [];
  }

  const nextFiles = new Map<string, string>();
  const overview =
    entries.find((e) => e.id === "overview") ??
    entries.find((e) => e.id === "architecture") ??
    entries[0];

  // Build Home.md
  const topEntries = entries.filter((e) => !e.id.includes("/"));
  const grouped = new Map<string, ParsedWikiEntry[]>();
  for (const e of entries) {
    if (e.id.includes("/")) {
      const grp = e.id.split("/")[0];
      const list = grouped.get(grp) ?? [];
      list.push(e);
      grouped.set(grp, list);
    }
  }

  const homeLines: string[] = [];
  if (overview) {
    if (!overview.body.trimStart().startsWith("# ")) {
      homeLines.push(`# ${overview.title}`, "");
    }
    homeLines.push(overview.body.trim(), "", "---", "");
  } else {
    homeLines.push(`# ${repoName} Wiki`, "");
  }
  homeLines.push("## 目录导航", "");
  for (const e of topEntries) {
    const children = grouped.get(e.id) ?? [];
    homeLines.push(
      `- **[[${e.title}|${e.pageName}]]**${e.summary ? ` — ${e.summary}` : ""}`,
    );
    for (const child of children) {
      homeLines.push(
        `  - [[${child.title}|${child.pageName}]]${child.summary ? ` — ${child.summary}` : ""}`,
      );
    }
  }
  for (const [grp, children] of grouped.entries()) {
    if (topEntries.some((t) => t.id === grp)) continue;
    homeLines.push(`- **${grp}**`);
    for (const child of children) {
      homeLines.push(
        `  - [[${child.title}|${child.pageName}]]${child.summary ? ` — ${child.summary}` : ""}`,
      );
    }
  }
  homeLines.push("");
  nextFiles.set("Home.md", homeLines.join("\n"));

  // Build _Sidebar.md
  const sideLines: string[] = [`### ${repoName}`, "", `- [[首页|Home]]`];
  for (const e of topEntries) {
    sideLines.push(`- [[${e.title}|${e.pageName}]]`);
    const children = grouped.get(e.id) ?? [];
    for (const child of children) {
      sideLines.push(`  - [[${child.title}|${child.pageName}]]`);
    }
  }
  for (const [grp, children] of grouped.entries()) {
    if (topEntries.some((t) => t.id === grp)) continue;
    sideLines.push(`- **${grp}**`);
    for (const child of children) {
      sideLines.push(`  - [[${child.title}|${child.pageName}]]`);
    }
  }
  sideLines.push("");
  nextFiles.set("_Sidebar.md", sideLines.join("\n"));

  // Build _Footer.md
  const shaShort = headSha ? headSha.slice(0, 7) : "local";
  nextFiles.set(
    "_Footer.md",
    `Synced from [\`${ownerRepo}\`](https://github.com/${ownerRepo}) (\`${branch}\` @ \`${shaShort}\`) by RepoWiki · ${entries.length} pages.\n`,
  );

  // Individual pages
  for (const e of entries) {
    const pageFile = `${e.pageName}.md`;
    const parts: string[] = [];
    if (!e.body.trimStart().startsWith("# ")) {
      parts.push(`# ${e.title}`, "");
    }
    if (e.summary && !e.body.includes(e.summary)) {
      parts.push(`> ${e.summary}`, "");
    }
    parts.push(e.body.trim(), "");
    nextFiles.set(pageFile, parts.join("\n"));
  }

  // Remove previously managed files no longer present (never touches user-created Wiki pages)
  for (const oldFile of prevManaged) {
    if (
      !nextFiles.has(oldFile) &&
      !oldFile.includes("/") &&
      !oldFile.includes("\\") &&
      oldFile.endsWith(".md")
    ) {
      await fs.rm(path.join(wikiDir, oldFile), { force: true }).catch(() => {});
    }
  }

  for (const [fileName, content] of nextFiles.entries()) {
    await fs.writeFile(path.join(wikiDir, fileName), content, "utf8");
  }
  await fs.writeFile(
    manifestPath,
    JSON.stringify(Array.from(nextFiles.keys()).sort(), null, 2) + "\n",
    "utf8",
  );

  return { pages: entries.length };
}

const pushLocks = new Map<string, Promise<unknown>>();

export function pushGithubWikiNow(
  rootPath: string,
  options?: { trigger?: WikiPushTrigger; runId?: string | null },
): Promise<GithubWikiPushResult> {
  const key = path.resolve(rootPath);
  const prev = pushLocks.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => pushGithubWikiNowInternal(rootPath, options));
  pushLocks.set(key, next);
  return next;
}

async function pushGithubWikiNowInternal(
  rootPath: string,
  options?: { trigger?: WikiPushTrigger; runId?: string | null },
): Promise<GithubWikiPushResult> {
  const startedAt = Date.now();
  const trigger: WikiPushTrigger = options?.trigger ?? "manual";
  const runId = options?.runId ?? null;
  const status = await inspectGithubWikiSync(rootPath, { probeRemote: true });
  if (!status.isGitRepo || !status.isGithubRemote) {
    const msg = "当前目录不是 GitHub 仓库，无法推送到 GitHub Wiki。";
    await recordPushHistory(rootPath, {
      target: "github-wiki",
      trigger,
      ok: false,
      changed: false,
      pages: 0,
      url: status.wikiUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
      message: msg,
    }).catch(() => {});
    return {
      ok: false,
      changed: false,
      pages: 0,
      wikiUrl: status.wikiUrl,
      wikiNotInitialized: false,
      message: msg,
    };
  }
  if (!status.hasKnowledge) {
    const msg = "当前仓库尚无 .rwiki/knowledge 知识条目，请先生成 Wiki。";
    await recordPushHistory(rootPath, {
      target: "github-wiki",
      trigger,
      ok: false,
      changed: false,
      pages: 0,
      url: status.wikiUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
      message: msg,
    }).catch(() => {});
    return {
      ok: false,
      changed: false,
      pages: 0,
      wikiUrl: status.wikiUrl,
      wikiNotInitialized: false,
      message: msg,
    };
  }
  const wikiGitUrl = deriveGithubWikiGitUrl(status.remoteUrl);
  if (!wikiGitUrl) {
    const msg = "无法解析 GitHub Wiki 远端地址。";
    await recordPushHistory(rootPath, {
      target: "github-wiki",
      trigger,
      ok: false,
      changed: false,
      pages: 0,
      url: status.wikiUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
      message: msg,
    }).catch(() => {});
    return {
      ok: false,
      changed: false,
      pages: 0,
      wikiUrl: status.wikiUrl,
      wikiNotInitialized: false,
      message: msg,
    };
  }

  if (status.wikiRepoInitialized === false) {
    const msg = `GitHub Wiki 仓库尚未初始化：请先在浏览器打开 ${status.wikiUrl} 点击一次「Create the first page」保存首页后，即可一键或自动推送。`;
    await recordGithubWikiPushResult(rootPath, {
      ok: false,
      message: msg,
      pages: 0,
      changed: false,
      trigger,
      url: status.wikiUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: false,
      changed: false,
      pages: 0,
      wikiUrl: status.wikiUrl,
      wikiNotInitialized: true,
      message: msg,
    };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rwiki-gh-wiki-"));
  try {
    const cloneRes = await runGitDetailed(
      tmpDir,
      ["clone", "--depth", "1", "--", wikiGitUrl, "."],
      30_000,
    );
    if (!cloneRes.ok) {
      const lower = `${cloneRes.stderr}\n${cloneRes.stdout}`.toLowerCase();
      const notInit =
        lower.includes("repository not found") || lower.includes("not found");
      if (notInit) {
        wikiInitProbeCache.set(wikiGitUrl, {
          initialized: false,
          checkedAt: Date.now(),
        });
      }
      const msg = notInit
        ? `GitHub Wiki 仓库尚未初始化：请先打开 ${status.wikiUrl} 点击一次「Create the first page」保存首页后再重试。`
        : `克隆 GitHub Wiki 失败：${cloneRes.stderr || cloneRes.stdout || "unknown error"}`;
      await recordGithubWikiPushResult(rootPath, {
        ok: false,
        message: msg,
        pages: 0,
        changed: false,
        trigger,
        url: status.wikiUrl || null,
        runId,
        durationMs: Date.now() - startedAt,
      });
      return {
        ok: false,
        changed: false,
        pages: 0,
        wikiUrl: status.wikiUrl,
        wikiNotInitialized: notInit,
        message: msg,
      };
    }

    wikiInitProbeCache.set(wikiGitUrl, {
      initialized: true,
      checkedAt: Date.now(),
    });

    const headSha = await runGit(rootPath, ["rev-parse", "HEAD"]);
    const repoName = status.ownerRepo.split("/")[1] || path.basename(rootPath);
    const { pages } = await renderKnowledgeToGithubWikiDir(
      rootPath,
      tmpDir,
      status.ownerRepo,
      status.defaultBranch,
      repoName,
      headSha,
    );

    const diffCheck = await runGitDetailed(tmpDir, ["status", "--porcelain"]);
    if (!diffCheck.stdout.trim()) {
      const msg = `GitHub Wiki 已是最新（共 ${pages} 篇，无内容变更）`;
      await recordGithubWikiPushResult(rootPath, {
        ok: true,
        message: msg,
        pages,
        changed: false,
        trigger,
        url: status.wikiUrl || null,
        runId,
        durationMs: Date.now() - startedAt,
      });
      return {
        ok: true,
        changed: false,
        pages,
        wikiUrl: status.wikiUrl,
        wikiNotInitialized: false,
        message: msg,
      };
    }

    const userName =
      (await runGit(rootPath, ["config", "user.name"])) || "RepoWiki Bot";
    const userEmail =
      (await runGit(rootPath, ["config", "user.email"])) ||
      "repowiki@users.noreply.github.com";

    await runGitDetailed(tmpDir, ["config", "--", "user.name", userName]);
    await runGitDetailed(tmpDir, ["config", "--", "user.email", userEmail]);
    await runGitDetailed(tmpDir, ["add", "-A"]);

    const commitMsg = `docs(wiki): sync ${pages} RepoWiki pages (${headSha ? headSha.slice(0, 7) : "local"})`;
    const commitRes = await runGitDetailed(tmpDir, ["commit", "-m", commitMsg]);
    if (!commitRes.ok) {
      const msg = `提交 Wiki 变更失败：${commitRes.stderr || commitRes.stdout}`;
      await recordGithubWikiPushResult(rootPath, {
        ok: false,
        message: msg,
        pages,
        changed: false,
        trigger,
        url: status.wikiUrl || null,
        runId,
        durationMs: Date.now() - startedAt,
      });
      return {
        ok: false,
        changed: false,
        pages,
        wikiUrl: status.wikiUrl,
        wikiNotInitialized: false,
        message: msg,
      };
    }

    const pushRes = await runGitDetailed(tmpDir, ["push", "origin", "HEAD"], 45_000);
    if (!pushRes.ok) {
      const msg = `推送到 GitHub Wiki 失败：${pushRes.stderr || pushRes.stdout}`;
      await recordGithubWikiPushResult(rootPath, {
        ok: false,
        message: msg,
        pages,
        changed: false,
        trigger,
        url: status.wikiUrl || null,
        runId,
        durationMs: Date.now() - startedAt,
      });
      return {
        ok: false,
        changed: false,
        pages,
        wikiUrl: status.wikiUrl,
        wikiNotInitialized: false,
        message: msg,
      };
    }

    const pushedCommit = (await runGit(tmpDir, ["rev-parse", "HEAD"])) || null;
    const msg = `已推送 ${pages} 篇 Wiki 到 GitHub Wiki（${status.ownerRepo}）`;
    await recordGithubWikiPushResult(rootPath, {
      ok: true,
      message: msg,
      pages,
      changed: true,
      trigger,
      commit: pushedCommit,
      url: status.wikiUrl || null,
      runId,
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: true,
      changed: true,
      pages,
      wikiUrl: status.wikiUrl,
      wikiNotInitialized: false,
      message: msg,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function installGithubWikiSyncWorkflow(
  rootPath: string,
  requestedBranches?: string[],
): Promise<GithubWikiSyncInstallResult> {
  const status = await inspectGithubWikiSync(rootPath);
  if (!(await isExistingDirectory(rootPath))) {
    return {
      ok: false,
      workflowPath: "",
      workflowRelPath: GITHUB_WIKI_WORKFLOW_REL_PATH,
      branches: [],
      wikiUrl: "",
      message: `目录不存在：${rootPath}`,
    };
  }

  const branches =
    requestedBranches && requestedBranches.length > 0
      ? requestedBranches
      : Array.from(new Set([status.defaultBranch, "main", "master"].filter(Boolean)));

  const workflowsDir = path.join(rootPath, ".github", "workflows");
  const workflowPath = path.join(workflowsDir, "sync-wiki.yml");

  // Enforce strict confinement & reject symlinks along .github/workflows/sync-wiki.yml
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
    "GitHub Actions workflow file",
  );

  await fs.mkdir(workflowsDir, { recursive: true });
  const content = buildGithubWikiSyncWorkflowYaml(branches);
  const tmpPath = `${workflowPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o644 });
  await fs.rename(tmpPath, workflowPath);

  return {
    ok: true,
    workflowPath,
    workflowRelPath: GITHUB_WIKI_WORKFLOW_REL_PATH,
    branches,
    wikiUrl: status.wikiUrl,
    message: `已生成 ${GITHUB_WIKI_WORKFLOW_REL_PATH}（监听分支：${branches.join(", ")}）`,
  };
}
