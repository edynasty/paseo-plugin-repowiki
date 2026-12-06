# RepoWiki for Paseo

A [Paseo](https://paseo.sh) plugin that integrates [RepoWiki (`rwiki`)](https://github.com/edynasty/RepoWiki) directly into your Paseo workspace, sidebar, and settings — so you can generate, browse, search, verify, and maintain bilingual repository knowledge alongside your projects.

![RepoWiki for Paseo](assets/screenshot.png)

## Features

- **Dedicated RepoWiki view & sidebar integration** — Open all projects (plus custom local project directories) in the RepoWiki lobby, use the optional **Projects + Wiki** sidebar view (`Settings > Sidebar > Sidebar view`) for per-project freshness counts, or jump straight into a workspace's Wiki panel, Command Center action, or `/wiki` composer slash command.
- **Multi-folder, Git scanner & composite Wiki workspaces** — Inside any project, recursively scan nested `.git` repositories and subdirectories, switch between independent sub-repo wikis or active Paseo Git worktrees, and combine multiple repositories/directories into a unified composite Wiki (zero-copy `shared-parent` mode or cross-path incremental `composite-mirror` mode).
- **Configurable whole-space & per-module export** — Export Markdown or JSON documentation (with optional per-language folders) to custom target directories outside `.rwiki/`, or split entries by module prefix into each sub-repository's own docs folder.
- **Strict SHA-256 release installer + explicit Go source option** — Optional one-click GitHub Release installation strictly verifies `checksums.txt` SHA-256 and aborts if missing or mismatched; Go source installation (`go install github.com/edynasty/RepoWiki/cmd/rwiki@latest`) is separated behind an explicit confirmation dialog showing the source and command.
- **Full catalog reader & progressive inspection** — Browse grouped catalog navigation in catalog order, run full-text search across entries, read rendered Markdown documentation, and inspect line-level source evidence and freshness (`fresh`, `stale`, `unknown`).
- **One-click generation, incremental updates & regeneration** — Initialize `.rwiki`, generate full wikis, update only stale entries, resume failed entries, pause/cancel active runs, or perform a clean per-language regeneration with live progress and redacted run logs.
- **Bilingual English & Simplified Chinese wikis** — Switch seamlessly between `EN` and `中文` per project. The primary language writes to the repository's `.rwiki/knowledge/` directory; secondary languages run in isolated per-project shadow workspaces under Paseo's plugin data directory without touching your working tree.
- **Unified executor configuration** — Configure Direct API providers (DeepSeek, OpenAI, OpenRouter, Ollama, or custom OpenAI-compatible gateways) or local coding agent CLIs (`codex`, `claude`, `opencode`, `omp`, `agy`, `cursor`), concurrency, token/request budgets, and optional per-task timeout from `Settings > Plugins > RepoWiki`.

## Prerequisites

- [Paseo](https://paseo.sh) `>= 0.18.2` (macOS, Linux, or Windows)
- [`rwiki` CLI](https://github.com/edynasty/RepoWiki) installed on `PATH` (or configured in `Settings > Plugins > RepoWiki`, or installed via the optional button inside plugin settings)

Install `rwiki` via Go or download a prebuilt binary from [RepoWiki Releases](https://github.com/edynasty/RepoWiki/releases):

```bash
go install github.com/edynasty/RepoWiki/cmd/rwiki@latest
```

## Installation

Install directly from GitHub via the Paseo CLI:

```bash
paseo plugin add https://github.com/edynasty/paseo-plugin-repowiki
```

Or install a pinned release tag:

```bash
paseo plugin add https://github.com/edynasty/paseo-plugin-repowiki/tree/v0.2.1
```

Then open **Settings > Plugins > RepoWiki** in Paseo to verify `rwiki` detection and configure your preferred executor (Direct API or local coding agent CLI).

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
├── paseo-plugin.json        # Plugin manifest, icon, media, and zh-CN translations
├── index.client.tsx         # Client entry: sidebar, screens, panels, badges, /wiki command
├── index.server.ts          # Server entry: RPC registration and daemon lifecycle
├── client/                  # React Native UI components (WikiView, WikiTree, WikiReader, Lobby, Settings)
├── server/                  # rwiki runner, config sync, run tracking, shadow language workspaces
├── shared/                  # Shared RPC schemas and versioned plugin settings
└── assets/                  # Plugin icon and interface screenshot
```

## Related Links

- [RepoWiki (`edynasty/RepoWiki`)](https://github.com/edynasty/RepoWiki) — The local-first Go knowledge engine behind `rwiki`
- [RepoWiki GitHub Wiki](https://github.com/edynasty/RepoWiki/wiki) — Generated architecture and CLI reference wiki for RepoWiki itself

## License

[MIT](LICENSE)
