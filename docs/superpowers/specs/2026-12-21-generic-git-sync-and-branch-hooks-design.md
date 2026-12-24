# Generic Git Wiki Sync & Branch-Scoped Hooks Design

Date: 2026-12-21  
Repositories: `/data/projects/RepoWiki` (`rwiki` CLI) & `/data/projects/paseo-plugin-repowiki` (Paseo plugin)

## 1. Intent & Why

Teams hosting repositories on non-GitHub Git platforms (specifically **Alibaba Cloud Codeup**, plus GitLab, Gitee, Gitea, self-hosted Git) need reliable team-wide Wiki synchronization without relying on GitHub-only `.wiki.git` or GitHub Pages. At the same time, teams develop on multiple feature branches and merge locally (`git merge` -> `git push`, without Web MRs), where:

1. Running `rwiki` auto-update hooks on every feature branch causes noisy diffs, unnecessary LLM usage, and merge conflicts.
2. Merging two branches that both modified `.rwiki/knowledge/*.md` produces painful Git conflicts in YAML frontmatter (`sources`, `hash`, `updated_at`) and shared chapters (`overview.md`), while naive text merging can leave documentation out of sync with the actual merged source code.
3. Today, progressive catalog metadata (`catalog.json`) lives only in each machine's local state directory (`~/.rwiki/state/<project-hash>/catalog.json`), so teammates pulling `.rwiki/knowledge/` over Git lose the semantic catalog hierarchy.

The user wants a **pure-Git** solution that supports **both** in-repo branch tracking and isolated branch/repo sync as **per-project configurable modes**, with hooks scoped to `main` (configurable branches) so feature branches stay untouched.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Generic Git support**: Work with any standard Git remote (Codeup, GitLab, Gitee, Gitea, GitHub, self-hosted SSH/HTTPS) using the user's existing Git credentials.
- **Branch-scoped hooks**: Allow restricting `rwiki` auto-update hooks to specified branches (e.g. `main`, `main,master`, `release/*`) so feature branches do not trigger background updates or dirty working trees.
- **Two user-selectable sync modes per project**:
  - **Mode 1 (`in-repo`)**: Track `.rwiki/knowledge/` and portable `.rwiki/catalog.json` inside code branches, backed by a built-in Git merge driver (`merge=rwiki`) + post-merge incremental refresh so local merges never stall on AI-managed Wiki conflicts.
  - **Mode 2 (`git-branch`)**: Keep code branches 100% free of Wiki commits by excluding `.rwiki/knowledge/` locally and syncing bi-directionally (pull + push) to an isolated orphan branch in the same Git repo (e.g. `origin/rwiki-docs`) or an external Git repo URL + branch.
- **Portable progressive catalog**: Mirror `catalog.json` to `.rwiki/catalog.json` and auto-hydrate local `StateDir()` when teammates pull.
- **Preserve existing GitHub features**: Keep existing GitHub Wiki and GitHub Pages sync working unchanged for GitHub repositories.

### Non-Goals
- Git submodules (explicitly rejected due to gitlink conflicts across branches, detached HEAD friction, worktree issues, and mandatory second repo per project).
- Non-Git third-party knowledge platforms (Tencent Docs, Notion, Feishu, Confluence) in this phase.
- Server-side Codeup Web MR merge hooks (team merges locally without MRs; a CLI/UI fallback `rwiki merge-resolve` still covers occasional pre-existing conflicts).

### Anti-Goals (Must Never Happen)
- **Never force-push (`--force` / `--force-with-lease`)** any branch.
- **Never silently overwrite human-authored (`managed: false`) entries** during automatic merge resolution or sync pulls.
- **Never allow Mode 2 (`same-repo-branch`) to push to a code branch** (`main`, `master`, `dev`, `develop`, `HEAD`, or the currently checked-out branch).
- **Never touch or stage unrelated code files** when committing/syncing Wiki artifacts.

## 3. Constraints

