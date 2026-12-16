# RepoWiki for Paseo

A [Paseo](https://paseo.sh) plugin that integrates [RepoWiki (`rwiki`)](https://github.com/edynasty/RepoWiki) directly into your Paseo workspace, sidebar, and settings — so you can generate, browse, edit, measure, and publish bilingual repository knowledge alongside your code.

![RepoWiki for Paseo Overview](assets/screenshot-en.png)

## Screenshots

### Markdown Reader & Resizable Wiki Assistant

Read rendered Wiki entries with an interactive page TOC and line-level source citations (`Sources`), alongside a resizable right-side **Wiki Assistant** that reads your Wiki context and emits reviewable Diff proposal cards (with 1-click Apply and Undo).

![Wiki Reader and Resizable Wiki Assistant](assets/screenshot-reader-assistant.png)

### Analytics & Telemetry Dashboard

Track knowledge scale (docs, character counts, Mermaid diagrams, code citations, repository coverage), total token volume, prompt cache hit rate, generation speed/throughput, and per-model / reasoning effort breakdowns.

![Wiki Analytics Dashboard](assets/screenshot-stats.png)

### Auto-Update Trigger History

Inspect Git hook event journals (`post-commit`, `post-merge`, `post-checkout`), background auto-update run history, and live daemon logs — or trigger a manual auto-update test in one click.

![Auto-Update Trigger History](assets/screenshot-triggers.png)

### Zero-Click GitHub Pages Static Wiki

Publish `.rwiki/knowledge/` as a standalone responsive static documentation site (collapsible tree nav, `⌘K` instant search, light/dark themes, Mermaid diagrams, and clickable GitHub source line links) to `gh-pages` and enable GitHub Pages automatically via the GitHub API — no manual "Create the first page" required.

![Zero-Click GitHub Pages Static Wiki](assets/screenshot-github-pages.png)

<details>
<summary>Simplified Chinese Interface (简体中文界面预览)</summary>

![RepoWiki 简体中文界面](assets/screenshot-zh-CN.png)

</details>

## Features

- **Dedicated RepoWiki Lobby, Sidebar Integration & Workspace Ignore** — Manage all Paseo projects (plus custom local directories) in the RepoWiki Lobby, enable the optional **Projects + Wiki** sidebar view (`Settings > Sidebar > Sidebar view`) for per-project freshness badges, or open any project's Wiki from the workspace panel, Command Center, or `/wiki` slash command. Ignore workspaces you don't want tracked from any Lobby card or inside **More Actions** to hide them from default lists, stop background polling, and skip agent citation injection — and restore them anytime from the **Ignored** tab.
- **Resizable Wiki Assistant with Reviewable Diff Tools** — Open the right-side **Wiki Assistant** drawer (draggable splitter + expand toggle) to ask questions or request documentation edits. The assistant reads your Wiki entries, displays tool traces, and outputs reviewable line-level Diff proposal cards (`Confirm Edits` mode with 1-click Apply, Discard, and Undo, or optional auto-apply).
- **Analytics & Telemetry Dashboard** — Built-in inline **Stats** dashboard reporting document/character/word/Mermaid/citation counts, file coverage, prompt/cached/output/reasoning token composition, cache hit rate, throughput (`tok/s`, `docs/h`, `chars/m`), and per-model & reasoning effort metrics.
- **Zero-Click GitHub Pages Publisher & GitHub Wiki Sync** — One-click **Manual Push** buttons in the top toolbar, Overview publish bar (with clickable live Pages URL), and Lobby project cards. Automatically renders a searchable static Wiki site, pushes `gh-pages`, and enables GitHub Pages via `gh api`, alongside direct GitHub Wiki push, post-generate auto-publish/auto-push toggles, and GitHub Actions workflow installers.
- **Auto-Update Trigger History** — Inspect installed Git hooks (`lazy` / `auto`), view recorded commit/merge hook events and background auto-update results with per-run durations and models, inspect `auto.log`, and trigger an immediate test run.
- **Custom Initialization & Generation Prompts** — Expand and customize the generation prompt right on the Overview screen (persisted per project and per language) before initializing, updating, or regenerating.
- **Multi-Folder, Git Scanner & Composite Wiki Workspaces** — Inside any project, recursively scan nested `.git` repositories and subdirectories, switch between independent sub-repo wikis or active Paseo Git worktrees, and combine multiple repositories/directories into a unified composite Wiki (zero-copy `shared-parent` mode or cross-path incremental `composite-mirror` mode).
- **Fast Progressive Reader & Bilingual Wikis** — Browse grouped catalog navigation in catalog order with fast `--no-drift` reads, full-text search, rendered Markdown + Mermaid diagrams, and line-level source evidence (`fresh`, `stale`, `unknown`). Switch seamlessly between `EN` and `中文` per project using isolated shadow workspaces for secondary languages.
- **Configurable Whole-Space & Per-Module Export** — Export Markdown or JSON documentation (with optional per-language folders) to custom target directories outside `.rwiki/`, or split entries by module prefix into each sub-repository's own docs folder with SHA-256 ownership protection.
- **Unified Executor & Antigravity (`agy`) Account/Model Support** — Configure Paseo-synced providers, Direct API gateways (DeepSeek, OpenAI, OpenRouter, Ollama, or custom OpenAI-compatible endpoints), or local coding agent CLIs (`codex`, `claude`, `opencode`, `omp`, `agy`, `cursor`) — including Antigravity account, live model catalog, and reasoning effort selection — plus persistent concurrency, context window, and token/request budgets from `Settings > Plugins > RepoWiki`.
- **Strict SHA-256 Release Installer + Explicit Go Source Option** — Optional one-click GitHub Release installation strictly verifies `checksums.txt` SHA-256 and aborts if missing or mismatched; Go source installation (`go install github.com/edynasty/RepoWiki/cmd/rwiki@latest`) is separated behind an explicit confirmation dialog.

## Prerequisites

- [Paseo](https://paseo.sh) `>= 0.18.2` (macOS, Linux, or Windows)
- [`rwiki` CLI](https://github.com/edynasty/RepoWiki) installed on `PATH` (or configured in `Settings > Plugins > RepoWiki`, or installed via the optional verified installer inside plugin settings)
- Optional: `git` and authenticated GitHub CLI (`gh`) for zero-click GitHub Pages API auto-enablement

Install `rwiki` via Go or download a prebuilt binary from [RepoWiki Releases](https://github.com/edynasty/RepoWiki/releases):

```bash
go install github.com/edynasty/RepoWiki/cmd/rwiki@latest
```

## Installation

Install from the [Paseo Plugin Marketplace](https://paseo.sh/plugins/edynasty/repowiki):

```bash
paseo plugin add edynasty/repowiki
```

Or install directly from GitHub via the Paseo CLI:

```bash
paseo plugin add https://github.com/edynasty/paseo-plugin-repowiki
```

Or install a pinned release tag:

```bash
paseo plugin add https://github.com/edynasty/paseo-plugin-repowiki/tree/v0.3.2
```

Then open **Settings > Plugins > RepoWiki** in Paseo to verify `rwiki` detection and configure your preferred executor (Paseo Provider, Direct API, or local Coding Agent CLI).

## Local Development

```bash
git clone https://github.com/edynasty/paseo-plugin-repowiki.git
cd paseo-plugin-repowiki
npm install
npm run typecheck
```

Install the local checkout into Paseo and reload after edits:

```bash
paseo plugin add /path/to/paseo-plugin-repowiki
paseo plugin reload paseo-plugin-repowiki
```

## Project Layout

```text
paseo-plugin-repowiki/
├── paseo-plugin.json        # Plugin manifest, icon, media screenshots, and zh-CN translations
├── index.client.tsx         # Client entry: sidebar, screens, panels, /wiki command
├── index.server.ts          # Server entry: RPC registration, auto-publish hooks, agent citation hook
├── client/                  # React Native UI (WikiView, WikiLobby, WikiReader, WikiChatDrawer,
│                            #   WikiStatsPanel, TriggerHistoryPanel, SidebarView, SettingsScreen)
├── server/                  # rwiki runner, config sync, workspace/ignore registry, Wiki Chat tools,
│                            #   analytics engine, GitHub Pages & GitHub Wiki sync, export engine
├── shared/                  # Shared RPC schemas, default generation prompts, and versioned settings
└── assets/                  # Plugin icon and interface screenshots
```

## Related Links

- [RepoWiki (`edynasty/RepoWiki`)](https://github.com/edynasty/RepoWiki) — The local-first Go knowledge engine behind `rwiki`
- [RepoWiki GitHub Wiki](https://github.com/edynasty/RepoWiki/wiki) — Generated architecture and CLI reference wiki for RepoWiki itself

## License

[MIT](LICENSE)
