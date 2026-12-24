# RepoWiki 知识库插件

RepoWiki 知识库插件将本地 `rwiki` CLI 集成到 Paseo 中，让你可以在项目与工作区旁边直接浏览、检索、对话编辑、统计分析、校验、初始化、生成、增量更新、按模块导出并一键发布代码仓库知识库。

## 功能概览

插件包含客户端视图与守护进程侧的 `rwiki` 执行器：

- 提供独立的 RepoWiki 项目大厅与文档阅读器，完整支持英文与简体中文界面切换，支持按目录顺序分组导航、极速 `--no-drift` 阅读、全文检索、Markdown 渲染以及源码行级引用证据与新鲜度查看。
- 支持 **Workspace 忽略与恢复**：可在大厅项目卡片或概览「更多操作」中一键忽略不需要生成 Wiki 的 Workspace，自动从默认列表隐藏、停止后台轮询并跳过智能体引用注入，随时可在「已忽略」标签页一键恢复。
- 内置可拖拽调整宽高的右侧 **Wiki 编辑助手**：自动读取当前 Wiki 上下文，展示工具调用轨迹并输出可审查的行级 Diff 修改建议卡片（支持「确认后应用」一键应用/丢弃/撤销，也支持自动应用）。
- 内置 **统计看板（Analytics）**：实时汇总文章数、字数/字符数、Mermaid 图表与代码引用数、代码覆盖率、Token 构成与 Prompt 缓存命中率、生成速度与吞吐，以及按模型与思考强度维度的运行明细。
- 内置 **自动更新触发历史**：直观查看 Git Hooks 状态、提交/合并 Hook 事件记录、后台自动更新执行历史与 `auto.log` 日志，支持一键立即触发测试。
- 支持 **零配置一键发布 GitHub Pages 静态 Wiki**（自带多级目录导航、`⌘K` 全文搜索、深浅色切换、Mermaid 图表与源码行级跳转链接，推送 `gh-pages` 并通过 GitHub API 自动开启 Pages，无需手动 Create first page）及 **GitHub Wiki 直连推送**；在顶部工具栏、概览直显发布条与大厅卡片均提供一键手动推送按钮，同时支持生成后自动发布/推送与 GitHub Actions 工作流安装。
- 支持 **通用 Git Wiki 同步（`git-branch` 与 `in-repo`）**：可通过同仓库独立分支（默认 `rwiki-docs`）、外部独立 Git 仓库或随代码库提交（`.rwiki/`）的方式在 GitHub、GitLab、Codeup、Gitee 或自建 Git 远端间共享知识库，支持同步状态轮询（`rwiki sync status --fast` 并自动兼容回退）、提交历史、三方冲突检查与解决、可选的 `.gitattributes` 合并驱动配置以及功能分支本地预览叠加。
- 支持 **目录渐进演化、单条目 FIFO 排队、对话式运行日志与统一推送历史**：可按目录渐进演化多级目录（`--evolve-catalog`）、按先进先出顺序排队执行单条目生成或重建、在对话流面板中按 Worker 筛选查看结构化 `events.jsonl` 运行日志（含可折叠工具调用、Token/缓存命中率统计与服务器时间），并统一查看 GitHub Pages、GitHub Wiki 与通用 Git 同步的推送历史。
- 支持在概览页展开并自定义 **初始化生成提示词**（按项目与语言持久化保存）。
- 支持多项目目录、嵌套 Git 仓库扫描与灵活组合大 Wiki：大厅仅展示顶层项目（支持额外添加本机项目目录）；进入项目后可递归扫描内部多个 Git 仓库与子目录、切换独立子仓库或当前 Paseo Git Worktree 的 Wiki，并将多个仓库/目录组合成统一的大 Wiki（成员均位于当前项目根目录内时采用零拷贝 `shared-parent` 模式，跨路径自动采用增量镜像 `composite-mirror` 模式）。
- 支持整库与按模块分发导出（`Markdown` 或 `JSON`，可选按语言分目录），将文档导出到你指定的外部目录（自动拦截 `.rwiki/` 内部路径）。
- 提供可选的「项目与 Wiki」侧边栏视图（在「设置 > 侧边栏 > 侧边栏视图」中启用）、侧边栏常驻入口、工作区/资源管理器 Wiki 面板、命令面板快捷入口以及 `/wiki` 输入框斜杠命令。
- 支持英文（EN）与简体中文双语 Wiki 切换，以及一键初始化、全量生成、增量更新、重新生成、失败词条续跑、暂停/取消和校验，并支持实时查看脱敏运行日志。
- 提供插件设置页（设置 > 插件 > RepoWiki），可统一配置 Paseo 同步编码 Provider、直连 API Provider（DeepSeek、OpenAI、OpenRouter、Ollama 或自定义 OpenAI 兼容网关）、本地编码 Agent CLI（`codex`、`claude`、`opencode`、`omp`、`agy`、`cursor`，支持 Antigravity 账号/模型/思考强度选择）或复用现有 `rwiki` `config.yaml`，以及持久化并发数、上下文窗口与运行预算。