- **Two repositories**: Core Git hook filtering, merge driver, and portable catalog sync live in Go (`/data/projects/RepoWiki`); per-project mode config, Mode 2 Git branch/external-repo transport, watcher integration, and UI live in TypeScript/React Native (`/data/projects/paseo-plugin-repowiki`).
- **Security / confinement**: All Git commands must set `GIT_TERMINAL_PROMPT=0`, validate branch names and URLs against option injection (`--`, reject leading `-`), avoid symlink escapes, and never log credentials.
- **Backward compatibility**:
  - Existing repos without `rwiki.hooks.branches` continue to trigger hooks on all branches (no surprise behavior change for existing users until configured).
  - Existing `workspaces-registry.json` files upgrade seamlessly without losing `githubWikiSync` records.
  - Existing `.rwiki/.gitignore` ignores only `.txn/` and `.tmp-*`, so `.rwiki/catalog.json` is automatically compatible.

## 4. Approaches Considered

1. **Git Submodule (`.rwiki` as separate repo)**: Rejected — parent repo still tracks gitlink SHAs on every branch (causing merge conflicts and dirty status), detached HEADs break casual pushes, and every Codeup project requires creating and permissioning a second repo.
2. **Mode 1 Only (In-Repo + Merge Driver)**: Great when teammates and AI agents want `.rwiki/knowledge/` directly on `git pull`, but leaves Wiki commits in `main`'s code history.
3. **Mode 2 Only (Dedicated Orphan Branch / External Repo)**: Keeps code history 100% clean, but requires running Paseo or `rwiki sync` after `git clone` to populate `.rwiki/knowledge/`.
4. **Selected — Configurable Dual-Mode Architecture (Mode 1 + Mode 2 sharing Branch-Scoped Hooks & Portable Catalog)**:
   - Both modes share the exact same branch-scoped hook engine and portable `.rwiki/catalog.json` layer.
   - Each project chooses `off`, `in-repo` (Mode 1), or `git-branch` (Mode 2) in Paseo settings, with sensible defaults and clear trade-off hints.

## 5. Detailed Design

### 5.1 Shared Layer A: Branch-Scoped Git Hooks (`RepoWiki`)

- **Local Git config key**: `rwiki.hooks.branches` (repository-local, never committed), storing a comma-separated list of branch names or simple glob patterns (e.g. `main`, `main,master`, `release/*`). Empty / unset means all branches.
- **CLI changes (`internal/cli/commands_hooks.go`, `internal/hooks/hooks.go`)**:
  - `rwiki hooks install --mode auto [--branches main,master]` saves `rwiki.hooks.branches` via `git config --local` (if `--branches ""` is passed explicitly, unsets it; if omitted on re-install, preserves existing setting).
  - `rwiki hooks status --json` includes `"branches": ["main"]` alongside `autoUpdateConfigured`.
  - **Runtime gating in `cmdHookEvent`**:
    - Read `rwiki.hooks.branches` from local git config.
    - Match `ev.Branch` against patterns (`path.Match` / exact match; detached `HEAD` matches only if explicitly listed or filter is empty).
    - When filter is non-empty and `ev.Branch` does NOT match:
      - Do NOT start detached background auto-update (`auto = false`).
      - Still skip noisy journal churn for non-matching branches (return early without recording pending auto-update events).
    - When `ev.Branch` DOES match (e.g. `post-merge` or `post-commit` on `main`):
      - Record event and start detached auto-update as today.
  - **Post-merge / allowed-branch catalog evolution (`runAutoAttempt` in `internal/cli/commands_hooks.go`)**:
    - *Builder call*: Keep `Actions[ActionRefresh]` and `Actions[ActionExtend]` for existing chapters, and add `CreateOnlyEvolved: true` alongside `EvolveCatalog: true` in `generate.Options` for `runAutoAttempt`. `DetectCatalogDrift` is local and deterministic (zero LLM cost when no new modules exist); when a merge or commit on an allowed branch introduces new uncovered modules, `EvolveCatalog` mounts them and creates **only** those newly mounted nodes — never unexpectedly backfilling unrelated chapters that a user previously paused or skipped.

