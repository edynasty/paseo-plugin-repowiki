# RepoWiki 知识库插件

RepoWiki 知识库插件将本地 `rwiki` CLI 集成到 Paseo 中，让你可以在项目与工作区旁边直接浏览、检索、校验、初始化、生成并增量更新代码仓库知识库。

## 功能概览

插件包含客户端视图与守护进程侧的 `rwiki` 执行器：

- 提供独立的 RepoWiki 项目大厅与文档阅读器，支持按目录顺序分组导航、全文检索、Markdown 阅读以及源码行级引用证据与新鲜度查看。
- 提供可选的「项目 + Wiki」侧边栏视图（在「设置 > 侧边栏 > 侧边栏视图」中启用），直接展示各项目的 Wiki 状态与实时生成进度。
- 提供侧边栏常驻入口、工作区行新鲜度徽标、工作区/资源管理器 Wiki 面板、命令面板快捷入口以及 `/wiki` 输入框斜杠命令。
- 支持英文（EN）与简体中文双语 Wiki 切换，以及一键初始化、全量生成、增量更新、重新生成、失败词条续跑、暂停/取消和校验，并支持实时查看脱敏运行日志。
- 提供插件设置页（设置 > 插件 > RepoWiki），可统一配置直连 API Provider（DeepSeek、OpenAI、OpenRouter、Ollama 或自定义 OpenAI 兼容网关）或本地编码 Agent CLI（`codex`、`claude`、`opencode`、`omp`、`agy`、`cursor`），以及并发数与运行预算。

## 配置要求

- 需要 Paseo 0.18.2 及以上版本（支持 macOS、Linux 和 Windows）。
- 需要本机 `PATH` 中包含来自 `github.com/edynasty/RepoWiki` 的 `rwiki` 可执行文件，或在「设置 > 插件 > RepoWiki」中手动指定路径。
- 如果本机尚未安装 `rwiki`，插件设置页提供可选的一键安装按钮。插件在激活或连通性检测时不会自动下载任何文件；仅在你主动点击安装按钮后，插件才会从 `https://github.com/edynasty/RepoWiki/releases` 下载对应平台的预编译包、校验 SHA-256 并安装到本机用户可执行目录（若不可用且本机安装了 Go，则回退使用 `go install github.com/edynasty/RepoWiki/cmd/rwiki@latest`）。
- 在「设置 > 插件 > RepoWiki」完成执行器配置后，即可在侧边栏或工作区中使用。

## 能力与数据处理说明

- 仅在守护进程宿主机上读取所选项目目录中的 `.rwiki` 元数据并调用本地 `rwiki` 可执行文件。
- 辅助语言 Wiki 独立保存在 Paseo 插件数据目录的影子工作区中，不会覆盖项目仓库内的主语言 `.rwiki/knowledge/` 文件。
- 启用自动同步时，仅将非密钥执行器参数（`base_url`、`model`、`protocol`、`api_key_env` 与运行预算）写入用户的 `rwiki` 配置文件，并通过 `rwiki config show` 校验。
- 在 Paseo 设置中填写的可选 API 密钥仅保存在宿主机作用域的插件设置中，仅在执行生成或更新时通过子进程环境变量注入，绝不写入 `config.yaml`，并在捕获的运行日志中自动脱敏。
- 网络请求仅发往你自行配置的模型接口或编码 Agent CLI，以及在你主动点击安装按钮时访问 GitHub Releases。