## 配置要求

- 需要 Paseo 0.18.2 及以上版本（支持 macOS、Linux 和 Windows）。
- 需要本机 `PATH` 中包含来自 `github.com/edynasty/RepoWiki` 的 `rwiki` 可执行文件，或在「设置 > 插件 > RepoWiki」中手动指定路径。
- 插件在激活或环境检测时不会自动下载任何文件。
- **GitHub Release 校验安装 / 更新（可选，需先确认）：** 点击安装或更新按钮后会先弹出确认对话框，明确展示下载来源（`https://github.com/edynasty/RepoWiki/releases`）、SHA-256 完整性校验策略以及本机安装目录（macOS/Linux 为 `~/.local/bin/rwiki`，Windows 为 `%LOCALAPPDATA%\rwiki\rwiki.exe`）。取消后不会下载或安装任何软件；仅在你明确确认后，插件才会下载对应平台预编译包与 `checksums.txt`，严格校验所选压缩包的 SHA-256。若 `checksums.txt` 无法获取、缺少对应条目或哈希不匹配，安装会立即中止（不会解压或运行任何二进制文件，也不会静默回退到其他安装方式）。
- **通过 Go 从源码安装（可选，独立确认）：** 插件设置页单独提供「Go 源码安装」入口，点击后会先弹出确认框明确展示源码仓库（`https://github.com/edynasty/RepoWiki`）及完整执行命令（`go install github.com/edynasty/RepoWiki/cmd/rwiki@latest`），仅在你明确确认后才执行。
- 在「设置 > 插件 > RepoWiki」完成执行器配置后，即可在侧边栏或工作区中使用。

## 能力与数据处理说明