### 5.2 Shared Layer B: Portable `catalog.json` (`RepoWiki`)

- **Problem**: `observe.Store.WriteCatalog` writes only to `StateDir()/catalog.json` (`~/.rwiki/state/<id>/catalog.json`), which is never synced by Git.
- **Design** (`internal/observe/progress.go`, `internal/engine/engine.go`, `internal/generate/run.go`, `internal/cli/commands_plan.go`, `internal/cli/commands_runs.go`):
  - Define portable path `<project-root>/.rwiki/catalog.json`.
  - **Write**: When `WriteCatalog` succeeds (or via a helper on `engine`/`project` called wherever `WriteCatalog` is invoked), also atomically write `.rwiki/catalog.json` using `atomicfs.WriteFile` (same `CatalogPlan` JSON, formatted cleanly with 2-space indent so diffs are readable).
  - **Read**: When reading the catalog for a worktree:
    - Read both `StateDir()/catalog.json` and `<project-root>/.rwiki/catalog.json`.
    - If only one exists, use it (and if only `.rwiki/catalog.json` exists, hydrate `StateDir()/catalog.json` best-effort).
    - If both exist, prefer whichever has the newer `Updated` timestamp (when timestamps tie, prefer `StateDir()`).
  - **Language-workspace note**: In Paseo's non-default language workspaces (`~/.paseo/.../lang-wikis/...`), the effective root is the language mirror directory, so `.rwiki/catalog.json` writes inside that effective root cleanly without colliding with the primary language.

### 5.3 Mode 1: In-Repo Tracking + Built-in Git Merge Driver (`RepoWiki` + Plugin)

#### 5.3.1 `rwiki merge-driver <base> <ours> <theirs> <path>`
- Registered in `.git/config` as:
  ```ini
  [merge "rwiki"]
      name = RepoWiki managed knowledge merge driver
      driver = <rwiki-bin> merge-driver %O %A %B %P
  ```
- Mapped in `.gitattributes` (inside `# >>> rwiki >>>` ... `# <<< rwiki <<<` markers):
  ```gitattributes
  # >>> rwiki >>>
  .rwiki/knowledge/**/*.md merge=rwiki
  .rwiki/catalog.json merge=rwiki
  # <<< rwiki <<<
  ```
- **Execution rules** (Git expects the merged result written in-place to `<ours>` (`%A`), returning exit `0` for resolved or non-zero for conflict):
  1. **`.rwiki/catalog.json`** (detected by normalized `<path>` ending in `.rwiki/catalog.json`):
     - Parse `ours` and `theirs` as `observe.CatalogPlan`.
     - If either fails to parse, fall back to `git merge-file`.
     - Union `Nodes` by `ID`: keep all nodes present in either side; if both sides have the same `ID`, take the node from whichever `CatalogPlan` has the newer `Updated` timestamp (tie -> `ours`).
     - Re-normalize `Order` monotonically, set `Updated = max(ours.Updated, theirs.Updated)`, write merged JSON to `<ours>`, exit `0`.
  2. **`.rwiki/knowledge/**/*.md`**:
     - Inspect YAML frontmatter of `ours` and `theirs` for `managed:` boolean (default `false` if frontmatter is missing/invalid, erring on the side of safety!).
     - If **both** `ours` and `theirs` have `managed: true`:
       - Keep `<ours>` intact (exit `0`, zero conflict markers). The post-merge `rwiki update` will detect stale source anchors/hashes against the merged code tree and regenerate cleanly.
     - If **either** `ours` or `theirs` has `managed: false` (or unparseable frontmatter):
       - Run `git merge-file <ours> <base> <theirs>` and propagate its exit code (`0` if clean 3-way merge, `>0` if conflict) so human-written knowledge is never silently discarded.

#### 5.3.2 `rwiki git setup-merge` & `rwiki merge-resolve`
- `rwiki git setup-merge [--uninstall] [--json]`:
  - Installs/updates `merge.rwiki.name` and `merge.rwiki.driver` in local git config, and inserts/removes the marked block in `.gitattributes`.
  - `rwiki git status --json` reports `mergeDriverInstalled`, `gitattributesConfigured`, `conflictedWikiFiles` (split into `managed` vs `unmanaged`), `dirtyWikiFiles`, and `currentBranch`.
