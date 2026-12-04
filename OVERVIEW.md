# RepoWiki for Paseo

RepoWiki for Paseo integrates the local `rwiki` CLI into Paseo so you can browse, search, verify, initialize, generate, and update repository knowledge directly alongside your projects and workspaces.

## How it works

The plugin adds client views and a daemon-side `rwiki` runner:

- A dedicated RepoWiki lobby and project reader with grouped catalog navigation, full-text search, Markdown rendering, and source evidence inspection.
- An optional Projects + Wiki sidebar view (`Settings > Sidebar > Sidebar view`) showing per-project wiki status and live generation progress.
- A persistent sidebar entry, a workspace row freshness badge, a workspace/explorer Wiki panel, Command Center actions, and a `/wiki` composer slash command.
- Bilingual `EN` and `中文` wiki switching, plus one-click `init`, `generate`, `update`, `regenerate`, `resume`, `pause`, `cancel`, and `verify` actions with redacted run logs.
- A plugin settings screen (`Settings > Plugins > RepoWiki`) to configure either a Direct API provider (DeepSeek, OpenAI, OpenRouter, Ollama, or custom OpenAI-compatible gateway) or a local coding agent CLI (`codex`, `claude`, `opencode`, `omp`, `agy`, `cursor`), along with concurrency and run budgets.

## Setup

- Requires Paseo 0.18.2 or later on macOS, Linux, or Windows.
- Requires the `rwiki` CLI from `github.com/edynasty/RepoWiki` on `PATH` or configured explicitly in `Settings > Plugins > RepoWiki`.
- If `rwiki` is not yet installed, `Settings > Plugins > RepoWiki` provides an optional one-click install button. Nothing is downloaded automatically during plugin activation or connection checks. When you explicitly click the install button, the plugin downloads the matching platform release archive from `https://github.com/edynasty/RepoWiki/releases`, verifies its SHA-256 checksum, and installs the binary to your local user bin directory (falling back to `go install github.com/edynasty/RepoWiki/cmd/rwiki@latest` if Go is available).
- Configure an executor in `Settings > Plugins > RepoWiki`, then optionally select the Projects + Wiki view under `Settings > Sidebar > Sidebar view`.

## Capabilities and data handling

- Reads `.rwiki` files and runs the local `rwiki` executable inside selected project directories on the daemon host.
- Stores secondary-language wikis in isolated shadow workspaces under Paseo's plugin data directory so switching languages does not overwrite the repository's primary `.rwiki/knowledge/` files.
- When automatic sync is enabled, writes non-secret executor settings (`base_url`, `model`, `protocol`, `api_key_env`, and run budgets) to the user's `rwiki` configuration file and validates the file via `rwiki config show`.
- Optional API keys entered in Paseo settings are stored only in host-scoped plugin settings, passed to `rwiki` child processes via environment variables when running generation or updates, never written to `config.yaml`, and redacted from captured process output.
- Network requests occur only to the model endpoint or coding agent CLI that you configure, or to GitHub Releases if you explicitly click the optional `rwiki` install button.