- **代码读取与模型/智能体传输：** 在守护进程宿主机上读取与管理所选项目、子仓库、Worktree 或组合工作区目录中的 `.rwiki` 文件，并调用本地 `rwiki` 可执行文件。虽然 `.rwiki` 知识库文件保存在本地，但执行「生成」「更新」或在「Wiki 编辑助手」中发送消息时，会将相关源码或文档上下文发送至你自行配置的模型 API 接口或本地编码 Agent CLI。
- **Wiki 编辑助手工具：** 打开「Wiki 编辑助手」时，优先启动作用域隔离的 Paseo 后台会话并挂载受控工具（`repowiki_*` 读取、检索、提议修改/创建、刷新与校验）；若配置为直连 API 模式（或回退到已配置的直连 API），则会直接向你配置的 OpenAI 兼容 `base_url`（`/chat/completions`）发送对话与工具结果。默认「确认后应用」模式下仅生成可审查 Diff 卡片，点击「应用」后才原子写入 `.rwiki/knowledge/`，并支持一键撤销。
- **统计看板与本地运行状态读取：** 「统计看板」、「触发历史」以及已开启自动推送/发布的仓库监听会只读扫描当前空间的 `.rwiki/knowledge/` 文档与 `rwiki` 本地状态目录（`$RWIKI_HOME`、`$XDG_STATE_HOME/rwiki`、`~/.local/state/rwiki`，Windows 为 `%LOCALAPPDATA%\rwiki`）中的 `run.json`、`summary.json`、`auto.json` 与 `auto.log`。
- **全量重生成与组合配置写入：** 点击「重新生成」会清空当前语言的 `.rwiki/knowledge/` 与 `.rwiki/.txn/` 目录并重新生成文档（保留 `.rwiki/config.yaml`）。配置 `shared-parent` 组合 Wiki 时，会更新项目根目录 `.rwiki/config.yaml` 中的 `modules` 与未选同级目录 `exclude` 规则。
- **智能体引用 Hook 与 Workspace 忽略（可随时配置）：** 当「智能体引用」开启且当前工作区未被加入忽略列表时（默认开启，可在「更多操作」或「设置 > 插件 > RepoWiki」中关闭），插件的 `agent.open.before` Hook 会在打开包含 `.rwiki/knowledge` 的工作区会话时，向 `appendSystemPrompt` 追加简短提示，引导智能体按需使用 `rwiki overview/search/read/sources`。已忽略的 Workspace 会自动跳过注入并停止后台轮询。
- **自动更新 Git Hooks（手动开启）：** 开启或关闭「自动更新」开关时，会在所选仓库的 `.git/hooks/` 中安装或移除 `rwiki` Git Hooks，以便在 Git 提交后自动触发增量更新。
- **GitHub Pages 与 GitHub Wiki 发布（按需触发或手动开启）：** 打开 GitHub 仓库阅读页时会在本机已登录 `gh` 时执行只读 `gh api repos/<owner>/<repo>/pages` 状态探测（带缓存），打开「更多操作」时会执行只读 `git ls-remote` 检测 `<repo>.wiki.git`。点击手动推送按钮或开启某仓库的自动发布/自动推送后，插件会基于 `.rwiki/knowledge/` 构建静态 HTML 或 Wiki Markdown，并复用你本机已有的 `git` / `gh` 登录态执行 `git push`（推送至 `gh-pages` 或 `<repo>.wiki.git`）与按需调用 `gh api` 启用 Pages；发布到 GitHub Pages 的静态 HTML 在浏览器查看含 Mermaid 图表页面时会按需从 jsDelivr CDN 加载 Mermaid。点击工作流安装按钮时才会写入 `.github/workflows/deploy-wiki-pages.yml` 或 `sync-wiki.yml`。
- **通用 Git Wiki 同步（按需配置）：** 读取 Git 远端信息（`git remote`、`git remote get-url -- <remote>`、`git symbolic-ref`），并复用你本机已有的 `git` 凭据调用 `rwiki sync status --fast` / `pull` / `push` / `test` / `config` / `history` / `preview` / `migrate-check` / `git` 子命令与你配置的远端或外部仓库交互。同步配置写入 `.rwiki/config.yaml`；`git-branch` 模式下通过 `.git/info/exclude` 隔离 `.rwiki/`；仅在你主动执行合并驱动配置时写入 `.gitattributes` 与本地 `merge.rwiki.driver` Git 配置；功能分支预览叠加保存在工作区外的 `rwiki` 本地状态目录中。开启某仓库的 `autoPull`、`autoPush` 或 `autoCheckRemote` 后，`HookAutoSyncWatcher` 会将该仓库记录在 `workspaces-registry.json` 并按节流周期在后台执行 `rwiki sync` / `rwiki sync pull` 检查。
- **插件数据目录与影子工作区：** 辅助语言影子工作区（通过 `git clone --local` 克隆到 `lang-wikis/` 并在影子副本的 `.git/info/exclude` 中添加 `/.rwiki/`，非 Git 目录则采用过滤拷贝）、自定义项目/子空间/组合/导出/忽略列表/自定义提示词/发布记录注册表（`workspaces-registry.json`）以及跨路径组合增量镜像（`composite-wikis/`）均独立保存在 Paseo 插件数据目录（`~/.paseo/plugin-data/paseo-plugin-repowiki`）中；忽略或移除空间配置不会修改或删除你的源码仓库。
- **受保护的导出机制：** 仅在你主动执行整库或按模块导出时，将渲染后的 Markdown 或 JSON 输出到你指定的目标目录，拒绝任何位于 `.rwiki/` 内部的目标路径，并在确认覆盖前后均严格拒绝符号链接或解析到所选导出目录之外的目标路径。导出前会核验 `rwiki-export.json` 中的 SHA-256 归属记录，拒绝覆盖非 RepoWiki 生成或已被本地修改的普通文件；仅在你核对具体冲突文件路径并明确确认后才会执行覆盖。
- **配置同步与凭据保护：** 启用自动同步后，仅在你修改执行器设置或手动保存时，才会将非密钥执行器参数（`base_url`、`model`、`protocol`、`api_key_env` 与运行预算）写入用户的 `rwiki` 配置文件并通过 `rwiki config show` 校验（启动插件时不会静默覆盖现有 `config.yaml`）。当选择 Antigravity（`agy`）且本机安装了 Antigravity Console 插件时，插件会只读访问 `~/.paseo/plugin-data/antigravity-accounts` 中的非敏感账号元数据（`accounts.json` / `status.json`）以供选择执行账号，并通过子进程 `env`（或在开启配置同步时写入对应 `rwiki` profile 的 `env` 段）仅传递隔离 profile 的 `HOME` 目录路径与非密钥标志，绝不读取 OAuth 登录凭据。在 Paseo 设置中填写的可选 API 密钥仅保存在宿主机作用域的插件设置中，仅在执行生成/更新时通过子进程环境变量注入或在直连 API 助手模式下作为 `Authorization: Bearer` 请求头发送，绝不写入 `config.yaml`，并在捕获的运行日志与输出中自动脱敏。
- **网络访问范围：** 网络请求仅发往你自行配置的模型接口或编码 Agent CLI（包含直连 API 模式下的 Wiki 助手 `/chat/completions` 请求）、GitHub（阅读页/更多操作只读状态检查以及手动或开启自动发布时的 `git push` / `gh api`）、在你触发或开启通用 Git Wiki 同步时发往你配置的 Git 远端或外部 Git 仓库、在你确认校验版 Release 安装/更新弹窗后访问 `https://github.com/edynasty/RepoWiki/releases`，或在你确认 Go 源码安装弹窗后由 Go 工具链拉取源码模块。