- `rwiki merge-resolve [--json]`:
  - Fallback for when a conflict already occurred before `setup-merge` was installed (or from a rebase/cherry-pick/external merge).
  - Lists unmerged files under `.rwiki/` (`git diff --name-only --diff-filter=U -- .rwiki`).
  - For `.rwiki/catalog.json`: merges `:2:` (ours) and `:3:` (theirs) via the same union logic and runs `git add`.
  - For `.rwiki/knowledge/**/*.md`: inspects stage `:2:` and `:3:` blobs; if both have `managed: true`, checks out `--ours` and runs `git add`; if either is `managed: false`, leaves it conflicted and reports it in `manualRequired`.
  - Reports `{ resolved: string[], manualRequired: string[], needsUpdate: boolean }` so the user or Paseo UI/Agent can immediately run incremental `rwiki update --create --evolve-catalog` once code conflicts are done.

#### 5.3.3 Mode 1 Commit & Push Behavior (Plugin)
- **Builder call (default safe behavior)**: After `rwiki update` completes on an allowed branch, Mode 1 does **not** silently `git commit` or `git push` by default (`autoCommit: false`), because developers may be mid-work.
- Users can either:
  - Click **"提交并推送 Wiki"** in Paseo UI (stages ONLY `.rwiki/knowledge/`, `.rwiki/catalog.json`, `.rwiki/config.yaml`, `.gitattributes` if modified, commits with `docs(wiki): update RepoWiki knowledge`, and pushes to upstream), OR
  - Opt in to `autoCommit: true` (and optionally `autoPushInRepo: true`) per project in Mode 1 settings. When opted in, it triggers after both Git-hook background updates (`HookAutoSyncWatcher`) and manual Paseo UI `generate`/`update` completions (`jobManager.setOnJobSucceeded`) through a shared per-root lock — strictly guarded so it **only** runs when:
    1. Current branch matches `hookBranches` (if non-empty),
    2. No merge/rebase/cherry-pick is in progress, and
    3. No unrelated staged changes exist in the Git index.

### 5.4 Mode 2: Dedicated Git Branch / External Wiki Repo Sync (Plugin `server/git-wiki-sync.ts`)

- **Registry data model (`server/workspace-registry.ts`, `shared/rpc.ts`)**:
  ```ts
  export type GitSyncMode = "off" | "in-repo" | "git-branch";
  export type GitBranchTargetType = "same-repo-branch" | "external-repo";

  export interface GitWikiSyncConfig {
    mode: GitSyncMode;
    hookBranches: string[];        // e.g. ["main"] (empty = all branches)
    // Mode 1 options:
    autoCommit: boolean;           // default false
    autoPushInRepo: boolean;       // default false
    // Mode 2 options:
    targetType: GitBranchTargetType; // default "same-repo-branch"
    remoteName: string;            // default "origin" (for same-repo-branch)
    remoteUrl: string;             // custom Git URL (for external-repo)
    branch: string;                // default "rwiki-docs" (same-repo) or "main" (external)
    autoPushBranch: boolean;       // default false (triggers via HookAutoSyncWatcher)
    excludeLocally: boolean;       // default true (writes .git/info/exclude)
  }
  ```
  Stored under `gitWikiSync: Record<string, GitWikiSyncRecord>` in `workspaces-registry.json` (with status fields `lastSyncAt`, `lastSyncDirection`, `lastSyncOk`, `lastSyncMessage`, `lastSyncPages`, `lastAutoSyncRunId`).

- **Working-tree exclusion (`excludeLocally`) — Builder call**:
  - To keep code branches 100% free of Wiki files even on fresh clones, when Mode 2 is enabled with `excludeLocally: true`, write a marked `# >>> rwiki-exclude >>>` block into `.git/info/exclude` ignoring `.rwiki/` (local-only, never dirties `.gitignore`).
  - When switching from Mode 2 back to Mode 1 (`in-repo`), automatically remove the `# >>> rwiki-exclude >>>` block from `.git/info/exclude`.
  - If `.rwiki/` files are currently tracked in git index, surface a non-destructive UI warning/hint (`git rm -r --cached .rwiki`) rather than silently modifying the user's index.

