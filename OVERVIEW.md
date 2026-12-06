# RepoWiki for Paseo

RepoWiki for Paseo integrates the local `rwiki` CLI into Paseo so you can browse, search, verify, initialize, generate, update, and export repository knowledge directly alongside your projects and workspaces.

## How it works

The plugin adds client views and a daemon-side `rwiki` runner:

- A dedicated RepoWiki lobby and project reader with grouped catalog navigation, full-text search, Markdown rendering, and source evidence inspection.
- Multi-folder, multi-Git-repo, and composite workspace support inside each project: add extra top-level project directories to the lobby, recursively scan nested Git repositories and subdirectories inside a project, switch between per-repo wikis or active Paseo Git worktrees, and combine selected repositories/directories into a unified composite Wiki (zero-copy `shared-parent` mode when under the same parent directory, or incremental `composite-mirror` mode across paths).
- Configurable whole-space and per-module export (`Markdown` or `JSON`, optional per-language subdirectories) to user-specified target directories outside `.rwiki/`.
- An optional Projects + Wiki sidebar view (`Settings > Sidebar > Sidebar view`) showing per-project wiki status and live generation progress.
- A persistent sidebar entry, a workspace row freshness badge, a workspace/explorer Wiki panel, Command Center actions, and a `/wiki` composer slash command.
- Bilingual `EN` and `中文` wiki switching, plus one-click `init`, `generate`, `update`, `regenerate`, `resume`, `pause`, `cancel`, and `verify` actions with redacted run logs.
- A plugin settings screen (`Settings > Plugins > RepoWiki`) to configure either a Direct API provider (DeepSeek, OpenAI, OpenRouter, Ollama, or custom OpenAI-compatible gateway) or a local coding agent CLI (`codex`, `claude`, `opencode`, `omp`, `agy`, `cursor`), along with concurrency and run budgets.

## Setup

- Requires Paseo 0.18.2 or later on macOS, Linux, or Windows.
- Requires the `rwiki` CLI from `github.com/edynasty/RepoWiki` on `PATH` or configured explicitly in `Settings > Plugins > RepoWiki`.
- Nothing is downloaded automatically during plugin activation or environment checks.
- **Verified GitHub Release install/update (optional):** When you explicitly click the install or update button, the plugin downloads the matching platform archive and `checksums.txt` from `https://github.com/edynasty/RepoWiki/releases`, strictly verifies the archive's SHA-256 hash against `checksums.txt`, and installs the binary to your local user bin directory (`~/.local/bin/rwiki` on macOS/Linux, `%LOCALAPPDATA%\rwiki\rwiki.exe` on Windows). If `checksums.txt` is unreachable, missing an entry for the selected archive, or fails SHA-256 verification, installation stops immediately before extracting or running the binary and never falls back to another installer.
- **Install from Go source (optional, separate confirmation):** `Settings > Plugins > RepoWiki` also provides a separate **Install via Go** action for users with a local Go toolchain. Before running, it opens a confirmation dialog showing the source repository (`https://github.com/edynasty/RepoWiki`) and exact command (`go install github.com/edynasty/RepoWiki/cmd/rwiki@latest`), and runs only after explicit confirmation.
- Configure an executor in `Settings > Plugins > RepoWiki`, then optionally select the Projects + Wiki view under `Settings > Sidebar > Sidebar view`.

## Capabilities and data handling

- Reads and manages `.rwiki` files and runs the local `rwiki` executable inside selected project, sub-repository, worktree, or composite directories on the daemon host. When configuring a shared-parent composite Wiki, updates `modules` and unselected sibling `exclude` entries in that parent directory's `.rwiki/config.yaml`.
- Stores secondary-language shadow workspaces, the custom project/sub-space/composite/export configuration registry (`workspaces-registry.json`), and cross-path composite mirror copies (`composite-wikis/`) under Paseo's plugin data directory (`~/.paseo/plugin-data/paseo-plugin-repowiki`), without modifying or deleting your original repositories when removing spaces.
- When you explicitly run a whole-space or per-module export, writes rendered Markdown or JSON output only to the target directories you specify (refusing any target path inside `.rwiki/`, and always rejecting symbolic links or paths resolving outside the selected export folder even after overwrite confirmation). Exports verify `rwiki-export.json` SHA-256 ownership stamps before writing and refuse to overwrite unowned or locally modified regular files unless you review the exact conflicting file paths and explicitly confirm replacement.
- When automatic sync is enabled, writes non-secret executor settings (`base_url`, `model`, `protocol`, `api_key_env`, and run budgets) to the user's `rwiki` configuration file and validates the file via `rwiki config show`.
- Optional API keys entered in Paseo settings are stored only in host-scoped plugin settings, passed to `rwiki` child processes via environment variables when running generation or updates, never written to `config.yaml`, and redacted from captured process output.
- Network requests occur only to the model endpoint or coding agent CLI that you configure, to `https://github.com/edynasty/RepoWiki/releases` when you explicitly click the verified Release install/update button, or via Go module download when you explicitly confirm the separate Go source install dialog.
