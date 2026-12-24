# Project-Scoped Wiki Workspaces, Git Scanning, Composite Wikis & Module Export Design

## 1. Intent & Why

Large multi-repo projects (such as `LumenCortex`, composed of several nested `.git` repositories and plain directories) need a clean two-level organization inside `paseo-plugin-repowiki`:

1. **Keep the Lobby clean**: The RepoWiki lobby should only list top-level **Projects** (Paseo projects + optional user-added top-level project folders), never flooding the lobby with dozens of nested sub-repo cards.
2. **Manage actual Wiki indexes inside each Project as Wiki Workspaces (Spaces / Modules)**:
   - Inside any Project, users can scan nested `.git` repositories and subdirectories, add extra directories (even from other disk paths), maintain an independent Wiki for each `.git` repo (indexed in its own directory's `.rwiki/`), and flexibly compose multiple folders/repos into one or more named **Composite ("Big") Wikis**.
   - When opening the Workspace panel (`wiki-panel`) from a Paseo worktree workspace whose directory differs from `projectRootPath`, the panel defaults to that worktree's directory while still allowing switching across the Project's spaces.
3. **Flexible module-style Export**:
   - Fix the existing bug where `.rwiki/export` fails because `rwiki export` explicitly refuses target paths inside `.rwiki/` (`internal/export/export.go:94-96`).
   - Allow every Wiki space (root, sub-git, or composite) and every module/member inside a space to persist its own custom export directory and run single or batch exports.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Clean Top-Level Lobby**: Displays Paseo projects + user-added top-level Project directories, showing aggregated space counts & live generation badges.
- **Per-Project Wiki Space Manager** (inside Layer 2 `WikiView` + Workspace panel):
  - **Root space**: The Project's own directory (always present).
  - **Git & Directory Scanner**: Scan the Project root (or any additional user-provided root paths) up to depth 1–4 for nested `.git` repos (including worktree/submodule `.git` files) and non-git child directories.
  - **Independent Sub-Repo / Folder Spaces**: Add scanned `.git` repos or arbitrary extra folders under this Project; each keeps its own `.rwiki/` index in its own directory.
  - **Flexible Composite ("Big") Wiki Spaces**: Create one or more named combinations under a Project by selecting members (`moduleName`, `sourcePath`, `enabled`, optional `exportDir`) from scanned sub-repos, project folders, or external paths:
    - **Zero-copy `shared-parent` mode** (automatic when all enabled members share a common parent not claimed by another shared-parent composite): manages `<parent>/.rwiki/config.yaml` (`modules` + `exclude`) without copying files or interfering with child `.git` repos' own `.rwiki/`.
    - **Incremental `composite-mirror` mode** (automatic when members span unrelated paths, or multiple distinct combos share the same parent, or user chooses isolated mode): incrementally mirrors enabled members into `~/.paseo/plugin-data/paseo-plugin-repowiki/composite-wikis/<id>/<moduleName>/` (preserving `.gitignore`/`.rwikiignore`, skipping `.git`/`.rwiki`/build dirs, pruning deleted files).
- **Worktree-Aware Workspace Panel**: When a Paseo workspace uses an isolated git worktree (`workspace.directory !== projectRootPath`), expose it as an active worktree space so freshness checks reflect that branch's files without duplicating indexes for ordinary local chat sessions.
- **Module-Style Export Configuration**:
  - Replace hardcoded `.rwiki/export` with configurable default `docs/wiki` (plus optional language split `docs/wiki/<lang>`), blocking any target inside `.rwiki/`.
  - Support both **whole-space export** and **per-module export rules** (`entryPrefix` / composite member → `targetDir`) with one-click batch export.

### Non-Goals
- Modifying `rwiki` Go core engine (`v0.2.0` works unmodified).
- Tying Wiki indexes to ephemeral Paseo chat sessions (ordinary local workspaces sharing the same `projectRootPath` share the Project's spaces instead of duplicating indexes).
- Modifying, committing, or deleting user source files or `.git` repositories (removing a project/space/combo only updates the plugin registry).

### Anti-Goals
- Flooding the RepoWiki lobby with nested sub-git repositories.
- Exporting into `.rwiki/` (must always be blocked before invoking `rwiki`).
- Using DOM/HTML primitives in `client/` or adding runtime npm dependencies.

## 3. Approaches Considered

1. **Approach 1 (Selected): Plugin-Layer Project → Wiki Workspace Hierarchy (Hybrid Zero-Copy / Incremental Mirror + Module Export)**
   - *Trade-off*: Keeps the lobby clean (Projects only), stores each sub-git's `.rwiki` in its own directory, supports both same-parent zero-copy and cross-path composite Wikis, requires zero Go engine changes, and naturally integrates Paseo worktree directories.
2. **Approach 2 (Rejected): Multi-Root Virtual FS inside `rwiki` Go Engine**
   - *Trade-off*: High blast radius across 7+ Go security/storage packages and requires `rwiki v0.3.0`.
3. **Approach 3 (Rejected): Per-Chat-Session Isolated Wikis / Flat Lobby of All Sub-Repos**
   - *Trade-off*: Clutters lobby with dozens of sub-repos and duplicates identical Wiki indexes whenever users open new chat workspaces.

## 4. Architecture & Data Model

### 4.1 Registry Storage (`server/workspace-registry.ts`)
Atomically persisted (async mutex + temp-file rename) at:
`~/.paseo/plugin-data/paseo-plugin-repowiki/workspaces-registry.json`

```ts
export interface CustomProjectEntry {
  id: string;              // sha256(canonicalPath).slice(0, 12)
  name: string;            // editable top-level Project display name
  rootPath: string;        // canonical absolute directory path
  addedAt: string;
}

export interface ProjectSpaceFolder {
  id: string;              // sha256(canonicalPath).slice(0, 12)
  name: string;            // display name (default: relative path or basename)
  path: string;            // canonical absolute directory path
  isGitRepo: boolean;
  relativePath?: string;   // relative to parent Project root if inside it
  addedAt: string;
}

export interface CompositeMember {
  id: string;
  moduleName: string;      // sanitized unique module name within combo
  sourcePath: string;      // canonical absolute directory path
  isGitRepo: boolean;
  enabled: boolean;
  exportDir?: string;      // optional per-module export dir
}

export interface CompositeSpace {
  id: string;
  name: string;            // e.g. "LumenCortex Full" or "Core Only"
  mode: "shared-parent" | "composite-mirror";
  rootPath: string;        // sharedParentRoot OR plugin-data/.../composite-wikis/<id>
  sharedParentRoot?: string;
  members: CompositeMember[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSpacesConfig {
  folders: ProjectSpaceFolder[];    // scanned sub-gits & added directories under this Project
  composites: CompositeSpace[];     // named composite "Big Wiki" spaces under this Project
  lastActiveRootPath?: string;      // remembers which space user last viewed in this Project
}

export interface ModuleExportRule {
  id: string;
  label: string;
  entryPrefix: string;     // catalog prefix ("" = all, "core" matches "core" & "core/*")
  targetDir: string;       // absolute path or relative to space root / member sourcePath
  enabled: boolean;
}

export interface SpaceExportConfig {
  defaultDir: string;      // default "docs/wiki" (never inside .rwiki)
  format: "markdown" | "json";
  splitByLanguage: boolean;
  moduleExports: ModuleExportRule[];
}

export interface WorkspaceRegistryData {
  version: 1;
  customProjects: CustomProjectEntry[];
  projectSpaces: Record<string, ProjectSpacesConfig>; // keyed by canonical Project rootPath
  exportConfigs: Record<string, SpaceExportConfig>;   // keyed by canonical Space rootPath
}
```

### 4.2 Directory & Git Scanner (`server/workspace-registry.ts`)
- Scans one or more root directories up to `maxDepth` (default `3`, range `1..5`).
- Skips noisy/internal dirs (`.git`, `.rwiki`, `.repowiki`, `node_modules`, `dist`, `build`, `out`, `target`, `.next`, `.nuxt`, `.turbo`, `vendor`, `.venv`, `venv`, `__pycache__`, `Pods`, `DerivedData`, `.gradle`).
- Never follows symlinks (`Dirent.isSymbolicLink()`).
- Detects `.git` directories and worktree/submodule `.git` files, reads current branch from `.git/HEAD` without spawning git, checks `.rwiki/config.yaml` presence, and includes direct non-git child directories so mixed folders + git repos can be combined together.

### 4.3 Composite Space Preparation (`server/composite-workspace.ts`)
Called automatically before `init` / `generate` / `update` when `rootPath` belongs to a `CompositeSpace`:
- **`shared-parent` mode**: Writes `<sharedParentRoot>/.rwiki/config.yaml` `modules` (enabled members' relative paths) and `exclude` (unselected direct siblings under `sharedParentRoot`, preserving user-authored excludes outside plugin-managed entries). Child `.git` repos' `.rwiki/` directories remain completely independent because `rwiki`'s `fsx.Policy` excludes nested `.rwiki` and `.git` at all depths.
- **`composite-mirror` mode** (serialized per composite ID): Incrementally syncs regular files (`mtimeMs` + `size` check) from each enabled member into `<compositeRoot>/<moduleName>/`, preserving `.gitignore`/`.rwikiignore`/`.ignore`, skipping `.git`/`.rwiki`/generated dirs, pruning removed files/disabled members, preserving `<compositeRoot>/.rwiki/`, and setting `modules: [<enabled moduleNames...>]`.
- **Bilingual Support**: Existing `lang-workspace.ts` (`EN` / `中文`) works unchanged on top of any Space's `rootPath`.

### 4.4 Whole-Space & Module-Level Export (`server/export-engine.ts`)
- Rejects any resolved target directory inside `<effectiveRoot>/.rwiki` or `<rootPath>/.rwiki`.
- **Whole-Space Export**: Resolves `targetDir` (default `docs/wiki`, appending `/<lang>` if `splitByLanguage`), runs `rwiki -C <effectiveRoot> export --to <dir> --format <format> --force`.
- **Module-Level Export**: Runs `rwiki export` once into a temporary staging dir (preserving `rwiki`'s validation and secret redaction), then distributes matching `.md` files (plus generated filtered `index.md` and `rwiki-export.json`) into each enabled `ModuleExportRule`'s `targetDir`, cleaning up the staging dir in `finally`.

### 4.5 RPC Surface (`shared/rpc.ts`, `server/handlers.ts`)
- `repowiki.registry-get` — Returns `customProjects`, `projectSpaces`, and `exportConfigs`.
- `repowiki.custom-projects-upsert` / `repowiki.custom-projects-remove` — Manage top-level custom Projects in the Lobby.
- `repowiki.scan-directories` — Scan one or more paths for `.git` repos & subdirectories.
- `repowiki.project-spaces-upsert-folders` / `repowiki.project-spaces-remove-folder` — Manage sub-repo & added directory spaces inside a Project.
- `repowiki.project-spaces-upsert-composite` / `repowiki.project-spaces-remove-composite` — Create/update/remove composite "Big Wiki" spaces inside a Project.
- `repowiki.project-spaces-set-active` — Persist `lastActiveRootPath` per Project.
- `repowiki.export-config-get` / `repowiki.export-config-save` — Read/save per-space `SpaceExportConfig`.
- `repowiki.export` (extended) — Supports whole-space or per-module batch export with full validation and per-target status report.

### 4.6 Client UI (`client/`)
React Native primitives only (`View`, `Text`, `Pressable`, `@getpaseo/plugin/client/ui`).

1. **RepoWiki Lobby (`client/WikiLobby.tsx`)**:
   - Lists **Projects only**: Paseo projects + `customProjects` (deduplicated by canonical `rootPath`, deterministically sorted).
   - Header includes a lightweight **「+ 添加项目目录」** trigger (for non-Paseo top-level project folders).
   - Each Project card shows aggregated summary (root Wiki status + subtle pill like `含 5 个子空间` when sub-gits/composites are configured, plus live generating status if any space inside the Project is generating!).
2. **Project Detail (`client/WikiView.tsx`) — Space Switcher & Manager**:
   - Inside a Project (e.g., `Repo Wiki / LumenCortex`), adds a compact **Wiki 空间切换栏** right below the breadcrumb / in the left tree header:
     - Shows selectable chips/dropdown for:
       - `项目根目录` (Project root)
       - Each configured **组合大 Wiki** (with `组合 · N 模块` badge)
       - Each added **子 Git / 子目录** (with `Git` badge and freshness dot)
       - Active Paseo worktree (when opened from a worktree workspace panel)
     - Quick action buttons: **「扫描 Git / 添加目录」** (`DirectoryScannerModal.tsx`) and **「组合大 Wiki」** (`CompositeSpaceEditor.tsx`).
   - Switching space immediately updates the active `rootPath` for catalog tree, reader, search, bilingual switcher, generate/update/regenerate, and export!
   - Under **「更多操作」→「导出 Wiki」**, opens `ExportConfigModal.tsx` (custom default export path, format, language-split toggle, module export mapping list, and single/batch export buttons).
3. **Sidebar View (`client/SidebarView.tsx`)**:
   - Adds a compact section for `customProjects` (if any) beneath Paseo projects, and shows live generating status if any space under a Project is currently generating.

## 5. Verification Plan

- `npm run typecheck` (`tsc --noEmit`) — 0 errors.
- Automated Node tests for scanner, composite mode selection, `config.yaml` `modules`/`exclude` sync, incremental mirror sync + pruning, export `.rwiki/` rejection, and whole/module export against `rwiki v0.2.0`.
- Client DOM/HTML audit (0 DOM tags in `client/`) + `paseo plugin reload paseo-plugin-repowiki` (`running`, no errors).