- **Target branch safety guard**:
  - For `same-repo-branch`, forbid pushing to `main`, `master`, `dev`, `develop`, `release/*`, the repo's default remote HEAD branch, or the currently checked-out branch. Return a clear error if misconfigured.

- **Sync payload layout on the target branch (`rwiki-docs` or external repo)**:
  ```
  config.yaml          # mirror of .rwiki/config.yaml (materialized on fresh clones if missing locally)
  knowledge/...        # mirror of .rwiki/knowledge/
  catalog.json         # mirror of .rwiki/catalog.json (when present)
  README.md            # auto-generated Markdown TOC index (readable directly in Codeup web UI!)
  .rwiki-sync.json     # metadata: sourceRepo, sourceBranch, sourceCommit, syncedAt, pages
  ```

- **Stateful 3-way sync baseline — Builder call**:
  - Persist a per-project baseline manifest at `<pluginDataDir>/git-sync-baselines/<stablePathId>.json` storing `{ targetKey, lastSyncedCommit, files: Record<relPath, { sha256, managed }> }`.
  - This allows both Push and Pull to distinguish "added remotely by a teammate" from "deleted locally", and protects human-authored `managed: false` entries from silent overwrites even when another teammate pushed first.

- **Push flow (`pushGitBranchWikiNow`)**:
  1. Resolve target Git URL: for `same-repo-branch`, read `git remote get-url <remoteName>`; for `external-repo`, validate `remoteUrl` (allow `https://`, `http://`, `ssh://`, SCP `git@host:path`, reject leading `-` / `file://` / control chars).
  2. Create temp workspace in `os.tmpdir()`.
  3. Try `git clone --depth 1 --branch <branch> --single-branch -- <url> <tmpDir>`:
     - If branch doesn't exist yet on remote, initialize empty repo and `git checkout --orphan <branch>`.
  4. **3-way reconciliation `(baseline, local, remote)`** for every file under `knowledge/`:
     - Changed/added only locally -> write local version to `<tmpDir>/knowledge/` (or delete on remote if deleted locally AND unchanged on remote since `baseline`).
     - Changed/added only remotely -> **preserve remote version** AND mirror it back into local `.rwiki/knowledge/` after push succeeds so local stays in sync!
     - Changed on BOTH sides (or differing with no baseline):
       - If both sides have `managed: true`: take local version (fresher against current code).
       - If either side has `managed: false`: **abort push safely** (no commit/push, no local overwrite) and return `{ ok: false, conflicts: [...] }` so human edits are never silently lost.
     - For `catalog.json`: if changed on both sides, union nodes by ID preferring newer `updated` timestamp.
     - Sync `config.yaml`, regenerate `README.md` TOC and `.rwiki-sync.json`.
  5. If no diff on remote tree, update baseline (if needed) and return `{ ok: true, changed: false, ... }`.
  6. Commit and run `git push origin HEAD:refs/heads/<branch>`.
  7. **Concurrent push race recovery (1 automatic retry, never `--force`)**:
     - If `git push` is rejected as non-fast-forward (in-flight race), fetch the new remote `<branch>`, re-run Step 4's 3-way reconciliation on top of the fetched commit, and retry `git push` once.
  8. On success, write back any preserved remote additions into local `.rwiki/` and persist updated `lastSyncedCommit` + `baselineManifest`.

- **Pull flow (`pullGitBranchWikiNow`)**:
  1. Clone `--depth 1 --branch <branch> --single-branch` into temp dir.
  2. **Atomic pre-flight conflict check** using `(baseline, local, remote)` before writing any file:
     - If any `managed: false` file was modified both locally and remotely (or differs locally without a baseline), abort atomically (unless `force: true`) and return `{ ok: false, conflicts: [...] }`.
  3. Apply remote updates into `.rwiki/knowledge/` and `.rwiki/catalog.json` (and hydrate `StateDir()/catalog.json`); prune local-only files under `.rwiki/knowledge/` **only** if they were present in `baseline` and deleted on remote (preserving unpushed local drafts unless `force: true`).
  4. If `.rwiki/config.yaml` does not exist locally (e.g. fresh clone) and `<tmpDir>/config.yaml` exists, materialize `.rwiki/config.yaml` and `.rwiki/.gitignore` (`.txn/\n.tmp-*\n`) so `rwiki` works immediately; if local `.rwiki/config.yaml` already exists, keep it untouched.
  5. Persist updated `lastSyncedCommit` + `baselineManifest`.

- **Auto-sync trigger scope (`server/auto-sync-watcher.ts` + `index.server.ts`) — Builder call**:
  - Share a per-root serialization lock between `HookAutoSyncWatcher` (Git-hook `auto.json` updates) and `jobManager.setOnJobSucceeded` (manual Paseo UI `generate`/`update` completions), mirroring how GitHub auto-push works today:
    - When `mode === "git-branch"` and `autoPushBranch: true`: automatically invoke `pushGitBranchWikiNow(rootPath)` ONLY when the repository's current branch matches `hookBranches` (or `hookBranches` is empty), so running manual Update on a feature branch never accidentally pushes feature docs into `main`'s `rwiki-docs`.
    - When `mode === "in-repo"` and `autoCommit: true`: automatically invoke the guarded Mode 1 commit (and optional push) helper under the same branch-match and clean-index guards.

### 5.5 Paseo Plugin UI (`client/`)

- **New modal/section `GitSyncConfigModal.tsx` (or integrated into the existing publish/sync modal in `WikiView.tsx`)**:
  - Shows detected Git remote info (host, URL, current branch, default branch — works for Codeup, GitLab, Gitee, GitHub, any Git repo).
  - **Mode selector** (`关闭` / `模式 1：随代码分支提交` / `模式 2：独立 Git 分支 / 外部仓库`).
  - **Shared Hook Branch Scope control**:
    - Input for allowed hook branches (default pre-filled with detected default branch, e.g. `main`), with one-click "应用到 Git Hook" calling `rwiki hooks install --mode auto --branches <list>`.
  - **Mode 1 controls**:
    - Merge driver status badge + one-click "安装 Git 合并驱动（.gitattributes + merge=rwiki）".
    - Conflict badge if `.rwiki/` has unmerged files + one-click "解决 Wiki 冲突并增量更新".
    - Optional toggles: "更新后自动提交 `.rwiki`" / "提交后自动推送" (both default OFF).
    - Action button: "提交并推送 Wiki".
  - **Mode 2 controls**:
    - Target selector: "同仓库独立分支" (`origin` + `rwiki-docs`) vs "外部独立 Git 仓库" (URL + branch).
    - Local exclude toggle (`.git/info/exclude`, default ON) + warning if `.rwiki/knowledge/` is currently Git-tracked.
    - Auto-push after hook update toggle.
    - Action buttons: "拉取远端 Wiki" & "推送本地 Wiki".
  - **Top toolbar button in `WikiView.tsx`**:
    - Non-GitHub projects with Mode 1 or Mode 2 configured show a primary "同步 Wiki" / "推送 Wiki" button in the top bar (and quick access to open the Git Sync panel), instead of hiding sync behind GitHub-only detection.
  - **GitHub compatibility**: When `isGithubRemote` is true, existing GitHub Wiki & GitHub Pages sections remain available alongside the new Generic Git Sync option.

## 6. Decisions Left to the Builder

- Exact RPC method naming under `repowiki.git-sync-*` in `shared/rpc.ts` and component decomposition in `client/`.
- Exact `README.md` TOC markdown formatting generated on Mode 2's target branch.
- Test fixtures (temporary local bare Git repos simulating Codeup remotes for end-to-end pull/push/concurrent-push/merge-driver tests).
