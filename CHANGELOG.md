# Changelog

本文件遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

npm 已发布为 `@zlnap/astrolabe`；crates.io 尚未发布。tag 与 release 记录见 GitHub Releases。当前 workspace 版本见 `[workspace.package]`。

## [Unreleased]

## [0.20.0] - 2027-01-01

### 中文

#### 修复：LSP 推送诊断等待、Dart 就绪上限与常驻回退（Fixed，#148）
- **推送诊断等待**：只通过推送返回诊断的语言服务器（如 `dart language-server`）在 `get_diag` 时现在会真正等待 `publishDiagnostics`。空的 `diagnostics: []` 视为服务器明确报告“无诊断”，与“从未收到推送”区分开；服务器崩溃或关闭时立即结束等待。`didChange`、`didClose`、LRU 淘汰和 watcher 文件变更会清除过期的诊断缓存。
- **Dart 首次就绪上限**：`dart language-server` 首次检出时的就绪等待上限为 5 秒（可用 `ASTROLABE_DART_READY_WAIT_MS` 覆盖），大型 Dart/Flutter 工作区会更快回退，分析在后台继续；此前会等待完整的 120 秒默认就绪超时。
- **`lsp=false` 时借用常驻 LSP**：通过 `try_acquire_resident` 只借用已常驻的语言服务器，避免竞态导致的冷启动。借用的服务器忙碌、推送诊断结果未知或出错时，回退到语法工具链检查（`diag_toolchain::check`），不再把 `Unknown` 带入后续默认的 `get_diag`。显式 `lsp=true` 仍只使用 LSP 结果。

#### 修复：`index_root` 多仓路由、跨子仓库搜索与权限报错（Fixed，#150）
- **多仓父目录作为 `index_root`**：对包含至少 2 个直接子 git 仓库的父目录（`/` 和用户主目录除外），`search_code` 直接在各子仓库上执行有界的只读跨仓搜索，不会在父目录写入 `.astrolabe/`。
- **其他工具按路径收窄后自动路由**：`find_symbol`、`resolve_contx`、`find_refs`、`goto_def` 和 `get_diag` 在 `path` / `path_filter`（子仓库前缀、符号链接的子仓库前缀或唯一的子路径）或 `task_description` 能唯一指向一个子仓库时自动路由到该仓库，并拒绝 `..` 穿越和越出根目录的路径。无法唯一收窄时仍会拒绝，并列出直接子仓库。
- **未绑定模式下的 `index_root`**：未绑定工作区的会话中，工具 schema 将 `index_root` 标记为必填，并提示没有本地文件访问权限的会话跳过 Astrolabe 而不是重试。省略 `index_root` 且没有显式绝对路径或 `~/` 路径时，不会回退到其他会话的活动根目录。支持展开 `~/`、把绝对路径或 `~/` 形式的 `root` 提升为 `index_root`、把指向文件的 `index_root` 折入 `path`，以及从显式绝对 `path` / `path_filter` 推断根目录。
- **权限错误与不可读的启动目录**：`index_root` 或显式启动根目录无权限时，明确报告权限不足，不再误报为“路径不存在”“不是目录”或“不在 git 仓库中”。跨子仓库搜索遇到不可读的子仓库时，结果降为 `confidence: partial` 并报告 `permission_denied`；存在不可读的兄弟仓库时不做自动路由。管道/MCP 模式下启动目录不可用或不可读时，正常进入未绑定模式。启动目录为 `/` 时直接判定为非 git 仓库，不再遍历其下的大量文件。

#### 性能：并行冷搜索、正则预过滤与聚合计数（Performance，#149）
- **并行冷搜索**：索引构建期间的 `search_code`（`search_while_building`）改为使用并行的文件搜索引擎（rayon + ripgrep `grep-searcher`），保持确定性的路径顺序、协作取消和截止时间；只对有命中的文件计算代码掩码。基准中冷启动 p95/max 下降约 56%–65%。
- **整文件正则预过滤**：正则搜索先在整份缓存文本上匹配，再按行定位，保持逐行语义（包括 `\r\n` 和跨行零宽匹配）。
- **计数与聚合零分配**：`count_only` 或 `aggregate` 时直接按文件累计命中数，不再为每次命中分配 `SearchHit`。

#### 修复：`find_symbol` 编辑后的新鲜度（Fixed，#149）
- **编辑后立即查询**：`find_symbol` 在返回命中结果或判定符号不存在之前，对相关的已索引文件比对磁盘上的修改时间和大小（最多 8,192 个文件），修复编辑后立刻查询仍返回旧结果的问题。基准中编辑后 0ms 查询的漏检率从 10/15 降为 0/15。
- **Linux 上 watcher 不可信时仍比对磁盘**：Linux inotify 会把普通文件删除报告为目录树变更，使 watcher 进入不可信状态；此前磁盘比对在该状态下被跳过，`find_symbol` 仍会返回刚删除文件中的符号。现在不可信时同样执行磁盘比对。

#### macOS 测试修复（#151）
- 修复 `pending_changes_flushed_on_stop` 在较慢的 macOS runner 上与后台基线扫描之间的竞态：测试改为等待基线扫描完成、并等待写入之后的一次完整轮询扫描结束，不再使用固定休眠。仅涉及测试。

#### 安装与升级
```bash
npm i -g @zlnap/astrolabe@0.20.0
astrolabe setup
```

### English

#### Fixed: LSP push-diagnostics wait, Dart ready cap, and resident fallback (#148)
- **Push-diagnostics wait**: language servers that only push diagnostics (such as `dart language-server`) are now actually waited on for `publishDiagnostics` during `get_diag`. An empty `diagnostics: []` is treated as the server explicitly reporting no diagnostics, distinct from never having received a push; a server crash or shutdown ends the wait immediately. `didChange`, `didClose`, LRU eviction, and watcher file changes clear stale cached diagnostics.
- **Dart first-checkout ready cap**: the ready wait on the first checkout of `dart language-server` is capped at 5 seconds (override with `ASTROLABE_DART_READY_WAIT_MS`), so large Dart/Flutter workspaces fall back sooner while analysis continues in the background; previously the full 120-second default ready timeout applied.
- **Borrowing a resident LSP with `lsp=false`**: `try_acquire_resident` borrows only an already resident language server, avoiding cold starts from races. When the borrowed server is busy or its push diagnostics are unknown or fail, the request falls back to the syntax toolchain check (`diag_toolchain::check`) instead of carrying `Unknown` into later default `get_diag` calls. Explicit `lsp=true` still uses LSP results only.

#### Fixed: `index_root` routing, multi-repository search, and permission errors (#150)
- **Multi-repository parent as `index_root`**: for a parent directory containing at least 2 direct child git repositories (excluding `/` and the home directory), `search_code` runs a bounded, read-only search across the children directly, without writing `.astrolabe/` into the parent.
- **Other tools route after narrowing by path**: `find_symbol`, `resolve_contx`, `find_refs`, `goto_def`, and `get_diag` route automatically when `path` / `path_filter` (a child prefix, a symlinked child prefix, or a unique subpath) or `task_description` narrows unambiguously to one child repository, rejecting `..` traversal and paths outside the root. Calls that cannot be narrowed still refuse cleanly and list the direct children.
- **`index_root` in unattached mode**: in sessions not attached to a workspace, tool schemas mark `index_root` as required and tell sessions without local file access to skip Astrolabe instead of retrying. Omitting `index_root` without an explicit absolute or `~/` path never falls back to another session's active roots. `~/` is expanded, an absolute or `~/` `root` is promoted to `index_root`, a file-valued `index_root` is folded into `path`, and the root can be inferred from an explicit absolute `path` / `path_filter`.
- **Permission errors and unreadable startup directories**: permission denied on `index_root` or an explicit startup root is reported as such, instead of being misreported as a missing path, a non-directory, or a directory outside any git repository. Cross-child search that meets an unreadable child is downgraded to `confidence: partial` and reports `permission_denied`; automatic routing is skipped when a sibling repository is unreadable. In pipe/MCP mode, an unavailable or unreadable startup directory now enters unattached mode cleanly. A startup directory of `/` is treated as not a git repository without walking the many files beneath it.

#### Performance: parallel cold search, regex prefilter, and aggregate counts (#149)
- **Parallel cold search**: `search_code` while the index is still building (`search_while_building`) now uses the parallel file-search engine (rayon + ripgrep `grep-searcher`), preserving deterministic path order, cooperative cancellation, and deadlines; code masks are computed only for files with matches. In benchmarks, cold-start p95/max dropped by about 56%–65%.
- **Whole-file regex prefilter**: regex search matches against the whole cached text first and then locates lines, preserving per-line semantics (including `\r\n` and zero-width matches across newlines).
- **Zero-allocation counting and aggregation**: with `count_only` or `aggregate`, hits are counted per file directly, without allocating a `SearchHit` per match.

#### Fixed: `find_symbol` freshness after edits (#149)
- **Queries immediately after an edit**: before returning hits or concluding that a symbol is absent, `find_symbol` compares the modification time and size on disk of the relevant indexed files (up to 8,192 files), fixing stale results from queries issued right after an edit. In benchmarks, the miss rate for queries 0 ms after an edit dropped from 10/15 to 0/15.
- **Disk comparison while the watcher is distrusted on Linux**: Linux inotify reports a plain file deletion as a tree change, which puts the watcher into a distrusted state; the disk comparison was previously skipped in that state, so `find_symbol` could still return symbols from a just-deleted file. The disk comparison now also runs while the watcher is distrusted.

#### macOS test fix (#151)
- Fixed a race in `pending_changes_flushed_on_stop` against the background baseline scan on slower macOS runners: the test now waits for the baseline scan to finish and for a full poll scan started after the write to complete, instead of using fixed sleeps. Test-only change.

#### Install or upgrade
```bash
npm i -g @zlnap/astrolabe@0.20.0
astrolabe setup
```

## [0.19.0] - 2026-12-30

### 中文

#### 新增：未绑定工作区的按需索引模式与客户端自动识别（Added，#145）
- **未绑定工作区的按需模式**：GUI MCP 宿主（如 Antigravity App、Cursor）从 `/`、用户主目录或其他不可直接索引的目录以非 TTY stdio 启动时，服务端不再进入启动失败状态，而是暴露全部 7 个工具，调用时传入 `index_root` 即可按需索引（最多常驻 3 个仓库），且不会索引启动目录。缺少 `index_root` 时返回明确的操作提示。交互式终端启动仍以退出码 `2` 拒绝此类目录。修复启动失败时初始化提示中出现临时目录路径的问题。
- **根据 `clientInfo` 自动识别客户端**：未显式设置 `--context` 或 `ASTROLABE_CONTEXT` 时，在 MCP `initialize` 阶段识别 Claude Code、Cursor 和 Codex，并据此调整提示词、工具列表与输出格式；显式配置优先。
- **通用的默认提示词**：Claude Code 专属的 `ToolSearch` 引导仅在 `claude-code` 上下文输出，`default` 及其他客户端使用列出 7 个标准工具名的通用提示词。
- **共享索引协议升级**：新增 follower 向 leader 同步客户端上下文的请求，`shared_index` IPC 协议由 `PROTO = 3` 升级为 `PROTO = 4`。新旧版本进程不会共享同一个索引，新进程会独立索引；建议升级后重启正在使用 Astrolabe 的客户端。

#### 新增：查询时发现 watcher 遗漏的新文件（Added，#133）
- **查询时补充索引新文件**：启用文件监听时，查询会寻找已存在于磁盘、但因 watcher 遗漏创建事件（如轮询间隔、网络挂载或事件队列溢出）而未进入索引的新文件，并在返回结果前将其加入索引。新文件遵循与初始扫描相同的收录规则，跳过构建输出目录；文件内容修改和删除仍由 watcher 事件处理。无需新增配置。
- **控制扫描频率与批量大小**：最多每 5 秒（`FRESH_WINDOW`）遍历一次目录树，期间的查询复用上一次结果。发现的新文件超过 `ASTROLABE_BARRIER_MAX`（默认 64）时，不再逐个内联索引，而是提示索引可能已过期（stale）并触发后台重建。

#### 修复：14 种客户端的无损 `setup` 与 GUI LSP 环境（Fixed，#145）
- **重跑 `astrolabe setup` 保留用户配置**：14 种客户端中的 13 个可写客户端会保留已有的 `env` / `environment`、禁用状态、用户固定的 `cwd`、超时设置和自定义字段；Codex 与 Grok 的 TOML 配置同时保留注释及 `[mcp_servers.astrolabe.env]` 子表。Deep Seek Harness 仍需在其界面中配置 MCP。
- **GUI 客户端共享 LSP 环境**：Antigravity、Cursor、Windsurf、Cline、Roo、Continue 和 ZCode 统一写入补全后的开发工具 `PATH`、`ASTROLABE_LSP_TIMEOUT=300`，以及探测到的 `ASTROLABE_LSP_PYTHON`，改善 GUI 环境下找不到语言服务器的问题。
- **空配置与输出脱敏**：空文件、仅含空白或仅含注释的 JSON / JSONC 配置按空对象处理；Antigravity 的空旧配置文件不再触发迁移提示。`setup` 预览会隐藏 `PATH` 和 `ASTROLABE_*` 以外的环境变量值，包括 TOML 配置中的值。

#### 修复：关闭竞态与跨仓分页（Fixed，#145）
- 关闭服务时不再创建新的索引会话，修复关闭索引与创建会话之间的竞态；不同 `index_root` 的分页状态相互隔离。

#### Windows 测试修复（#146）
- 调整 `teardown_cancels_an_in_flight_cold_build` 的测试数据和时间阈值，降低 Windows CI 上的时序偶发失败，仅涉及测试。

#### 安装与升级
```bash
npm i -g @zlnap/astrolabe@0.19.0
astrolabe setup
```

### English

#### Added: unattached on-demand mode and client auto-detection (#145)
- **Unattached on-demand mode**: when a GUI MCP host (such as the Antigravity App or Cursor) starts Astrolabe over non-TTY stdio from `/`, the home directory, or another directory that cannot be indexed directly, the server no longer enters a startup-failure state. It exposes all 7 tools and indexes a repository on demand when a call passes `index_root` (up to 3 resident repositories), without indexing the startup directory. Calls without `index_root` return an actionable error. Interactive terminal launches still reject such directories with exit code `2`. Startup-failure initialization instructions no longer include the temporary directory path.
- **Auto-detect the client from `clientInfo`**: when neither `--context` nor `ASTROLABE_CONTEXT` is set, Astrolabe detects Claude Code, Cursor, and Codex during MCP `initialize` and adapts its instructions, tool list, and output format accordingly. Explicit configuration takes precedence.
- **Client-agnostic default instructions**: Claude Code-specific `ToolSearch` guidance is now emitted only for the `claude-code` context; `default` and other clients receive generic instructions listing the 7 canonical tool names.
- **Shared index protocol upgrade**: followers can now forward their client context to the leader, and the `shared_index` IPC protocol is bumped from `PROTO = 3` to `PROTO = 4`. Old and new versions do not share an index; the new process indexes independently. Restart clients that use Astrolabe after upgrading.

#### Added: query-time discovery of new files the watcher missed (#133)
- **Index missed new files at query time**: when file watching is enabled, queries look for files that exist on disk but are absent from the index because the watcher missed their creation (for example during a polling interval, on a network mount, or after event queue overflow), and add them to the index before answering. New files follow the same admission rules as the initial scan, and build-output directories are skipped; content edits and deletions remain handled by watcher events. No new configuration is required.
- **Bounded scan frequency and batch size**: the directory tree is walked at most once every 5 seconds (`FRESH_WINDOW`), and queries in between reuse the previous result. If more than `ASTROLABE_BARRIER_MAX` new files (default 64) are found, they are not indexed inline; the response reports that the index may be stale and triggers a background rebuild.

#### Fixed: lossless `setup` for 14 clients and GUI LSP environment (#145)
- **Rerunning `astrolabe setup` preserves user settings**: the 13 writable clients out of 14 now keep existing `env` / `environment`, disabled state, user-pinned `cwd`, timeouts, and custom fields. Codex and Grok TOML configs also keep comments and the `[mcp_servers.astrolabe.env]` subtable. Deep Seek Harness still requires configuring MCP in its own UI.
- **Shared LSP environment for GUI clients**: Antigravity, Cursor, Windsurf, Cline, Roo, Continue, and ZCode now receive a `PATH` extended with common development tool directories, `ASTROLABE_LSP_TIMEOUT=300`, and the detected `ASTROLABE_LSP_PYTHON`, making language servers easier to find in GUI environments.
- **Empty configs and redacted previews**: JSON / JSONC configs that are empty or contain only whitespace or comments are treated as empty objects; an empty legacy Antigravity config no longer triggers a migration notice. `setup` previews redact environment variable values other than `PATH` and `ASTROLABE_*`, including values in TOML configs.

#### Fixed: shutdown race and cross-repository paging (#145)
- Shutdown no longer allows new indexing sessions to be created, fixing a race between shutting down indexing and creating sessions. Paging state is isolated between different `index_root` values.

#### Windows test fix (#146)
- Adjusted the fixture and timing threshold of `teardown_cancels_an_in_flight_cold_build` to reduce timing-related flakes on Windows CI. Test-only change.

#### Install or upgrade
```bash
npm i -g @zlnap/astrolabe@0.19.0
astrolabe setup
```

## [0.18.2] - 2026-12-23

### 中文

#### 新增：Google Antigravity（CLI & App）适配与 `setup` 支持（Added）
- **新增 `antigravity` 客户端适配**（别名：`agy`、`antigravity-cli`、`antigravity-app`、`antigravity-ide`）：`astrolabe setup` 自动探测本机 Antigravity CLI（`agy`）、`~/.gemini/config/mcp_config.json`、`~/.gemini/antigravity-cli/`、`~/.gemini/antigravity/` 与 macOS `Antigravity.app`（避免仅凭裸 `~/.gemini/` 误判旧版开源 `gemini-cli`）。
- **全局与项目级配置**：默认合并写入 CLI、App、IDE 共享的 `~/.gemini/config/mcp_config.json`，设置 `timeoutSeconds: 300` 并为 7 个工具开启 `tools.<name>.eager: true`（可通过 `--no-always-load` 关闭），覆盖 Antigravity 默认延迟加载；支持 `--scope=project`（配合 `--project <dir>`）写入 `<project>/.agents/mcp_config.json`（固定 `cwd`）及 `<project>/.agents/rules/astrolabe.md`（`trigger: always_on`，兼容单仓与多子仓工作区）。
- **迁移与权限引导**：若检测到旧路径 `~/.gemini/antigravity/mcp_config.json` 含 `astrolabe` 条目会给出迁移提示；`setup` 结束后提示 `agy mcp list` 验证命令及 `mcp(astrolabe/*)` 权限放行方式。

#### 修复：多仓模式下 `root` 容错与提示优化（Fixed，#143）
- **显式 `root` 时剥离多余的 `<sub-repo>/` 前缀**：多仓模式下显式传入的 `root` 解析到某个子仓后，若相对 `path` / `path_filter` 又重复带上 `<sub-repo>/` 前缀，会自动剥离该前缀（先把 `\` 规整为 `/`，并去掉开头的 `./`）；裸 `<sub-repo>` 或 `<sub-repo>/` 归一化为不设路径过滤。前缀按子仓目录名精确匹配大小写。若子仓内确实存在同名目录 `<sub-repo>/<sub-repo>`，优先保留字面路径：字面路径存在时不改写；仅当字面路径不存在、且剥离后的路径存在时才剥离。该处理对所有经 `resolve_route` 路由的工具统一生效。
- **工作区父目录或 `.` 作为 `root` 时视同未指定**：多仓模式下，`root` 传入 `.`、`./` 或工作区父目录路径（按规范化路径比较，绝对路径还会在 canonicalize 后比较）时，视同未指定 `root`，在 `resolve_route` 以及 `search_code` 判定是否跨子仓搜索之前清除，使路径前缀路由和跨子仓 `search_code` 正常生效。未知子仓名与工作区外路径仍会报错；单仓模式不受影响。
- **多仓提示与工具 schema 补充简短说明**：多仓 L1 提示（`instructions.rs`）与 Cursor 规则模板（`cursor.js`）补充 "when root is set, omit the <sub-repo>/ prefix in path/path_filter"；多仓模式下 `root` 的 schema 说明标注 "child abs path (never the workspace parent)"，`path` / `path_filter` 的 schema 追加 "When root is set, omit the <sub-repo>/ prefix."。单仓 L1 与 schema 逐字节不变。

#### 安全：升级 `serde_json` 至 `1.0.157`（Security，随 #142 合入）
- **依赖安全升级**：`Cargo.lock` 中的 `serde_json` 由 `1.0.151` 升级至 `1.0.157`（同时新增依赖 `foldhash 0.2.0`），修复 `RUSTSEC-2026-0649`、`RUSTSEC-2026-0650`、`RUSTSEC-2026-0659`，`cargo-deny` 检查恢复通过。

### English

#### Added: Google Antigravity (CLI & App) support in `astrolabe setup`
- **New `antigravity` client adapter** (aliases: `agy`, `antigravity-cli`, `antigravity-app`, `antigravity-ide`): detects `agy` on PATH, `~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/`, `~/.gemini/antigravity/`, and macOS `Antigravity.app` without falsely matching bare `~/.gemini/` from open-source `gemini-cli`.
- **Global & project scopes**: merges into the shared `~/.gemini/config/mcp_config.json` (Antigravity CLI, App, and IDE) with `timeoutSeconds: 300` and `tools.<name>.eager: true` for all 7 tools (disable with `--no-always-load`); `--scope=project` writes `<project>/.agents/mcp_config.json` (pinned `cwd`) and `<project>/.agents/rules/astrolabe.md` (`trigger: always_on`, single-repo and multi-project aware).
- **Migration & permission hints**: warns when a legacy `~/.gemini/antigravity/mcp_config.json` entry exists and prints `agy mcp list` and `mcp(astrolabe/*)` permission guidance.

#### Fixed: `root` ergonomics and prompt hints in multi-project mode (#143)
- **Strip a redundant `<sub-repo>/` prefix when `root` is explicit**: in multi-project mode, when an explicit `root` resolves to a child repo and the relative `path` / `path_filter` repeats the `<sub-repo>/` prefix, the prefix is stripped (after normalizing `\` to `/` and dropping leading `./`). A bare `<sub-repo>` or `<sub-repo>/` becomes no path filter. The prefix must match the child directory name exactly, including case. If the child repo really contains a same-named directory `<sub-repo>/<sub-repo>`, the literal path wins: it is kept when it exists, and the prefix is stripped only when the literal path does not exist and the stripped path does. This applies to every tool routed through `resolve_route`.
- **Workspace parent or `.` passed as `root` is treated as unspecified**: in multi-project mode, passing `.`, `./`, or the workspace parent path as `root` (compared by normalized path, and additionally after canonicalize for absolute paths) is treated as no `root`. It is cleared before `resolve_route` and before `search_code` decides on a cross-child search, so path-prefix routing and cross-child `search_code` work as intended. Unknown child names and paths outside the workspace still error; single-repo mode is unaffected.
- **Short hints in multi-project prompts and tool schemas**: the multi-project L1 instructions (`instructions.rs`) and the Cursor rules template (`cursor.js`) add "when root is set, omit the <sub-repo>/ prefix in path/path_filter". In multi-project mode the `root` schema says "child abs path (never the workspace parent)", and the `path` / `path_filter` schemas append "When root is set, omit the <sub-repo>/ prefix.". Single-repo L1 instructions and schemas are byte-for-byte unchanged.

#### Security: upgrade `serde_json` to `1.0.157` (via #142)
- **Dependency security upgrade**: `serde_json` in `Cargo.lock` is upgraded from `1.0.151` to `1.0.157` (adding the `foldhash 0.2.0` dependency), fixing `RUSTSEC-2026-0649`, `RUSTSEC-2026-0650`, and `RUSTSEC-2026-0659` so that `cargo-deny` passes again.

## [0.18.1] - 2026-11-30

### 中文

#### 新增与增强：多仓库工作区跨子仓 `search_code` 与工作区感知提示词（Added / Changed）
- **跨子仓只读 `search_code`**：在多仓库工作区中省略 `root`（且 `path_filter` 不以子仓名开头）或显式传 `root="*"` 时，`search_code` 自动搜索全部直接 `.git` 子仓（优先查干净的驻留内存索引，对其余未驻留/无索引/构建中/脏子仓走有界只读磁盘扫描，绝不触发冷建、watcher、redb 锁或 3 槽 LRU 互踢）。
- 命中路径统一输出 `<sub-repo>/<rel>`，可直接回传 `find_symbol`、`find_refs`、`goto_def`、`get_diag` 或内置 `Read`；新增公平文件分摊、子仓上限（`ASTROLABE_CROSS_SEARCH_MAX_CHILDREN=20`）、时间预算（`ASTROLABE_CROSS_SEARCH_SECS=15`）与文件上限（`ASTROLABE_CROSS_SEARCH_MAX_FILES=50000`）四道护栏，触发截断时降级为 `confidence: partial` 并显式列出未扫完子仓，绝不误报 `fully listed`。
- **多仓感知 L1 与动态工具 Schema**：连接时在 L1 指令（含 Claude Code / Cursor 及 `astrolabe setup --scope=project` 生成的 `.cursor/rules/astrolabe.mdc`）中准确声明多仓库工作区与候选子仓名单；仅在多仓模式下通过 `listed_tools()` 为全部 7 个工具动态补充 `root` / `index_root` 路由说明，保持单仓库模式字节级零变化与零分裂护栏。
- **依赖安全更新**：升级 `rmcp` 至 `3.12.0` 并移除不再维护的 `chrono` 传递依赖（消除 `RUSTSEC-2026-0543`）。

#### 安装与升级
```bash
npm i -g @zlnap/astrolabe@0.18.1
astrolabe setup
```

### English

#### Added / Changed (Multi-project cross-child `search_code` & workspace-aware prompts)
- **Cross-child read-only `search_code`**: In multi-project workspaces, omitting `root` (with no child-prefixed `path_filter`) or passing `root="*"` searches across all direct `.git` sub-repos—querying clean resident in-memory indexes first and running bounded, cancellable read-only disk scans on cold/unindexed/building/dirty children without activating sessions, starting watchers, acquiring redb locks, or thrashing the 3-slot LRU cache.
- Emitted `<sub-repo>/<rel>` paths round-trip directly into `find_symbol`, `find_refs`, `goto_def`, `get_diag`, and built-in `Read`. Added fair-share file quotas and configurable guardrails (`ASTROLABE_CROSS_SEARCH_MAX_CHILDREN=20`, `ASTROLABE_CROSS_SEARCH_SECS=15`, `ASTROLABE_CROSS_SEARCH_MAX_FILES=50000`); incomplete scans report `confidence: partial` with explicit `Truncated`/`Unsearched` lists and never claim `fully listed`.
- **Workspace-aware L1 & dynamic tool schemas**: Connection L1 instructions (for Claude Code, Cursor, and `astrolabe setup --scope=project` `.cursor/rules/astrolabe.mdc`) now declare multi-project sub-repo candidates and routing rules up front, and `listed_tools()` dynamically annotates `root`/`index_root` and all 7 tool descriptions only in multi-project mode while keeping single-repo schemas byte-for-byte unchanged.
- **Dependencies**: Upgrade `rmcp` to `3.12.0` and drop unmaintained `chrono` (`RUSTSEC-2026-0543`).

#### Install or upgrade
```bash
npm i -g @zlnap/astrolabe@0.18.1
astrolabe setup
```

## [0.18.0] - 2026-11-28

### 中文

#### 移除与迁移：防漂移 Hook 机制退役（Removed / Migration）
- 移除防漂移 `PreToolUse` Hook 拦截机制与 `dsh-plugin`（95 对无 Hook A/B 基准中工具采用率已达 96.8%；移除后消除对原生 `Read`+`Edit` 及并发工具调用批次的阻断）。
- `astrolabe hooks ...` CLI 子命令保留为静默 `exit 0` 空操作兼容桩，避免旧版客户端配置报错。
- `astrolabe setup` 在更新 MCP 配置时默认自动剥离 8 类客户端（含 `~/.claude/settings-*.json` 多配置档、带环境变量前缀与 `npx` 历史写法）中遗留的 Astrolabe hooks，同时保留第三方 hooks；新增 `--remove-hooks` 纯清理模式，保留 `--with-hooks` 弃用提示以兼容旧脚本。

#### 变更：按意图路由的提示词与零分裂工具 Schema（Changed）
- 重写 L1（`connection_instructions` 与 `cursor-l1.md`）、L2 与全部 7 个工具的 L3 描述，改为按意图路由，并明确内置 `Read`/`Edit`/`Grep` 的合理使用边界。
- 修复 `scan_go_modules` 忽略 `corpus`/`fixtures`/`examples` 目录，以及 `search_shape` 中文件大纲提示矛盾的问题。
- 将 `regex`、`exclude`、`offset`、`page`、`dry_run_rename`、`kind`、`substring`、`dedup`、`lsp` 9 个高频参数恢复至默认 `tools/list` Schema 公开声明；清除动态返回提示中所有未公开参数引导，并新增 Schema-提示词零分裂单元测试护栏。
- `shared_index` 跨进程共享索引协议版本升至 `PROTO = 3`。

#### 安装与升级后 setup
```bash
npm i -g @zlnap/astrolabe@0.18.0
astrolabe setup
```
只安装二进制不会写入 MCP 配置；从旧版升级后运行 `astrolabe setup`（或 `astrolabe setup --remove-hooks`）可自动清理遗留 Astrolabe hooks 并保留其它第三方 hooks。

### English

#### Removed / Migration (Anti-drift hooks retired)
- Remove the anti-drift `PreToolUse` hook interception mechanism and `dsh-plugin` (96.8% tool adoption across 95 hookless A/B benchmark pairs; removing hooks eliminates blocks on native `Read`+`Edit` and concurrent tool batches).
- Keep the `astrolabe hooks ...` CLI subcommands as silent `exit 0` no-op compatibility stubs so existing client configs do not fail.
- `astrolabe setup` now strips legacy Astrolabe hooks across 8 client families (including `~/.claude/settings-*.json` profiles, env-var prefixed commands, and historical `npx` invocations) by default when updating MCP config while preserving third-party hooks; add `--remove-hooks` for cleanup-only runs and keep `--with-hooks` with a deprecation notice for legacy scripts.

#### Changed (Intent-routed prompts & zero-split tool schemas)
- Rewrite L1 (`connection_instructions` and `cursor-l1.md`), L2, and all 7 L3 tool descriptions around intent-based routing with explicit boundaries for built-in `Read`/`Edit`/`Grep`.
- Fix `scan_go_modules` to ignore `corpus`/`fixtures`/`examples` directories and resolve contradictory file-outline hints in `search_shape`.
- Restore 9 high-frequency parameters (`regex`, `exclude`, `offset`, `page`, `dry_run_rename`, `kind`, `substring`, `dedup`, `lsp`) to the default `tools/list` schema, strip all references to unadvertised parameters from dynamic response hints, and add unit-test gates enforcing schema-prompt zero split.
- Bump the `shared_index` IPC protocol version to `PROTO = 3`.

#### Setup after installation or upgrade
```bash
npm i -g @zlnap/astrolabe@0.18.0
astrolabe setup
```
Installing the binary alone does not write MCP configuration. Re-running `astrolabe setup` (or `astrolabe setup --remove-hooks`) when upgrading cleans up legacy Astrolabe hooks while keeping third-party hooks intact.

## [0.17.12] - 2026-11-28

### 中文

本次版本在已发布的 0.17.11（PR #134）之上，纳入已合并到 main 的 PR #135。既有 Git 标签 `v0.17.11` 仍指向仅包含 #134 的提交 `7255c8b`，本版本不会移动该标签。

#### 2026-11-23 本地正确性修复（#135）
- 解析缓存按路径/profile 加盐（`EXTRACTOR_VERSION` 8），避免 Razor、shell 方言和 Vue 组件名等路径相关提取结果互相串用。
- 源文件缓存提供精确时间戳的 get/insert/invalidate，避免同一毫秒、同等长度的改写命中旧缓存。
- Watcher 增加未应用（unapplied）表；目录或 ignore 规则修复不得被误确认为已应用。
- Linux 上同名目录重建会正确失效旧索引。
- 仅有行号的引用默认 `character=0`。
- 搜索使用共享 `SearchPlan`；`NameTable` 增加 `named_groups`，`WordIndex` 支持 `select_nth`。
- MCP 布尔参数按严格兼容规则解析。
- 会话 writer 生命周期/RAII（关闭、休眠、重建、`publish_if_open`）。
- `recent_symbol` 按 agent、scope 与 root 隔离。
- Hooks：Claude `.output` 信任路径白名单；审批哈希改为使用当前配置。
- Setup：`--check-config`、审批哈希、hook matcher，以及不覆盖混有第三方 hook 的目录。
- 安装与 bench 测试脚手架的退出码修复，以及配套测试与文档。

#### Watcher 不信任条件收窄
- 读取、元数据以及普通目录事件不再把监视日志标为 distrust，因此不会再掩盖真正的写入。
- 监视根目录上的事件，只有该根被删除或重命名时才会让日志 distrust，避免刚创建根目录后迟到的 create/metadata 事件误触发降级。

#### Windows 测试修复
- `stdio_smoke` 改为与 `display_path` 比较，避免 Windows `canonicalize()` 的 `\\?\` 前缀导致误失败。
- `verify-install` 在 Windows 上跳过 catalog failure 的 `eof` 夹具用例（该环境下活子进程的 stdout end 无法传到父进程）；`exit` 用例仍覆盖失败路径。

#### 安装后必须 setup（含 hooks）
```bash
npm i -g @zlnap/astrolabe@0.17.12
astrolabe setup --with-hooks
```
只安装二进制不会配置 MCP 或 hooks；请按客户端要求重新加载已有会话。

### English

This release sits on top of the already-published 0.17.11 (PR #134) and includes PR #135, now merged to main. The existing Git tag `v0.17.11` remains on `7255c8b` (the #134-only commit) and is not moved.

#### 2026-11-23 local correctness fixes (#135)
- Salt the parse cache by path/profile (`EXTRACTOR_VERSION` 8) so path-dependent extractors (Razor, shell dialects, Vue component names) do not share a content-addressed product.
- Add precise-timestamp get/insert/invalidate on the source-file cache so a same-millisecond, same-length rewrite cannot hit a stale entry.
- Track unapplied watcher updates; directory or ignore-rule repairs must not be false-acknowledged as applied.
- Invalidate the old index when a same-name directory is rebuilt on Linux.
- Line-only references default to `character=0`.
- Share `SearchPlan` across searches; add `NameTable::named_groups` and `WordIndex::select_nth`.
- Parse MCP boolean parameters with strict compatibility rules.
- Session writer lifecycle/RAII (close, hibernate, rebuild, `publish_if_open`).
- Isolate `recent_symbol` by agent, scope, and root.
- Hooks: whitelist Claude `.output` trust paths; hash approvals against the current config.
- Setup: `--check-config`, approval hashing, hook matchers, and no overwrite of hook directories that already contain third-party hooks.
- Fix install and bench harness exit codes, plus related tests and docs.

#### Narrower watcher distrust
- Reads, metadata events, and ordinary directory events no longer mark the watch log as distrusted, so genuine writes are not hidden.
- An event naming the watch root itself distrusts the log only on remove or rename of that root, so a late create/metadata event after the root is created cannot falsely degrade the first query.

#### Windows test fixes
- `stdio_smoke` compares against `display_path` rather than a raw `canonicalize()` path, avoiding false failures from the Windows `\\?\` prefix.
- `verify-install` skips the catalog-failure `eof` fixture on Windows (a live child's `stdout` end never reached the parent there); the `exit` case still covers that failure path.

#### Required setup after installation (including hooks)
```bash
npm i -g @zlnap/astrolabe@0.17.12
astrolabe setup --with-hooks
```
Installing the binary alone does not configure MCP or hooks. Reload existing sessions as required by the client.

## [0.17.11] - 2026-11-27

### 中文

#### 根治 Prompt Cache 坍塌（Claude Code `alwaysLoad` + Soft-First Hook + 索引首调缓冲）
- MCP 服务端 `list_tools` 默认在全部 7 个静态瘦身工具上附加 `_meta["anthropic/alwaysLoad"]: true`（可通过 `ASTROLABE_ALWAYS_LOAD=0` 关闭），从根源消除会话中途 `ToolSearch` 变更 `tools_hash` 导致的全前缀缓存归零；不声明 `tools/list_changed`，并锁定双实例逐字节确定性与纯 Schema 体积门禁。
- `astrolabe setup` 为 `claude-code` 默认写入 `"alwaysLoad": true`（支持 `--no-always-load`），并补齐 `--with-hooks` 幂等合并 `~/.claude/settings.json`（`SessionStart` / `PreToolUse` / `SessionEnd`）。
- 新增 `astrolabe hooks session-start` 静态预热子命令与 `ASTROLABE_HOOK_MODE=soft-first`（默认；另支持 `strict` / `advisory`）：冷态第 1 次温和提醒、第 2 次硬拦截并提示一次性加载全部 7 个工具；热态到达阈值先 `allow` + 温和提醒，持续漂移再硬兜底；不误伤非代码文件读取。
- `go_layout_hint` 增加 200ms 耗时护栏与确定性目录排序，保障 `alwaysLoad` 5 秒初始化窗口；`with_index_barrier` 与休眠唤醒统一使用零 Runtime 标准库 `Condvar`（默认 `ASTROLABE_BUILD_WAIT_MS=2000`，响应 MCP 取消信号），切断首调 `Index is building...` 引发的回退链。

#### Windows 全链路修复与跨进程共享索引
- 补齐 `astrolabe_core::paths` 路径归一化底座（大小写不敏感 `\\?\UNC\`、尾随斜杠、盘符大写、多字节 UTF-8 安全切片、POSIX `///...` 防误判、`command_cwd`、`lexical_normalize` 与 `canonicalize` 回退）。
- 修复 RFC 8089 LSP `file://` URI 编码与反解（彻底消除 `file:////%3F/`），剥离 `rootPath`、`current_dir` 与外部工具参数中的 `\\?\`。
- 新增跨平台 `process::ChildProcessTree`（Win32 Job Object / Unix 进程组）与 `PATHEXT` 命令解析（命中 `tsc.cmd` / `npx.cmd`），修复 `diag_toolchain` 孙进程持管道死锁与诊断路径丢弃；`roots` / `root` / `scan` / `recent_symbol` / `installer` 全量归一化。
- `hooks` 修复 Windows `save_counter` 唯一临时文件与共享冲突退避重试、`USERPROFILE` 优先、`%TEMP%`/`%TMP%` 豁免与反斜杠穿越封堵；新增 Cursor 跨平台共享文件锁探活与 `CURSOR_CONFIG_DIR` / `CURSOR_HOME` 支持。
- 新增 Windows `shared_index`（`127.0.0.1:0` Loopback TCP + 私有目录 Endpoint 文件 + `BCryptGenRandom` 256-bit 恒定时间鉴权 Token + 防符号链接/Reparse Point 校验 + 连接数上限），多子 Agent 共享单份索引与 LSP。

#### 全 Harness Setup 对齐与非默认目录/配置文件支持
- `codebuddy` / `grok` / `kimicode` / `zcode` / `opencode` / `cursor` / `claude-code` 统一对齐绝对二进制路径、跨平台引号转义（含 POSIX 单引号与 Windows `cmd.exe` 元字符）及稳健去重迁移。
- 全客户端自动尊重标准环境变量（`CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`CURSOR_CONFIG_DIR`、`OPENCODE_CONFIG`/`OPENCODE_CONFIG_DIR`/`XDG_CONFIG_HOME`、`VSCODE_USER_DATA_DIR`、`CONTINUE_GLOBAL_DIR` 等），并新增显式 CLI 参数 `--config-dir`、`--mcp-config`、可重复 `--hooks-config` / `--settings` 与防误写/同路径碰撞护栏。

#### 只索引 git 仓库和 `.astrolabe/project.yml` 项目 + `search_code` `include` glob
- 新增 `.astrolabe/project.yml`（兼容 `.serena/project.yml`）项目标记与统一可索引判定（拒绝索引无标记非 git 目录，多项目父目录永不误索引/误唤醒，支持 `ASTROLABE_ALLOW_NON_GIT_ROOT=1` 逃生开关）。
- `search_code` 支持 `include` glob 过滤（#132）。

#### 安装后必须 setup（含 hooks）
```bash
npm i -g @zlnap/astrolabe@0.17.11
astrolabe setup --with-hooks
```
只安装二进制不会配置 MCP 或 hooks；请按客户端要求重新加载已有会话。

### English

#### Fix Prompt Cache collapse (Claude Code `alwaysLoad` + Soft-First Hook + bounded index wait)
- Emit `_meta["anthropic/alwaysLoad"]: true` on all 7 static slimmed tools in `list_tools` (opt-out via `ASTROLABE_ALWAYS_LOAD=0`) so Claude Code loads them upfront without mid-session `ToolSearch` mutating `tools_hash`; never advertise `tools/list_changed`, with byte-level determinism and pure-schema size gates.
- `astrolabe setup` now defaults to `"alwaysLoad": true` for Claude Code (`--no-always-load` to omit) and implements idempotent `--with-hooks` merging for `~/.claude/settings.json` (`SessionStart` / `PreToolUse` / `SessionEnd`).
- Add static `astrolabe hooks session-start` and default `ASTROLABE_HOOK_MODE=soft-first` (`strict` / `advisory` also supported): soft reminder before hard deny in both cold and warm states, atomic 7-tool batch `ToolSearch` hint for deferred environments, and no false positives on non-code reads.
- Cap `go_layout_hint` directory scanning at 200ms with deterministic sorting; unify `with_index_barrier` and hibernation wake on a zero-runtime `Condvar` (`ASTROLABE_BUILD_WAIT_MS=2000`, cancellation-aware) to eliminate spurious `Index is building...` fallbacks.

#### Windows full-stack fixes and shared index
- Harden `astrolabe_core::paths` (case-insensitive `\\?\UNC\`, trailing slashes, uppercase drive letters, multibyte UTF-8 safety, POSIX `///...` handling, `command_cwd`, `lexical_normalize`, and canonical fallback).
- Fix RFC 8089 LSP `file://` URI encoding/decoding (no more `file:////%3F/`), strip `\\?\` from `rootPath`, `current_dir`, and external tool arguments.
- Extract cross-platform `process::ChildProcessTree` (Win32 Job Object / Unix process group) and `PATHEXT` resolution (`tsc.cmd` / `npx.cmd`), fix grandchild pipe-hold deadlocks in `diag_toolchain`, and normalize `roots` / `root` / `scan` / `recent_symbol` / `installer`.
- Harden Windows `hooks` (`save_counter` unique temp file + sharing-violation retry, `USERPROFILE` precedence, `%TEMP%`/`%TMP%` exemption with backslash traversal rejection, cross-platform Cursor shared-lock liveness probe, and `CURSOR_CONFIG_DIR` / `CURSOR_HOME`).
- Enable Windows `shared_index` over `127.0.0.1:0` loopback TCP with private endpoint files, 256-bit `BCryptGenRandom` constant-time auth tokens, symlink/reparse-point rejection, and connection caps.

#### Harness setup alignment & custom config directories/files
- Align `codebuddy`, `grok`, `kimicode`, `zcode`, `opencode`, `cursor`, and `claude-code` to resolved absolute binary paths, cross-platform quoting, and idempotent deduplication.
- Respect standard harness env vars (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `CURSOR_CONFIG_DIR`, `OPENCODE_CONFIG`/`OPENCODE_CONFIG_DIR`/`XDG_CONFIG_HOME`, `VSCODE_USER_DATA_DIR`, `CONTINUE_GLOBAL_DIR`, etc.) and add explicit `--config-dir`, `--mcp-config`, repeatable `--hooks-config` / `--settings` flags with single-client and same-path collision guards.

#### Git-only / `.astrolabe/project.yml` index roots & `search_code` `include` glob
- Refuse non-indexable directories unless marked by `.git` or `.astrolabe/project.yml` (`.serena/project.yml` compatible), keep multi-project parents dormant, and provide `ASTROLABE_ALLOW_NON_GIT_ROOT=1` escape hatch.
- Support `include` glob filtering in `search_code` (#132).

#### Required setup after installation (including hooks)
```bash
npm i -g @zlnap/astrolabe@0.17.11
astrolabe setup --with-hooks
```
Installing the binary alone does not configure MCP or hooks. Reload existing sessions as required by the client.

## [0.17.10] - 2026-11-16

### 中文

本版本相对 v0.17.9 仅包含 #129、#130 与本次版本更新。

#### 文本检索忽略文件过滤
- 文本检索路径集合不再纳入 `.gitignore` / `.ignore`，使搜索结果与宿主 ripgrep 对这些忽略文件的处理一致。索引收录规则未改。

#### Windows 轮询间隔
- Windows 上默认文件监视轮询间隔从 10 秒调整为 2 秒；macOS 及其他平台仍为 10 秒。显式配置的 `WatchConfig::poll_interval` 与既有 duty-cycle 上限不受影响。

#### 安装后必须 setup（含 hooks）
```bash
npm i -g @zlnap/astrolabe@0.17.10
astrolabe setup --with-hooks
```
只安装二进制不会配置 MCP 或 hooks；请按客户端要求重新加载已有会话。

### English

Compared with v0.17.9, this release contains only the changes in #129 and #130 and the version update.

#### Ignore-file filtering in text-only paths
- `text_only_paths` no longer includes `.gitignore` / `.ignore`, so search results agree with host ripgrep's treatment of those ignore files. Index admission rules are unchanged.

#### Windows poll interval
- The default file-watch poll interval on Windows is now 2 seconds instead of 10 seconds; macOS and other platforms remain at 10 seconds. An explicit `WatchConfig::poll_interval` override and the existing duty-cycle clamp are unchanged.

#### Required setup after installation (including hooks)
```bash
npm i -g @zlnap/astrolabe@0.17.10
astrolabe setup --with-hooks
```
Installing the binary alone does not configure MCP or hooks. Reload existing sessions as required by the client.

## [0.17.9] - 2026-11-10

### 中文

#### 内存生命周期与紧凑缓存
- 空闲时分阶段清理派生索引与缓存，再进入索引休眠；请求到来时按需唤醒。修复休眠、并发唤醒和关闭过程中的竞态，避免活动请求被休眠或关闭时发布未完成。
- 引入 mimalloc，并在 Rayon 工作线程上回收空闲堆；结合各平台的页面回收接口。损坏索引备份按隔离时间清理，保留最近的诊断副本。
- 采用紧凑行缓存、序列化解析缓存、名称表与倒排表；搜索、注释过滤和引用扫描借用缓存行，减少重复文本复制，保留末尾空行和裸 CR 的往返语义。

#### Setup、Hook 与原生文件监视器
- 修正 Hook 自探测和 Windows auto 模式探测失败处理；审批须匹配当前配置哈希，清理禁用列表时保留其他条目，迁移 Hook 时保留第三方命令。
- 修复 macOS/Windows 原生 watcher 生命周期：由 NotifyFeed 持有监视器，避免初始化后立即释放并退回 10 秒轮询。三个 watcher/barrier/快速回退回归通过，不靠延长等待时间；新增直接验证原生事件的生命周期测试。

#### 安装后必须 setup（含 hooks）
```bash
npm i -g @zlnap/astrolabe@0.17.9
astrolabe setup --with-hooks
```
只安装二进制不会配置 MCP 或 hooks；请按客户端要求重新加载已有会话。内存和唤醒收益取决于仓库与工作负载，本版不承诺固定内存占用或加速倍数。

### English

#### Memory lifecycle and compact caches
- Evict derived indexes and caches in idle stages before hibernating the primary index; wake on demand. Close hibernation, concurrent-wake, and shutdown races so active requests and index publication are coordinated.
- Adopt mimalloc and collect idle heaps on Rayon workers alongside platform page-reclaim APIs. Prune corrupted-index backups by quarantine time while retaining recent diagnostic copies.
- Compact line/serialized parse caches, name tables, and postings. Borrow cached lines across search, comment filtering, and reference scans; preserve trailing empty lines and bare CR round-trips.

#### Setup, hooks, and native file watching
- Correct hook self-probing and Windows auto detection failure handling. Require current configuration hashes for approval, preserve unrelated disabled entries, and retain third-party hook commands during migration.
- Keep the native watcher owned by NotifyFeed on macOS/Windows instead of dropping it after initialization and falling back to 10-second polling. The three watcher/barrier/quick-revert regressions pass without longer sleeps; add a direct native-event lifetime regression.

#### Required setup after installation (including hooks)
```bash
npm i -g @zlnap/astrolabe@0.17.9
astrolabe setup --with-hooks
```
Installing the binary alone does not configure MCP or hooks. Reload existing sessions as required by the client. Memory and wake-up behavior depend on the repository and workload; no fixed footprint or speedup is promised.

## [0.17.8] - 2026-11-07

### 中文

本版本相对 v0.17.7 仅包含 #125 的会话复现修复与本次版本更新。

#### 路径纠错与子目录索引
- 修复子目录 `index_root` 复用父索引时的纠错建议往返：保持原 `index_root` 重试建议的 `path_filter`，不再出现 `ai-proxy/ai-proxy/...` 或 `src/daemon/src/daemon/...` 的重复前缀失败。建议仅来自所请求目录，不再列出兄弟目录。
- 绝对路径先按所请求目录归一化再折叠到父索引；拒绝目录外路径与 `..` 分量，不通过猜测删除重复前缀，以免破坏合法同名嵌套目录。保留 Windows 相对路径大小写，覆盖盘符、verbatim、UNC 与斜杠写法。
- 工具参数说明、索引复用提示与 FAQ 明确输入基准：`path` / `path_filter` 相对所请求 `index_root`；结果文件路径仍相对响应中标明的活动索引根。

#### Hook 误拦与提示
- 软模式中，明确识别的资源/文档读取，以及 `/tmp`、`/private/tmp`、`/var/tmp` 下显式 `.txt` / `.log` 诊断搜索，不再误计为代码发现调用；这些操作**既不增加也不清零**已有 burst 计数。
- 豁免保持保守：源码搜索/读取、复合命令中的源码操作、未知类型/未支持语言的原有 guard，以及硬文本搜索模式均保持保护。
- 纠正拒绝提示：识别到的 Astrolabe 工具（包括 `search_code`）会清零完整 grep/read/slice burst，无需先做无关的符号查询。

#### 验证与已知限制
- 原生 stdio 回归复现 Go 文件的“错误路径 → 建议 → 相同子根重试”序列；新增路径、Hook 与隔离临时目录测试。Windows 路径仅为模拟回归覆盖，**未进行 Windows 真机验证**。
- 本次未修改 watcher 调度/新鲜度行为；Mac 上已有的三个 watcher/barrier/快速回退测试失败及两个严格 lint 的未使用测试 helper 问题不声称已修复，详见 #125。

#### 安装后必须 setup（含 hooks）
```bash
npm i -g @zlnap/astrolabe@0.17.8
npx -y @zlnap/astrolabe@0.17.8 setup --with-hooks
```
只安装二进制不会配置 MCP 或 hooks；已有会话需由用户自行按客户端要求重新加载配置。

### English

Compared with v0.17.7, this release contains only the session-reproduced fixes in #125 and the version update.

#### Path corrections and subdirectory indexing
- Missing-path suggestions now round-trip with an unchanged subdirectory `index_root` when reusing a parent index, preventing `ai-proxy/ai-proxy/...` and `src/daemon/src/daemon/...` correction loops. Suggestions stay inside the requested directory, excluding siblings.
- Normalize absolute inputs against the requested root before parent-index translation; reject outside-root inputs and `..` components instead of guessing away repeated prefixes in legitimate nested directories. Preserve Windows relative-path case across drive, verbatim, UNC and slash spellings.
- Tool schemas, reuse notes and FAQ clarify that input `path` / `path_filter` remain relative to the requested `index_root`; result file paths remain relative to the active index root reported in the response.

#### Hook false positives and guidance
- In soft mode, recognized resource/document reads and explicit `.txt` / `.log` diagnostics under `/tmp`, `/private/tmp` or `/var/tmp` no longer count as code discovery. They **neither increment nor reset** an existing burst.
- Exemptions remain narrow: source searches/reads, source operations inside compound commands, existing guards for unknown types/unsupported languages, and hard text-search mode remain protected.
- Correct denial guidance: every recognized Astrolabe tool, including `search_code`, resets the full grep/read/slice burst; an unrelated symbolic query is unnecessary.

#### Verification and known limitations
- A native stdio regression reproduces the Go-file miss/suggest/retry sequence with unchanged subroots; path, hook and isolated temporary-repository regressions are included. Windows paths have **simulated regression coverage only, not real-machine verification**.
- Watcher scheduling/freshness is unchanged. This release does not claim to fix the three pre-existing Mac watcher/barrier/quick-revert test failures or the two strict-lint unused test-helper warnings documented in #125.

#### Setup is required after installation (with hooks)
```bash
npm i -g @zlnap/astrolabe@0.17.8
npx -y @zlnap/astrolabe@0.17.8 setup --with-hooks
```
A binary-only installation configures neither MCP nor hooks. Existing sessions must be reloaded by the user as required by their client.

## [0.17.7] - 2026-11-02

自 v0.17.6 以来的 PR：#123（setup 默认短名 allowlist + 迁移旧长名）、#116（Dependabot zip 9.0.4→9.0.5）。完整说明见 GitHub Release。

### 中文

#### 安装 / Setup

- `astrolabe setup` 与 `scripts/setup-cursor-permissions.mjs`：Cursor `mcpAllowlist` **默认只写短名**；重跑时检查并迁移残留旧长名（`resolve_context` 等）为短名。服务端 `TOOL_ALIASES` / `tools/call` 旧名兼容不变。

### English

#### Install / setup

- `astrolabe setup` and `scripts/setup-cursor-permissions.mjs` write **short** Cursor `mcpAllowlist` names by default and migrate leftover legacy long names on re-run. Server `TOOL_ALIASES` / `tools/call` compat is unchanged.

## [0.17.6] - 2026-11-01

自 v0.17.5 以来的 PR：#121（文档：Windows 稳定性着重说明、MCP 短名、安装路径强制 `setup --with-hooks`）。完整说明见 GitHub Release。

### 中文

#### 文档 / 发布说明

1. **Windows 稳定性（着重）**  
   在 README / 安装指南 / FAQ / npm README 中突出 v0.17.4–v0.17.5 真机修复：`\\?\` 路径归一化与 watcher 归属、子目录 `index_root` 复用父 Ready 索引、`path_filter` 反斜杠/绝对路径归一化（#117/#119）。

2. **MCP 工具短名**  
   文档统一以规范短名呈现：`resolve_contx` / `get_diag` / `get_lang` / `find_refs` / `goto_def`（`search_code` / `find_symbol` 不变）；标明旧长名仍为 `tools/call` 别名。

3. **安装后必须 `setup`（含 hooks）**  
   所有 npm / 安装路径写明：只装二进制不会写入 MCP，也没有 Hook；必须执行 `npx -y @zlnap/astrolabe setup --with-hooks`（或 `astrolabe setup --with-hooks`），否则智能体往往不会真正调用这些工具。

#### 前后对比

| 场景 | 0.17.5 文档 | 0.17.6 文档 |
| --- | --- | --- |
| Windows 用户看 README | 仅事实卡提到平台 | 专节强调 #117/#119 稳定性 |
| 工具名 | 仍写旧长名 | 短名 + 别名说明 |
| `npm i -g @zlnap/astrolabe` 之后 | setup 一笔带过 | **必做** `setup --with-hooks` |

### English

#### Docs / release notes

1. **Windows stability (emphasized)**  
   README / install guides / FAQ / npm README now highlight the v0.17.4–v0.17.5 real-machine fixes: `\\?\` path normalize and watcher membership, subdirectory `index_root` reuse of a Ready parent, and `path_filter` backslash/absolute normalize (#117/#119).

2. **MCP short tool names**  
   Docs use canonical short names: `resolve_contx` / `get_diag` / `get_lang` / `find_refs` / `goto_def` (`search_code` / `find_symbol` unchanged); legacy long names remain `tools/call` aliases.

3. **`setup` required after install (with hooks)**  
   Every npm/install path states that a binary-only install writes no MCP config and no hooks; run `npx -y @zlnap/astrolabe setup --with-hooks` (or `astrolabe setup --with-hooks`), or agents often will not actually use the tools.

#### Before / after

| Scenario | 0.17.5 docs | 0.17.6 docs |
| --- | --- | --- |
| Windows users reading README | Platform listed in fact card only | Dedicated section on #117/#119 |
| Tool names | Legacy long names | Short names + aliases |
| After `npm i -g @zlnap/astrolabe` | setup mentioned lightly | **Required** `setup --with-hooks` |

## [0.17.5] - 2026-10-31

自 v0.17.4 以来的 PR：#119（Windows `path_filter` 反斜杠/绝对路径归一化；MCP 工具短名 + 全量旧名别名）。完整说明见 GitHub Release。

### 中文

#### 问题与修复 / 改进

1. **Windows 上 `path_filter` 带反斜杠或绝对路径时匹配失败**  
   索引路径是 `/` 分隔的仓库相对路径，而 Windows 客户端常传 `crates\…`、`.\…` 或 `C:\proj\…`。  
   **修复（#119）**：统一把 `path_filter` 归一化为仓库相对 `/` 路径（含 `\\?\` 绝对路径裁剪）；`search_code` / `find_symbol` / `resolve_context` / 错误提示共用同一套逻辑。

2. **MCP 工具名过长**  
   **改进（#119）**：规范短名 `resolve_contx` / `get_diag` / `get_lang` / `find_refs` / `goto_def`（`search_code` / `find_symbol` 不变）；旧名与 `ast_*` 全量兼容别名。

#### 前后对比

| 场景 | 0.17.4 | 0.17.5 |
| --- | --- | --- |
| `path_filter=crates\foo`（Windows） | 可能零命中 | 归一化为 `crates/foo` 后正常匹配 |
| `path_filter=C:\repo\src`（在 repo 下） | 可能零命中 | 裁成 `src` |
| 调用 `resolve_context` / `find_references` | 仍可用（别名） | 规范名为 `resolve_contx` / `find_refs` |

### English

#### Problems & fixes / improvements

1. **Windows `path_filter` with backslashes or absolute paths failed to match**  
   Index paths are `/`-separated and repo-relative; Windows clients often send `crates\…`, `.\…`, or `C:\proj\…`.  
   **Fix (#119)**: normalize `path_filter` to a repo-relative `/` path (including trimming `\\?\` absolute paths under the root); shared by `search_code` / `find_symbol` / `resolve_context` / error hints.

2. **Long MCP tool names**  
   **Improvement (#119)**: canonical short names `resolve_contx` / `get_diag` / `get_lang` / `find_refs` / `goto_def` (`search_code` / `find_symbol` unchanged); full backwards-compatible aliases for legacy and `ast_*` names.

#### Before / after

| Scenario | 0.17.4 | 0.17.5 |
| --- | --- | --- |
| `path_filter=crates\foo` (Windows) | May zero-hit | Normalized to `crates/foo` |
| `path_filter=C:\repo\src` (under repo) | May zero-hit | Trimmed to `src` |
| Calling `resolve_context` / `find_references` | Still works (alias) | Canonical `resolve_contx` / `find_refs` |

## [0.17.4] - 2026-10-31

自 v0.17.3 以来的 PR：#117（Windows `\\?\\` 路径归一化、watcher 归属、状态文案、子目录 `index_root` 复用父 Ready 会话）。完整说明见 GitHub Release。

### 中文

#### 问题与修复

1. **Windows 上 `canonicalize` 得到 `\\?\\C:\\...`，与普通 `C:\\...` 不一致**  
   watcher 误判路径为 foreign，增量更新退化成轮询；状态 / 错误文案也带着 `\\?\\` 前缀。  
   **修复（#117）**：统一路径归一化（比较与 watcher 成员判断）；展示时去掉 `\\?\\`。

2. **把 `index_root` 设成仓库子目录会另开一套冷索引**  
   父 root 已 Ready 时，子目录仍返回 *Index is building…*，看起来像坏了。  
   **修复（#117）**：子目录 `index_root` 复用已 Ready 的父会话，并带上 path_filter，不再冷建一套。

#### 前后对比

| 场景 | 0.17.3 | 0.17.4 |
| --- | --- | --- |
| Windows `\\?\\` vs `C:\\` 同一路径 | watcher 可能误判 foreign → 轮询 | 归一化后视为同一路径 |
| 状态文案里的 Windows 路径 | 可能带 `\\?\\` | 显示为普通 `C:\\...` |
| 子目录 `index_root`（父 root 已 Ready） | 另开冷索引，短暂 Building | 复用父 Ready + path_filter |

### English

#### Problems & fixes

1. **Windows `canonicalize` yields `\\?\\C:\\...`, which did not match plain `C:\\...`**  
   The watcher could treat the path as foreign and fall back to polling; status / error text also showed the `\\?\\` prefix.  
   **Fix (#117)**: normalize paths for comparison and watcher membership; strip `\\?\\` in display strings.

2. **A subdirectory `index_root` started a separate cold index**  
   Even when the parent root was Ready, a child root returned *Index is building…* and looked broken.  
   **Fix (#117)**: reuse an already-Ready parent session for a subdirectory `index_root`, with a path_filter — no extra cold build.

#### Before / after

| Scenario | 0.17.3 | 0.17.4 |
| --- | --- | --- |
| Windows `\\?\\` vs `C:\\` for the same path | Watcher may treat as foreign → polling | Normalized as the same path |
| Windows paths in status text | May show `\\?\\` | Plain `C:\\...` |
| Subdir `index_root` (parent Ready) | Separate cold index; brief Building | Reuse parent Ready + path_filter |

## [0.17.3] - 2026-10-30

自 v0.17.2 以来的 PR：#113（按 `agent_id` 分片会话去重）、#114（无身份不做 body 去重 + Hooks 注入）。完整说明见 GitHub Release。

### 中文

#### 问题与修复

1. **同一 MCP stdio 上主会话与子 Agent 共用一份 body / search 去重表**  
   一方已拿到定义正文后，另一方只看到 SKIP /「已返回」指针，子 Agent 被饿死。  
   **修复（#113）**：`sent_ranges` / `search_digests` / `call_seq` 按 `agent_id` 分片；`find_symbol` 可传 `dedup=false` 强制全文。

2. **实测 Claude Code 几乎不传 `agent_id` / `_meta`（0/144）**  
   空身份仍落在共享 `""` 分片，仅靠 #113 不够。  
   **修复（#114）**：缺失或空身份时**不做** body / search-digest 去重（始终 FULL）；Claude 系 Hooks 在 PreToolUse 已知 `agent_id` 时经 `updatedInput` 注入；有身份的同一 Agent 仍跳过重复；`dedup=false` 仍强制 FULL。

#### 新增支持

- **未广告参数**：`agent_id` / `agentId` / `agent`；`_meta` 键如 `claudecode/agentId`；`find_symbol` 的 `dedup=false`。
- **Hook**：`ResetSymbolic` / `ResetSlice` PreToolUse 在已知身份时合并注入 `agent_id`。

#### 前后对比

| 场景 | 0.17.2 | 0.17.3 |
| --- | --- | --- |
| 共用 MCP 的主会话 + 子 Agent 取同一符号正文 | 后到者常 SKIP / 指针，子 Agent 饿死 | 按 `agent_id` 分片；无身份则双方都 FULL（#113+#114） |
| 客户端不传 `agent_id` / `_meta` | 落在共享 `""`，跨调用仍去重 | **不做** body/search 去重，始终 FULL |
| 同一已知 `agent_id` 重复请求同一正文 | 去重（SKIP） | 仍去重（SKIP） |
| `find_symbol(dedup=false)` | 无此开关（#113 起才有） | 强制全文，忽略去重表 |

### English

#### Problems & fixes

1. **Parent and subagent siblings sharing one MCP stdio shared one body / search dedup table**  
   After one side received a definition body, the other often saw SKIP / “already returned” pointers — subagents starved.  
   **Fix (#113)**: nest `sent_ranges` / `search_digests` / `call_seq` by `agent_id`; `find_symbol` accepts `dedup=false` for a forced full body.

2. **Claude Code almost never sends `agent_id` / `_meta` (0/144 in the field)**  
   Empty identity still landed on the shared `""` shard, so #113 alone was not enough.  
   **Fix (#114)**: missing/empty identity → **no** body / search-digest dedup (always FULL); Claude-family PreToolUse hooks inject `agent_id` via `updatedInput` when hooks know it; a known agent still skips repeats; `dedup=false` still forces FULL.

#### New support

- **Undocumented params**: `agent_id` / `agentId` / `agent`; `_meta` keys such as `claudecode/agentId`; `find_symbol` `dedup=false`.
- **Hooks**: `ResetSymbolic` / `ResetSlice` PreToolUse merge-inject `agent_id` when identity is known.

#### Before / after

| Scenario | 0.17.2 | 0.17.3 |
| --- | --- | --- |
| Shared-MCP parent + subagent fetching the same symbol body | Later caller often SKIP / pointer; subagent starves | Sharded by `agent_id`; missing identity → both get FULL (#113+#114) |
| Client omits `agent_id` / `_meta` | Shared `""` shard still dedups across calls | **No** body/search dedup; always FULL |
| Same known `agent_id` repeats the same body | Dedup (SKIP) | Still dedup (SKIP) |
| `find_symbol(dedup=false)` | N/A before #113 | Forced full body; ignores dedup tables |

## [0.17.2] - 2026-10-27

### Added

- **Per-call `index_root` on every MCP tool**: optional absolute or cwd-relative directory overrides the startup index root for that call; omitted calls keep the process default. Arbitrary directories are allowed (no TooLarge / MultiProject refuse on the override). Sessions for override roots reuse the multi-project residency / idle-eviction map (`ASTROLABE_RESIDENT_ROOTS`, `ASTROLABE_IDLE_EVICT_SECS`), including roots outside the startup child set. Shared-index leadership stays per-root.

## [0.17.1] - 2026-10-25

自 v0.17.0 以来的 PR：#97–#108（proto 索引、MCP/hook UX、tokio 安全补丁等）。完整说明见 GitHub Release。

### 新增

- **Protobuf（`.proto`）图索引**：tree-sitter-proto 提取 `package` / `message` / `enum` / `service` / `rpc`；`import` 按仓库相对路径解析。无专用 LSP（`get_diagnostics` 等精确工具为图/语法路径）。缓解会话里反复撞「未索引 .proto」的问题。

### Fixed

- **MCP tool descriptions and return text are English-only**: `#[tool]` / schema descriptions, result bodies (headers, empty results, pagination, rename preview, diagnostics, install hints, section labels), hook deny/reminder copy, and server instructions — avoids bilingual ambiguity for agents. `scripts/recall-gate/recall_gate.py` now waits on the English index-building status string.
- **`find_symbol` UX**：拒绝文件系统形态的 query（引导 `path_filter` / `query="*"`+`path_filter`）；拒绝未知 QueryParams（如 `name`）；默认 `include_body=true`，减少整文件 Read。
- **`search_code` 代码片段式 regex**：模型常把函数签名/`()` 当「精确」并设 `regex=true`；检测到该形态后改字面搜索并注明；真正的非法 regex 错误提示改用 `regex=false`。
- **`find_references` 继承会话符号 path**：`find_symbol` / `goto_definition` 后省略 `path` 时复用进程内最近唯一精确命中；多定义时返回排序候选（导出 / 非测试优先）而不盲目猜。
- **`path_filter` 零命中提示可执行**：有过滤范围外命中时给出下一步（放宽/建议 path_filter）；全仓无命中时提示勿再收窄。
- **hooks deny 文案与 Bash rg**：优先指向 `find_symbol` / `resolve_context`（全量计数清零），并说明 `search_code` 只清 `n_slice`；soft 模式将非管道的 shell 文本搜索（`rg`/`grep -rn`/`git grep`）计为 Grep，管道过滤（如 `go test | grep FAIL`）仍 Neutral。
- **`explain_symbol` 调用期兼容别名**：目录仍固定 7 个工具、`tools/list` 不暴露该名；旧客户端（如 Cursor 残留提示）调用时转发到 `find_symbol(include_body=true, substring=false)`，并在结果中注明改用 `find_symbol` / `find_references`。Hook 将 `mcp__astrolabe__explain_symbol` 视为符号工具以清零计数。
- **`get_diagnostics` 区分「未安装 LSP」与「超时」**：缺服务器时明确写 not installed/not configured + 安装提示，并提醒默认不主动起 LSP；`publishDiagnostics` / 请求超时写 timed out after Xs，标明服务器在但未应答，不附安装提示。`server_missing` 对含 `timed out` 的 note 不再推安装。
- **hooks**：任意 Astrolabe MCP 工具（含 `search_code` 等非符号）在 PreToolUse 时全量清零 `n_grep` / `n_read` / `n_non_symbolic` / `n_slice`，并清除 `last_deny_ts` 结束静默窗；重置排在静默窗判定之前，避免 deny 后跟文案调用仍 sticky deny。
- **`astrolabe setup --with-hooks` / Cursor & ZCode**：Cursor 现在会写入 `~/.cursor/hooks.json`（`preToolUse` → `astrolabe hooks remind --client=cursor`，matcher 含 `mcp__astrolabe__.*`；`sessionEnd` cleanup），并强制 MCP `--context=cursor`（修正错配 `claude-code`）。ZCode 会把错误的 `--client=claude-code` remind 替换为 `--client=zcode`，删除 `SessionEnd`，并 scrub 掉挂在 `Stop` 上的 cleanup（避免每轮清零计数）。

### 依赖

- **tokio** 1.53.3（RUSTSEC-2026-0386），解除 cargo-deny 阻断。

## [0.17.0] - 2026-10-23

自 v0.16.0 以来的 PR：#90（npm 改发个人 scope `@zlnap`）、#91（DeepSeek Harness 原生 hook 插件）、#92（`astrolabe setup` 一键探测并合并 MCP）、#93（setup 支持 OpenCode / DSH）、#94（setup 支持 Codebuddy / Grok Build / Kimi Code / ZCode）。本版以 **npm/CLI 安装体验** 为主；Rust 索引与工具行为相对 0.16.0 无功能变更。完整说明见 GitHub Release。

### 新增

- **`astrolabe setup` / `npx -y @zlnap/astrolabe setup`**：探测本机已装客户端，交互多选后**合并**写入 MCP 配置（不清空其它 server）。支持 Claude Code、Cursor、Codex、Windsurf、Cline、Roo、Continue、OpenCode、DeepSeek Harness、Codebuddy、Grok Build、Kimi Code、ZCode。常用参数：`--yes`、`--clients=…`、`--dry-run`、`--native`、`--list`、`--with-hooks`、`--no-cursor-permissions`。
- **`--with-hooks`（可选，效果未做基准）**：OpenCode 写入守卫插件；Codebuddy / Grok / Kimi / ZCode 写入各自 hooks 配方。ZCode：**不写 `SessionEnd`**，也不在 `Stop` 上挂 cleanup。
- **DeepSeek Harness**：vendored `astrolabe-dsh-guard` + `~/.dsh/cordis.patch.yml` 托管块合并（不碰 `orca-managed-dsh-hooks`）；DSH 的 MCP 仍按仓库在 UI 配置。

### 分发

- npm 包发布在个人 scope **`@zlnap/astrolabe`** 与 `@zlnap/<platform>`（npm org `astrolabe-ai` 已被占用，见 #90）。

### 文档

- 安装指南（中/英）与 README 对齐完整 setup 客户端列表与配置路径。

## [0.16.0] - 2026-10-21

自 v0.15.0 以来的 PR：#87（第 7 批，架构盘点后的 14 路改动）、#88（第 8 批：`get_diagnostics` 不启动语言服务、Go 同名消歧不启动 gopls、多会话共用索引）。工具目录仍为 7 个，`tools/list` 紧凑 JSON 3,607 B（Linux 实测；同一方法测 v0.15.0 为 7,356 B）。缓存格式变化，升级后首次启动冷解析一次。完整说明与 A/B 数据见 GitHub Release。

### 行为变化（升级时请留意）

- **解析缓存改为紧凑二进制格式，缓存键不再含 crate 版本**：升级到本版后首次启动会冷解析一次，此后发版不再因版本号让缓存整代作废（提取逻辑变化仍由 `EXTRACTOR_VERSION` + 提取结果指纹测试守卫）。旧格式条目在全量扫描时清掉，清理超过四分之一时压缩 redb 文件。
- **`find_references` 索引优先扩到 TS/TSX 与 Python 顶层符号**：全仓只有一处定义的顶层函数 / 类 / 接口 / 类型（Python 含模块级常量）直接用索引作答，不启动 tsserver / pyright。方法、字段、属性、多处定义的名字与 `dry_run_rename` 仍走语言服务器；JS 仍语言服务器优先。关闭：`ASTROLABE_TS_GRAPH_FIRST=off`、`ASTROLABE_PY_GRAPH_FIRST=off`。
- **Go `goto_definition` 索引优先**：索引能唯一判定时直接作答（0.25–3.4 ms），无解或有歧义才启动 gopls。关闭：`ASTROLABE_DEFINITION_INDEX_FIRST=off`。
- **Go `find_references`**：方法引用按接收者类型过滤（如模板的 `t.Execute` 不再算进来），判定不了的标「未核实」；同名多处定义时按调用方给的 `path` 选定，不再退回 gopls；开头不再写「全仓唯一定义」这类不实措辞。
- **gopls 以 `-remote=auto` 启动**，多个会话共用一个 gopls 守护进程；此时 Astrolabe 设的 gopls 内存上限不再生效。关闭：`ASTROLABE_GOPLS_REMOTE=off`。
- **`find_references` 输出**：结果确实查全时末行写「已全列」；测试命中占多数时加一行非测试调用方汇总。内联所在函数上下文默认关闭（第 8 批复盘：第 7 批 33 次 run 里模型照样在这些命中附近 Read 了 26 次，没省下 Read，却每次 run 多约 1 KB 输出），需要时设 `ASTROLABE_REFS_CONTEXT_HITS=on`（非测试命中不超过 8 处时内联）或一个数字作阈值。
- **`tools/list` 瘦身**：隐藏 16 个从未用过的参数（照常接受；`ASTROLABE_FULL_SCHEMA=1` 全部声明），说明文字去掉互相冲突与「请安装语言服务器」的句子，「末行写已全列时不必复核」放入默认说明。工具定义加说明 8,447 B → 4,740 B（−44%）。
- **语言服务器缺失时**，`find_references` / `goto_definition` 改由索引作答并附一行安装提示，不再只回 Unknown。
- **`get_diagnostics` 默认不再启动语言服务器**（第 8 批）：本会话已有该语言的服务器在跑（或已有共用的 gopls 守护进程）时照旧用它；否则 Go 用 `go vet .`（含测试文件的类型检查与分析器，不链接），编译不过时再用 `go test -c -vet=off -gcflags=-e` 列出全部编译错误；Rust 用 `cargo check --message-format=json`；TS/TSX 用最近的 `tsconfig.json` 跑 `tsc --noEmit`；Python 用 `compile()` 只查语法（不写字节码）；其他语言与工具链缺失 / 超时时只报 tree-sitter 的第一处语法错误（标 syntactic）。输出格式与环境异常检测不变，其他文件的错误在说明行里点名。要语言服务器时传 `lsp=true`（不在 `tools/list` 里声明，结果说明会提示），或设 `ASTROLABE_DIAGNOSTICS=lsp` 恢复旧行为；超时统一可用 `ASTROLABE_DIAG_TIMEOUT_SECS` 调（默认 Go 30 s、Rust 90 s、TS 45 s、Python 10 s）。实测 E1/E2/N7 的 6 个文件（暖缓存）：每次 61–93 ms、`go vet` 峰值 27–52 MiB 且随即退出；gopls 路径首次 1.16–1.42 s、常驻 106–241 MiB，结果一致（均无诊断；注入错误的用例两边都报 2 + 1 条）。
- **同一仓库的多个会话共用一份索引**（第 8 批，「leader 托管、follower 转发」）：持有 `indexer.lock` 的进程同时在用户私有目录（Linux `$XDG_RUNTIME_DIR/astrolabe/`，未设时 `~/.cache/astrolabe/run/`；macOS `~/Library/Caches/astrolabe/`；目录 0700、socket 0600）监听一个 Unix socket。之后在同一根目录启动的会话先握手（协议版本、包版本、`EXTRACTOR_VERSION`、`SCHEMA_VERSION`/`CACHE_FORMAT_VERSION`、完整工具目录哈希、`ASTROLABE_*` 设置哈希、工具链环境哈希（`PATH`、`GOPATH`、`GOROOT`、`GOFLAGS`、`GOWORK`、`CARGO_HOME`、`RUSTUP_TOOLCHAIN`、`VIRTUAL_ENV`、`NODE_PATH`，因为转发的调用拉起的语言服务器和工具链用的是 leader 的环境）、根路径），一致就不建索引、不起 watcher 和语言服务器，把 `tools/call` 与 `resources/read` 转发给 leader；任何一项不一致就照旧自己建索引。只打印一次的图例、覆盖率提示、loop guard、去重表、resource 和 context 决定的输出形状按会话隔离。leader 退出时先关 socket 再放锁，follower 重新抢锁：抢到的从 redb 热加载后接任，其余重连；期间的调用最多排队 3 s，超时就本地自建索引。独立建索引的会话之后拿到锁时（例如不共享的旧进程退出）会开始监听 socket，后来的会话就能共用。leader 超过工具超时 + 30 s 不回话时 follower 放弃它、改为独立。实测（release，暖缓存，查询后静默 7 s）：aiproxy（3.1k 个 Go 文件）3 个会话总 RSS 424 MB → 177 MB（−58%），follower 每个 12 MB、就绪 0.01 s；cargo registry 语料（9.8k 个 Rust 文件，435 万行）1 个会话 1161 MB、3 个会话 3488 MB → 1215 MB（−65%），follower 就绪 1.4–2.2 s → 0.06 s；转发开销约 0.15 ms/次；kill -9 leader 后 follower 下一次调用 0.16 s（aiproxy）/ 1.52 s（大语料）内由新 leader 作答。关闭：`ASTROLABE_SHARED_INDEX=off`。多项目分发模式与 Windows（尚无命名管道传输）始终各自建索引。

### 修复

- **「改了又改回」后旧符号残留**：watcher 记录被查询屏障修复过的路径，重复事件重新标为疑点。旧符号在约 22–42 ms 内消失（此前 15 s 以上仍在）。
- **会话锁中毒不再让进程崩溃**：20 处 `unwrap` 改为自动恢复。
- **增量更新失败不再静默丢弃改动**：记录、重试，仍失败则后台重建，期间结果末尾注明「索引可能过期」。
- **`get_diagnostics` 识别工具链环境异常**：只报「环境异常，诊断不可信」加根因一行，不再输出级联假错误（E2 场景 10 KB → 约 400 B）；真实语法 / 类型错误照常列出。
- **TS/JS 索引引用**补转导出链（barrel）、改名绑定（default import、`require` 改名、`{A as B}`）、TS namespace 成员；裸包名不再按目录后缀误配；对象字面量键 / 类型成员 `name:` 不算引用；JS 成员访问与属性赋值式声明分开处理。
- **Python 索引引用**补字符串类型注解（前向引用）、`__init__` / `__all__` 转导出、`as` 改名、子模块导入；方法 / 属性按接收者类核对。
- **Roslyn 设计时构建不再往用户工程写 `obj/`**：启动 Roslyn（C#/VB）时设 `CustomAfterDirectoryBuildProps`，指向 Astrolabe 写在 `~/.astrolabe/roslyn/<仓库>-<hash>/astrolabe-obj.props` 的属性文件，把 `IntermediateOutputPath` 改到同目录 `obj/<工程名>-<hash>/` 下；`BaseIntermediateOutputPath` / `MSBuildProjectExtensionsPath` 不动，已有的 `project.assets.json` 照常读取。工程自己设了 `IntermediateOutputPath` 时不覆盖；环境里已有的 `CustomAfterDirectoryBuildProps` 仍会被导入。`ASTROLABE_ROSLYN_OBJ_DIR` 可改目录，设为 `off` 恢复写工程内 `obj/`。实测（.NET 10 SDK 小工程，已还原与未还原两种）：工程目录内不再新增或改动任何 `obj/` 文件，`goto_definition` 仍为 Exact。

### 性能

- **单文件增量**：组图并行化、调用边按文件线性归并、产物缓存改为按代淘汰的 HashMap、旧图在后台线程释放。最大语料上 339 ms → 105 ms。
- **索引体积**：c-new 库 67.5 MB → 23.7 MB；热重启 0.64 s → 0.44 s。
- **查询路径**：去掉逐命中全表扫描，`search_code` 整块缓冲区搜索；大仓库上快约 2–6 倍（c-new 字面量 71 → 12 ms，分组 449 → 80 ms），28 个基准查询输出与 0.15.0 逐字节一致。零命中建议的编辑距离不再每字符分配。
- **内存（Linux glibc）**：建完索引及编辑停下 5 秒后 `malloc_trim`，435 万行仓库连改 10 次后 RSS 2,010 MB → 1,372 MB（−32%）。`ASTROLABE_MALLOC_TRIM=0` 关闭；macOS 上无效。
- **gopls 共用**：两个会话 gopls 总 RSS 5.7 GB → 3.0 GB（−47%）。

### 依赖

- `ureq` 2 → 3（语言服务器自动安装的下载器）：去掉 `webpki-roots` 0.26 垫片；`rustls-webpki` 0.103.16、`webpki-roots` 1.0.10，修复 RUSTSEC-2026-0381 / 0382（emSign 失信中间证书）。下载体积上限显式放开（clangd 等压缩包超过 ureq 3 默认的 10 MB）；ureq 3 默认读取 `HTTPS_PROXY` 等代理环境变量。

### 文档

- 撤下第 6 批坏基线下的 TS/Python 召回数字，换成第 7 批重测结果（`docs/find-references-graph-first.md`）。

## [0.15.0] - 2026-10-20

自 v0.14.0 以来的 PR：#84（关闭 Roslyn 自动 NuGet 还原）、#85（第 6 批）。工具目录仍为 7 个，`tools/list` 7,307 B（Linux 实测，上限测试 7,500 B）。完整说明与 A/B 数据见 GitHub Release。

### 行为变化（升级时请留意）

- `EXTRACTOR_VERSION` 5 → 6：升级后首次启动会重新解析一遍。
- `find_references`（Go）改为索引优先：全仓只有一处定义的名字直接用索引作答（同包 + import 了该包的文件，排除注释、字符串和经其他包导入名的选择子），不再启动 gopls；有多处定义的名字和 `dry_run_rename` 仍走语言服务器。TS/JS/Python 仍是语言服务器优先。召回测量见 `docs/find-references-graph-first.md`。
- `find_references` 同时给了 `symbol` 和 `line`/`character` 但对不上时，以 `symbol` 为准（在该行 ±2 行内对齐，找不到就按名字查）；`goto_definition` 同样处理。`path` 缺失、不存在或不含该符号时，索引里只有一个定义文件就自动改用它，多个则列出候选。
- `find_references` 每条命中带源码行、所在函数及行范围、`[声明]`、`[注释]` / `[字符串]`；非测试在前、测试在后，按文件分组；超过 150 处时先给按文件的计数，传 `offset` 再逐条列。
- `find_symbol`：类型排在字段前、精确大小写优先；有精确命中时，只是名字包含查询词的结果折叠成一行计数。Go 隐式实现方给出方法 N/N 计数，测试替身标 `[测试]`，截断页也保留。
- `search_code`：重叠的上下文窗口合并；分组命中首次出现标 `in 函数@起-止`；测试文件每文件最多 2 处；含大写的字面量查询区分大小写；`path_filter` 零命中时报告过滤范围外的命中数。
- 输出里去掉"可能有误报或遗漏""请用锚点核验""需要核验"等措辞；图例/页脚每会话一次。

### 修复

- **三类假语法错误**：TS 调用类型实参里换行的索引签名（`useState<{ id: number\n [key: string]: unknown }>`）、Bash heredoc 正文行以结束符开头、JSX 元素正文裸 `&`。aiproxy、aicon 语料不再报语法错误，`search_code` 不再带语法错误脚注。
- **rust-analyzer 只是 rustup 代理壳时不再报 Ready**：探测时带 `RUSTUP_AUTO_INSTALL=0` 跑一次 `--version`（5 秒超时，缓存 30 秒），失败则标需要安装，并给出 `rustup default stable` / `rustup component add rust-analyzer` 等具体修法。
- `find_references` 空结果提示按语言给出，只有 Kotlin 才提 Kotlin / Android；discovery 已给出安装命令时不再追加通用安装提示。
- **关闭 Roslyn 自动 NuGet 还原**：对 `workspace/configuration` 的 `projects.dotnet_enable_automatic_restore` 回答 `false`（C#/VB），`_roslyn_projectNeedsRestore` 仍空回复、从不还原。serilog 实测：加载后不再出现持续 >100 s 的 "Restore" 进度，就绪 3.8 s；不再往 `obj/` 写 `project.assets.json`、`*.nuget.*`（Roslyn 设计时构建仍会写 `obj/Debug/*`）。

## [0.14.0] - 2026-10-19

自 v0.13.0 以来的 PR：#76、#77（文档与分发）、#78、#79（审计修复两批）、#80（`get_languages` 覆盖重做、`resolve_context` 分页）、#81（第 4 批）、#82（第 5 批）。工具目录仍为 7 个，`tools/list` 7,185 B（Linux 实测，上限测试 7,500 B）。`EXTRACTOR_VERSION` 2 → 5：升级后首次启动会重新解析一遍。完整说明与 A/B 数据见 GitHub Release。

### 行为变化（升级时请留意）

- `find_references` / `goto_definition` 输出坐标改为 1 起始（列按 UTF-16）；入参 `line`/`character` 仍为 0 起始。
- `find_references` 的 `path` 在 schema 中必填；引用为 Unknown 或定义有歧义时不再生成改名预览。
- 7 个工具新增可选 `root`；全部声明 `readOnlyHint=true`（Claude Code 可同一轮并行执行）。
- `search_code`：“N 处命中”改为“N 行命中”；`skip_comments` 默认只跳过注释，字符串内部标 `[字符串]`；`count_only` / `aggregate` 不参与会话去重。
- `resolve_context`：去掉静默截断，改为按相关度分页（新增 `offset`、`path_filter`、`dedup`）。
- `get_languages`：有语法错误的文件留在索引里；超过 10 个时详情写入 `<仓库>/.astrolabe/coverage-report.md`。
- 从超过 2 万文件的仓库子目录启动时只索引该子目录；孤立 `\r` 换行按多行处理；C/C++ `<x.h>` 不再连到同名本地文件。

### 修复（摘要）

- 文件监听与新鲜度：已发送未应用批次、ignore 规则对齐、文本类文件新增后不发布、全量扫描阻塞监听线程、轮询模式频繁触发全量扫描、冷构建不可取消。
- 编码：短 GBK 误判成 EUC-KR；短日文/韩文被强制解成 GB18030（常用字表改为自统计，不含 LGPL/MPL 数据）。
- 解析：C# `#if` 分支与 `#:`、VB `Imports` 头部、C/C++ 宏改写重试、TS 变体修饰符与 `export type *`、serilog `[method]`、JSX 属性裸 `&`；部分解析结果进缓存。
- 遮蔽：Lua/Ruby/PHP/C#/Vue/shell/JS 等注释与字符串（含 Ruby `%` 字面量与 heredoc、PHP heredoc/nowdoc、C# 原始字符串）。
- LSP：进程组/Job Object 清理、stdin 独立写线程、clangd 自动安装不再阻塞、Vue 桥接只启动一次、崩溃后重启并重发、相对路径编译库改写、Roslyn 就绪信号、`staleRequestSupport`。
- 索引：缓存清理、损坏自愈（`index.redb.bad-<时间戳>`）、增量复用 resolver 与 C# 命名空间边、Java/Kotlin 静默截断。

### 新增

- C/C++ `#include` 解析器、PHP composer 解析器、C/C++ 头文件与源文件配对（跳转定义与 `resolve_context`）。
- Go 隐式接口实现关系；`find_symbol` / `find_references` 遇到接口时列出实现方。
- `find_symbol`：`query` 为文件路径（或 `*` + `path_filter`）时返回带行号的大纲；`depth` 展开类型成员；零命中且多子词时按子词兜底排序；新增 `kind=variable`。
- `find_references` 分页（`offset`），`goto_definition` 列出全部声明。
- 死代码清理（`rewrite/`、`churn.rs` 等，去掉 4 个 `oxc_*` 依赖）；`scripts/cjk-freq/gen_cjk_freq.py`。

### 分发与文档（无二进制行为变更）

- **安装修复**：新增 `install.sh`（下载对应平台 Release 归档并校验 sha256，不改 PATH/配置）；README/安装指南删除不存在的 `dist/release-binaries/` 说明，并补 `claude mcp add` 一行命令（已实测语法）。
- **npm 重命名**：未加 scope 的 `astrolabe`、`astrolabe-ai` 均被他人占用，包名改为 `@zlnap/astrolabe` 与 `@zlnap/<platform>`（二进制名仍是 `astrolabe`）；修正 npm 回退下载（原指向错误仓库与 Gitee、归档名缺版本号）；新增手动触发的 npm 发布工作流模板 `docs/distribution/npm-publish.workflow.yml`（未启用：需维护者复制到 `.github/workflows/`；需要 `NPM_TOKEN`（npm 账号 `zlnap`，org `astrolabe-ai` 已被他人占用），**尚未发布**）。
- **README 重写**：英文为主（`README.zh-CN.md` 同步），首屏事实卡、3 步安装、证据与局限、适合/不适合；删除无出处或过期的说法（对 Serena/OpenVisio 的“10 倍/99%”、“不烧一分钱 Token”节、11 MB、190+ 测试等）；防漂移 Hook 不再作为卖点（`docs/HOOKS.md`，注明效果未做基准）；详细内容移到 `docs/`。
- **评测脚本开源**：`bench/`（配对 A/B 脚本、任务定义、含 N5/N8 两种口径的评分器、复现说明；不含密钥/代理地址/私有仓库任务）。
- 新增 `llms.txt`、`docs/FAQ.md`、`docs/distribution/`（渠道提交材料）、`glama.json`、Claude Code 插件市场清单（`.claude-plugin/`、`claude-plugin/`）。

## [0.13.0] - 2026-10-18

基于 v0.12.0 实测分析（模型不信任 `search_code` 结果、反复重查，聚合/批量任务不用 Astrolabe）的收口改进；工具目录仍为 7 个，`tools/list` 约 8 KB 以内。

### 变更

- **`search_code` 收口信号**：注释行标 `[注释]`，声明行标 `[定义]`，其余代码仍 `[使用]`；去掉“文本启发式，需核对”；命中不超过 40 处时 `group` 全部展开；每次结果末尾一行“汇总：N 处命中 / M 个文件，已全部列出（结果完整）”或“未列全（不完整）”并给出续查方式；“另有 N 处”改为明确的“本文件还有 N 处未列出”。
- **`search_code` 计数与排除**：新增 `aggregate=dir|file`、`count_only`、`exclude`（glob 列表，裸名如 `vendor` 也匹配其下所有路径）。
- **`resolve_context`** 结果末尾一行提示下一步该用的工具（按任务措辞选 `find_symbol` / `search_code` / `find_references`）。
- **`find_references` 改名预览**：新增 `dry_run_rename=新名`，输出按文件的逐处替换清单（只读，不写盘；置信度非 exact 时提示核对）。未新增工具。
- **去重指针带摘要**：同一 `search_code` 查询重复时返回首次结果摘要（命中数、文件数、最多命中的文件、首处位置与所在签名），减少换词重查。

### 新增（聚合类任务采用率改进）

- **`aggregate=top`**：按顶层目录汇总；`top`/`dir`/`file` 每行同时给出“N 处 / M 个文件”和总计（含顶层目录数、目录数）。
- **`skip_comments`**：跳过注释（行注释、块注释，Rust 嵌套块注释）与字符串字面量里的命中，识别 Go/Rust/Python/JS/TS/Dart/Java/C 系/Kotlin/C#/Ruby/Shell 等；查询词本身含引号时字符串不跳过；文档类 text-only 命中（md/rst/txt）一并跳过并报告跳过数量。可与 `aggregate`、`exclude`、`count_only` 组合。
- **`exclude`** 支持 `_test.go`、`.min.js` 这类按文件名后缀的写法，以及 `*_test.go`、`vendor`。
- **工具描述首句与服务器 instructions** 改为“统计/计数每个目录有多少处调用”措辞，直指 `aggregate=top|dir|file`。
- **命中多（>40 处）时**结果末尾也给“下一步”提示（统计用 `aggregate`，改名用 `find_references dry_run_rename`）。
- **“已全部列出”可核验**：改为“汇总：23/23 处命中 / M 个文件，无截断”；未列全写“已列 K/N 处，有截断”。
- **分组结果把文档（`docs/`、md/rst/txt）从“生产代码”拆出**，单列“文档”组，命中行标 `[文档]`。

### 依赖与文档

- `zip` 8.6 → 9（修复 RUSTSEC-2026-0367/0368/0369，cargo-deny 门禁）。
- README 工具表改为固定 7 个并更新 `search_code` 说明（#72）。

## [0.12.0] - 2026-10-17

破坏性变更：MCP 工具目录固定为 7 个，删除 15 个入口。完整发版说明与评测数据见 GitHub Release。

### 1、具体是什么问题？如何解决的。

1. **22 个工具的目录体积大、边缘工具几乎无人调用**
   - 解决：目录固定为 7 个：`resolve_context`、`search_code`、`find_symbol`、`find_references`、`goto_definition`、`get_diagnostics`、`get_languages`。删除 `trace_calls`、`get_repo_skeleton`、`get_dependents`、`get_neighborhood`、`get_group_graph`、`get_hotspots`、`get_symbol_info`、`plan_rename`、`apply_rename`、`read_memory`、`write_memory`、`delete_memory`、`list_memories`、`initial_instructions`、`ensure_language_server`，不设兼容层；`excluded_tools` 中已删工具名被忽略。（#70）
2. **`search_code` 命中后模型还要反复 Read**
   - 解决：命中自带上下文（自适应展开函数体）；会话去重指针保留签名；宽查询预览最相关命中；零命中给相近名称。（#66、#67）
3. **谁断言/加载某字面量难以一眼看出；去重计数不准**
   - 解决：`group` 分组并标注角色标签，宽命中自动分组；去重只记真正发出的函数体；下线旧版 read-guard hook。（#68）
4. **模型绕过索引用 grep/rg/Glob 扫盘**
   - 解决：新增 `deny_text_search` 开关（`--deny-text-search`、`ASTROLABE_DENY_TEXT_SEARCH`、context YAML），默认关闭。（#69）

### 2、新增支持

- `search_code` 自带函数体、`group` 分组与角色标签、零命中近似名建议。
- `deny_text_search` 硬拦截开关（按进程配置）。

### 3、前后对比

| 项目 | v0.11.0 | 精简测试版 (c5) | 本版 7 工具 |
|---|---|---|---|
| tools/list 工具数 | 22 | 5 | 7 |
| 目录管理机制 | 动态过滤与全量保留 | `slim_catalog` 裁剪 | 固定 7 个 |

评测（gemini-3.8-flash-high，12 任务 × 3 轮，A/B/C 同时运行，每组 36 次；C 为 #68 的 5 工具精简版）：

| 组别 | 答对数 | 费用中位数 | 费用合计 | 耗时中位数 | Bash grep 调用 | Read 调用 |
|---|---|---|---|---|---|---|
| A 完全不开 | 34/36 | $1.22 | $56.58 | 178s | 272 | 376 |
| B v0.11.0 | 36/36 | $1.20 | $58.26 | 196s | 118 | 347 |
| C 精简版 | 36/36 | $0.99 | $46.82 | 192s | 96 | 305 |

## [0.11.0] - 2026-10-13

### 1、具体是什么问题？如何解决的。

1. **Kotlin 首次查询要等约 20 秒才有回答**
   - 原因：第一次查询要先同步启动 kotlin-lsp（JVM 启动约 5 秒），再等它就绪，最长 15 秒。
   - 解决：kotlin-lsp 改到后台线程启动，查询不再等它；首次等待上限从 15 秒降到 2 秒，可用 `ASTROLABE_KOTLIN_READY_WAIT_MS` 调整。启动和导入期间的查询直接给出 tree-sitter 语法结果，标为 Syntactic，并注明“仍在导入”。（#63）
2. **Kotlin 空结果被标成 Exact；每次重启都要重跑 Gradle 同步**
   - 解决：空结果改为回退到语法结果，不再标 Exact。kotlin-lsp 按仓库缓存系统目录，并复用导出的项目模型；构建文件没变时，重启后约 12 秒就有精确结果。（#62）
3. **Linux 和 macOS 上 Swift/ObjC 的 find_references 返回空**
   - 解决：sourcekit-lsp 开启后台索引；clangd 用合成的编译数据库；仍为空时回退到 tree-sitter，并标明 Syntactic。（#59）
4. **Volar 3.x 下 Vue 没有语言服务结果**
   - 解决：新增 Volar 3.x 桥接，接到 typescript-language-server 加 `@vue/typescript-plugin`；Volar 2.x 继续走 hybridMode=false。另外修正了 typescript@5 的 tsserver 路径。（#61、#58）
5. **zsh 顶层变量被语法错误吞掉；一次定义多个名字的函数定位不准**
   - 解决：从出错节点里恢复文件级变量；多名函数按行分别定位。（#60、#57）
6. **导入解析漏项**
   - Kotlin 多行 `@file` 注解、Shell 的 `\.` source、Ruby `require_relative` 以及 spec/test 加载路径，这些情况的导入之前会漏掉，现已修复。（#55）
7. **客户端断开或收到 SIGTERM 时，语言服务器没有被正常关闭**
   - 原因：Astrolabe 收到断开后 0.03 秒就退出，语言服务器的 `shutdown`/`exit` 根本没发出去，语言服务器只能靠 stdin 断开自己退出，没人看管（gopls 会多活约 3 秒）。原来的 SIGINT 路径还会卡在读 stdin 上。
   - 解决：退出前先把所有语言服务器并行关闭（`shutdown` 最多等 2 秒，再发 `exit`），整个过程最多 12 秒（`ASTROLABE_EXIT_TIMEOUT_MS`）。kotlin-lsp 退出后保存索引需要 4.7–5.8 秒，现在给它 10 秒宽限（`ASTROLABE_KOTLIN_EXIT_GRACE_MS`），其他语言 500 ms。SIGTERM 也走这套流程。（#64）
8. **其他**
   - find_symbol 支持按偏移分页。
   - 无扩展名脚本的 shebang 探测结果会缓存。（#53）
   - Vue 缓存按路径加盐。（#54）

### 2、新增了哪些支持（sql、xml、toml等）？如何支持的

- **8 门新语言的符号索引**：Swift、ObjC、ObjC++、Vue、Kotlin、Bash/Shell（含 zsh、.bats）、Ruby、Lua。
  - 实现：tree-sitter 查询加各语言的解析钩子；查询编译结果按语言缓存，冷索引快 5–20 倍；无扩展名文件用 shebang 识别。
  - ObjC++（.mm）先做掩码改写，再用两套语法分别解析。（#51、#56）
- **这些语言的语言服务器**：sourcekit-lsp、clangd、Volar（2.x/3.x）、kotlin-lsp（另有 kotlin-language-server 作为兜底）。（#58、#59、#61、#62）
- **召回门**：CI 召回门从 7 个语料扩到 15 个，每门新语言再加一个大型真实仓库（ObjC++ 也有一个）：
  - Alamofire、SDWebImage、MMKV、kotlinx.coroutines、rubocop、nvm、lua-language-server、element-plus。
  - 新增的 8 个语料在本机共跑约 23 秒。（#63）

### 3、调整后整体的覆盖和性能情况

| 项目 | 改动前 | 改动后 |
|---|---|---|
| Kotlin 首次启动：首个可用回答（okhttp） | 249 s（v0.10.2）；20.7 s（#62 之后） | **0.2 s**（Syntactic） |
| Kotlin 重启：首个可用回答 | 13.3 s | **0.2 s** |
| Kotlin 重启：首个 Exact | 14.3 s | **10.8 s** |
| Kotlin 首次启动：首个 Exact（含 Gradle 同步） | 343 s（#62 之前）；426 s（#62 之后） | 412–450 s（受 Gradle 同步限制，基本不变） |
| 召回门语料数 | 7 | **15** |
| 客户端断开：go/gin 退出 | 0.03 s（gopls 自己拖到 2.96 s 才退） | **1.07 s**（先关好 gopls，不留残余进程） |
| 客户端断开：okhttp（kotlin-lsp）退出 | 0.03 s（JVM 0.48 s 后才自己退） | **0.51 s**（先关好 kotlin-lsp） |
| 已有语言冷索引：zod / Polly / fmt | 5.28 s / 8.29 s / 1.77 s | **0.76 s / 1.27 s / 0.76 s** |
| Swift 召回（Alamofire / argument-parser） | 0% / 0% | **100% / 100%** |
| ObjC 召回（SDWebImage / AFNetworking） | 1.11% / 0.41% | **100% / 100%** |
| ObjC++ 召回（MMKV） | 2.62% | **100%** |
| Kotlin 召回（kotlinx.coroutines / okhttp） | 0% / 0% | **100% / 100%** |
| Ruby 召回（rubocop / sinatra） | 0% / 0% | **100% / 100%** |
| Shell 召回（nvm / bats-core） | 0% / 0% | **100% / 100%** |
| Lua 召回（lua-language-server / nvim-lspconfig） | 0% / 0% | **100% / 100%** |
| Vue 召回（element-plus / vue-vben-admin） | 94.69% / 90.09% | **99.96% / 99.98%** |
| find_symbol 200 名抽样（全部新语料） | 0–183/200 | **200/200** |
| 冷索引：element-plus / rubocop | 19.3 s / 23.6 s | **1.0 s / 1.8 s** |

### 已知问题
- okhttp 这类“多平台 + Android 库”模块：即使装了 Android SDK，kotlin-lsp 的导入也不会带上 commonJvmAndroid 源码目录，所以这类模块的跳转定义和找引用只能给 Syntactic 结果；悬停仍是 Exact。普通 Android 模块装了 SDK 之后可以拿到源码目录。
- element-plus（Vue）召回率 99.96%：漏掉的 2 条是 `docs/examples/table-v2` 里的局部变量 `i`。

## [0.10.2] - 2026-10-12

### 1、具体是什么问题？如何解决的。

- **Dart 构造函数和多类声明没有被抽取**（#47）。问题：无名构造函数、const / factory / 重定向构造函数没有挂在类名下（provider 漏掉 8 个定义）；字段、顶层变量/常量、枚举值、extension、extension type、typedef、运算符，以及 `class D = B with M;` 都没有被抽取。解决：补充 Dart 的 symbols.scm 查询；构造函数按类名记录（命名构造函数同时按自身名字记录）；运算符命名为 `operator +` 的形式。
- **TS 成员没有被抽取**（#48）。问题：类型别名里的对象成员（`type X = { a: T }`）、enum 成员，以及以字符串/数字命名的方法、字段、接口成员都没有被抽取。解决：补充 typescript 的 symbols.scm 规则，并加入 `ts_inline_object_member` 过滤（断言和参数里的内联匿名类型字面量有意不收录）。
- **search_code 没有分页**（#49）。问题：命中数很多时只能截断（zod 第一页只覆盖 57.9%）。解决：新增 `offset` 参数；截断时正文给出总数、本页范围（“第 X–Y 条，共 N 条”）和 `next_offset`；结构化输出带 total / offset / next_offset；结果顺序稳定（先代码命中，再 `[text-only]` 命中）；loop guard 的签名包含 offset，翻页不会被误拦。

### 2、新增了哪些支持（sql、xml、toml等）？如何支持的

本版本没有新增可搜索的文件类型（sql、xml、toml 等文本文件的搜索已在 v0.10.1 支持），新增的是符号抽取和分页：

- **Dart**（#47，通过 symbols.scm 查询实现）：构造函数挂在类名下，字段、顶层变量/常量、枚举值、extension / extension type、typedef、运算符、mixin application 类（`class D = B with M;`）。
- **TypeScript**（#48，通过 symbols.scm 规则加 `ts_inline_object_member` 过滤实现）：类型别名成员、enum 成员、以字符串/数字命名的成员。
- **search_code 分页**（#49）：通过 `offset` 参数和返回的 `next_offset` 翻页。

### 3、调整后整体的覆盖和性能情况

基线为 v0.10.1。

**全部声明的抽取召回率**

| 仓库 | 声明数 | 调整前 | 调整后 |
|---|---|---|---|
| provider (Dart) | 1,400 | 63.9% | 100% |
| riverpod (Dart) | 30,445 | 69.4% | 100% |
| dart-lang/http (Dart) | 10,099 | 47.2% | 100% |
| zod (TS) | 7,783 | 88.94% | 99.74% |
| trpc (TS) | 10,427 | 68.22% | 99.88% |

**通过 MCP 调用 find_symbol**

| 样本 | 调整前 | 调整后 |
|---|---|---|
| provider 209 个定义 | 96% | 100% |
| zod 抽样 50 个符号（141 处定义） | 119/141 (84%) | 126/141 (89%) |

zod 剩下的 15 处是内联匿名类型成员和基准写法引起的，是有意不收录的。

**TS 分类召回率（zod / trpc）**

| 类别 | 调整前 | 调整后 |
|---|---|---|
| 类型别名成员 | 0.9% / 0% | 100% / 100% |
| enum 成员 | 1% / 0% | 100% / 100% |
| 对象字面量方法（zod） | 73.7% | 100% |

**zod search_code（budget 32000）**

| | 调整前（只有第一页） | 调整后（按 next_offset 翻页） |
|---|---|---|
| 命中覆盖 | 7,459/12,879 (57.9%) | 12,874/12,879 (99.96%) |
| 页数 | 1 | 最多 4 页 |
| loop guard 拦截 | — | 0 次 |

**升级提示**：抽取器版本变了，升级后首次启动会重新解析所有文件。Dart 查询类名时，结果里现在也会有构造函数。

**已知仍存在的问题**：打包产物 `build/index.cjs` 中有 5 行没有搜到（正在排查）；find_symbol 还不支持分页；TS 的 find_references 在测试机上不可用。

## [0.10.1] - 2026-10-12

### 1、具体是什么问题？如何解决的。

- **loop guard 误拦正常重查**（#36）。问题：调大 `budget_tokens` 重试、改代码后复查、“索引构建中”的响应都被算作重复查询而被拦。解决：签名包含全部参数和索引代数（索引变化即重置），只统计成功执行的查询；被拦时返回上一次缓存的结果并标注 `blocked: true`。
- **LSP 文档不同步、结果误标、请求无超时**（#37）。问题：语言服务器一直用首次打开时的内容，收不到后续编辑；服务器自身建索引期间的部分结果被标为 Exact；单次请求没有超时（pyright 卡住超过 120 秒）。解决：每个文档记录版本号和哈希，发送 didChange / didClose / didChangeWatchedFiles；服务器建索引期间降级标注；单次查询 30 秒超时（`ASTROLABE_LSP_QUERY_TIMEOUT`），find_references 超时后回退到文本搜索。
- **find_symbol 排序与匹配问题**（#38）。问题：按路径排序导致真正的定义被截断；`Type.method` / `A::b` / `pkg.Func` 返回 0；`kind` 被忽略；Java/C# 锚点落在 `@注解` 行；path_filter 写错时静默返回 0。解决：按 精确 > 前缀 > 子串 排序；支持 `.` / `::` 分隔，并加入 Go receiver / impl 启发式；遵守 `kind`；锚点落在名字所在行；path_filter 无匹配时报错并给出最接近的路径。工具描述补充 C#/VB。
- **TS `outDir: "."` 排除整个源码树**（#39）。问题：zod 的 332 个文件被排除，却报告 “unindexed: none”。解决：只有当 outDir 是不含源码的独立目录时才排除，被排除的源码会如实报告。
- **索引覆盖遗漏**（#40）。问题：任意深度的 build/target/dist/obj 都被排除；非 UTF-8（GBK/Latin-1）文件被跳过；解析失败或文件过大时无提示；大写扩展名以及 .inl .tpp .cu .cppm .ixx 被忽略；.h 一律按 C 处理；Dart 命名构造函数、Go 局部常量缺失。解决：只在仓库/项目根目录排除构建目录；用 chardetng + encoding_rs 识别编码；给出 “N files not indexed” 提示；扩展名大小写不敏感并新增 C++ 扩展名；.h 按内容识别是否为 C++；补齐上述符号。
- **find_references 锚点错误**（#41）。问题：锚点取第一次文本出现的位置（注释/文档/import），Go 50 个符号中 16 个报错，Rust 返回空结果却标为 Exact（LspPool 32 处引用只找到 1 处）。解决：用 tree-sitter 定位到声明处，合并重载（最多 8 个），支持 line/character 参数，空结果或落在注释上时标为 Unknown，返回结构化的 returned/omitted/truncated。
- **search_code 只搜代码文件、空闲仓库频繁提示索引过期**（#42）。问题：search_code 只搜已索引的代码文件；未改动的仓库也一直提示 “index may be stale”（Linux 监听把 read/close 事件算作变更，导致反复重建，gson 30 秒约 7.4 万个事件）。解决：对所有扫描到的文本文件做 text-only 搜索（见第 2 节），`[text-only]` 命中排在代码命中之后，新增 `case_sensitive` 参数，跳过 lock 文件；丢弃只读类监听事件；barrier 2 秒超时时给出提示。
- **C# 符号抽取遗漏**（#43）。问题：漏掉字段、枚举成员、事件、索引器、运算符、转换运算符、析构函数、委托、嵌套局部函数。解决：补充 symbols.scm 查询和命名规则。
- **升级后沿用旧的符号抽取结果**（#44）。问题：单文件符号缓存只按语言和文件内容做键，升级后仍用旧版抽取结果，#38/#40/#43 的修复对老仓库不生效。解决：缓存键加入抽取器版本和程序版本。
- **测试补充**（#45）：按名字定位的 find_references 在服务器卡住时回退到文本搜索。

### 2、新增了哪些支持（sql、xml、toml等）？如何支持的

- **search_code 支持 text-only 搜索**（#42）：未进入代码索引的文本文件也能被搜到，包括 .md .sql .yaml/.yml .json .xml .toml .ini .cfg .conf .properties .env* .gradle(.kts) .kt Dockerfile Makefile .sh .proto .graphql .csv 以及模板文件等。
  - 实现方式：基于 ripgrep 的 grep-searcher / grep-regex 库，用 rayon 按文件并行搜索。
  - 规则：遵守 .gitignore；单文件上限 1.5MB；含 NUL 字节视为二进制并跳过；跳过 lock 文件（Cargo.lock、package-lock.json 等）；UTF-16 BOM 文件转码，GBK 文件有损解码。
- **其他新增**：非 UTF-8 源码可以建索引（#40）；新增 C++ 扩展名 .inl .tpp .cu .cppm .ixx（#40）；C# 成员类型（#43）；Dart 命名构造函数、Go 局部常量（#40）。

### 3、调整后整体的覆盖和性能情况

基线为 v0.10.0（`7094e4c`），调整后为 main `e53f3e6` 及之后。

**find_symbol 召回率（budget 2500 tokens，%）**

| 仓库 | 调整前 | 调整后 |
|---|---|---|
| Polly (C#) | 99 | 100 |
| astrolabe (Rust) | 100 | 100 |
| cobra (Go) | 96 | 100 |
| express (JS) | 100 | 100 |
| gson (Java) | 98 | 100 |
| provider (Dart) | 96 | 96 |
| requests (Python) | 100 | 100 |
| zod (TS) | 13 | 84 |

**search_code 召回率（budget 32000，%）**

| 仓库 | 调整前 | 调整后 |
|---|---|---|
| astrolabe | 85 | 85 |
| zod（字面） | 10 | 58 |
| zod（regex） | 10 | 97 |
| 其他仓库 | 100 | 100 |

regex 模式其余仓库不变（Go 的 51 是大小写敏感与基线大小写不敏感的口径差异）。zod 静默截断：39 → 1。

**find_references（50 个符号）**

| 仓库 | 调整前 | 调整后 |
|---|---|---|
| cobra (Go) | 34 成功 / 16 报错 | 50 成功 / 0 报错 |
| astrolabe (Rust) | 44 成功 / 6 空结果却标 Exact | 50 成功 / 0 空结果 |
| LspPool 引用数（rg 为 32） | 1 | 30 |

**C# 声明抽取召回率（%）**

| 仓库 | 调整前 | 调整后 |
|---|---|---|
| Polly | 88.3 | 100.0 |
| Newtonsoft.Json | 85.7 | 99.9 |
| Serilog | 84.9 | 99.9 |
| Java gson / jackson-core / spring-petclinic | 100 | 100 |

通过 MCP 调用 find_symbol 的同名冲突样本（Polly、Newtonsoft、gson、jackson-core 各 25 个）：100/100 定义都在结果中。

**未改动仓库的“索引可能过期”提示**

| 仓库 | 调整前 | 调整后 |
|---|---|---|
| gson | 每次查询 123 个疑似变更 | 0 |
| Polly | 约 975 | 0 |
| requests | 反复重建 | 0 |

**性能（text-only 搜索，9,510 个 .md 文件，91MB，8 核，5 次取中位数）**

| 查询 | 调整前 (ms) | 调整后 (ms) |
|---|---|---|
| xyznotfound | 94 | 29 |
| JsonReader | 117 | 36 |
| version | 101 | 29 |
| = | 181 | 149 |
| the | 140 | 91 |

同目录下 rg 命令行耗时 24–46ms。LSP 单次查询超时从 300 秒降到 30 秒。

**升级提示**：由于 #44，升级后首次启动会重新解析所有文件，耗时比平时长。

**已知仍存在的问题**：zod 仍有 22 个定义未召回；Dart provider 召回率 96%；TS 的 find_references 在测试机上为 0%（TS 服务器环境问题）；非常常见的名字会被 budget 截断，请用 path_filter 或调大 budget_tokens。

## [0.10.0] - 2026-10-11

### Added

- **`search_code` / `find_symbol` 服务端防循环守卫。** hook 不统计 Astrolabe 自身工具，曾出现子 Agent 48 分钟内调用 `search_code` 9,055 次、在 109 条查询间轮换的死循环。现在 MCP 服务端按连接记录查询签名（工具 + 查询串 + path_filter + 选项）：同一签名在 10 分钟窗口内执行超过 3 次后不再重新搜索，改为返回“已执行过、请使用先前结果或换方法”的短提示；窗口内搜索总次数超过 300 次时在结果末尾追加循环警告。阈值可用 `ASTROLABE_SEARCH_REPEAT_MAX` / `ASTROLABE_SEARCH_REPEAT_WINDOW_SECS` / `ASTROLABE_SEARCH_RATE_MAX` / `ASTROLABE_SEARCH_RATE_WINDOW_SECS` 调整，`0` 关闭对应检查（#34）。

- **`astrolabe hooks gc` 与 remind 内置过期会话 GC。** 删除 `~/.astrolabe/hook_data/` 下超过 24 小时（`ASTROLABE_HOOK_GC_HOURS` 可调；`0` 关闭 remind 中的机会式 GC）未活动的会话目录（以目录树内文件最新 mtime 判定，当前会话永不删除）。`hooks remind` 借助 `~/.astrolabe/hook_gc.stamp` 节流，每小时至多扫描一次。用于无 `SessionEnd` 事件的宿主（ZCode）与会话异常退出的兜底清理（#31）。

### Fixed

- **ZCode 接入文档纠正**（Refs #30）。ZCode 仅支持 7 个 hook 事件且严格校验，配置 `SessionEnd` 会导致整段 hooks 加载失败；README 与 `docs/CLIENT_ALIGNMENT.md` 改为给出 `~/.zcode/cli/config.json`（Windows `%USERPROFILE%\.zcode\cli\config.json`）的正确结构（`enabled: true` + `events` 包装层，`PreToolUse` 调用 `astrolabe hooks remind --client=zcode`），明确不配 `SessionEnd`、不在 `Stop` 上挂 cleanup，清理交由过期 GC（#31）。

- **冷启动索引竞态导致的偶发测试失败**（#32）。文件监听已启动但首次全量扫描未完成的空档内新建的文件可能永远不进索引（`cold_build_edit_is_visible_at_ready` 偶发失败）；现在先等待首次扫描完成（最多 60 秒）再开始建索引。

### Removed

- **README 友情链接一节**（#33）：移除 linux.do 友情链接（该节仅此一条，标题一并删除）。

## [0.9.0] - 2026-10-08

### Changed

- **防漂移 Hook 切片读从"无限豁免"改为"连续额度制"，deny 文案收紧为直接切换指令。**
  - 带 `limit ≤ ASTROLABE_SLICE_READ_MAX`（默认 200）的 Read 切片读不再零计数完全放行（实测漂移会话出现过 259 次切片读零拦截，计数器被架空），改为连续额度制：连续 10 次（新环境变量 `ASTROLABE_SLICE_READ_THRESHOLD` 可调）**代码文件**切片读且期间无任何 Astrolabe 工具调用即触发新增的 `DenyKind::Slice` 提醒式拦截；非代码文件（未索引语言 / markdown 等）切片保持中立不计数（与全量读口径一致，把它们推向 search_code 没有意义）；任何 Astrolabe 工具调用（含 `search_code` / `get_diagnostics` 等非符号工具，新增 `ToolKind::AstrolabeNonSymbolic` 分类，只清零切片额度、不动 grep/read 计数）都会清零该额度；调用间隔超 2000 秒自动重置；`head -n N` / `tail -n N` / `sed -n 'A,Bp'` 等有界切片 shell 打印保持中立不计数。计数状态新增 `n_slice` / `last_slice_ts` 字段（serde 兼容旧 counter.json）。
  - Grep / Read / Mixed 三类 deny 的 reason 与 additionalContext 删除 "You can continue using ... the counter was reset" 软口径，替换为明确切换指令 "Stop using grep/read for code discovery. Call mcp__astrolabe__search_code or mcp__astrolabe__find_symbol now (read-only, safe)."；共用只读声明同步改为切片额度制准确口径（slice reads 仍可用，连续超阈值触发提醒，未索引语言逃生口保留）。

## [0.8.0] - 2026-10-07

### Added

- **防漂移 Hook 客户端全面扩展（Cursor CLI、Grok Build、Kimi Code、ZCode、OpenCode）。**
  - **Cursor CLI 适配**：新增 `Client::Cursor`（别名 `cursor` / `cursor-agent` / `cursor_agent` / `cursor-cli`），原生输出 Cursor 扁平 deny 格式（`{"permission":"deny","user_message":...,"agent_message":...}`），长引导警告注入 `agent_message` 直达模型；PreToolUse payload 会话识别支持 `conversation_id` / `conversationId` fallback，无缝对接 Cursor 原生 `preToolUse` 事件。
  - **Grok Build 配方与别名**：完善 Grok Build（`xai-org/grok-build`）规范支持（别名 `grok` / `grokbuild` / `grok-build`），输出一等公民扁平格式 `{"decision":"deny","reason":...}`，提供 `~/.grok/hooks/astrolabe.json` 配方、项目级 `/hooks-trust` 授信说明及工具 matcher 双命名建议。
  - **Kimi Code CLI 适配**：新增 `Client::KimiCode`（别名 `kimicode` / `kimi-code` / `kimi_code` / `kimi`），协议与 Claude Code 同构，工具识别覆盖 `Read` / `Grep` / `Bash`，输出三字段 `hookSpecificOutput` 结构化决策。
  - **ZCode 适配**：新增 `Client::ZCode`（别名 `zcode` / `z-code` / `zai`），协议与 Claude Code 同构，输出三字段 `hookSpecificOutput` 结构化决策。
  - **OpenCode 插件桥接**：新增 `Client::OpenCode`（别名 `opencode`），输出扁平 `{"decision":"deny","reason":...}`；提供 `.opencode/plugins/astrolabe-guard.ts` TS 插件模板，通过 `tool.execute.before` 钩子拦截并抛出错误。

## [0.7.0] - 2026-10-07

### Fixed

- **防漂移 Hook 计数按子代理 `agent_id` 分片，修复并发子代理互相清零/消音。**
  - PreToolUse payload 携带 `agent_id` / `agentId`（并发子 Agent 场景才有，主线程不含）时，计数状态落盘到 `~/.astrolabe/hook_data/<session_id>/<agent_id>/counter.json`，各子代理独立计数；此前所有子代理共享同一 counter，任一子代理调用符号工具即全局清零、任一 deny 的静默窗消音全部子代理，3 次阈值在并发下永远无法稳定触发。
  - 分片名不合法（路径穿越、超长、非法字符等）时回退 FNV-1a 64 位哈希分量（`ag-<hex>`），防路径穿越；字段缺失或类型不符时静默回退会话级平面路径，尽力而为不报错。`SessionEnd` 清理仍按会话目录整体递归删除（含子代理分片）。

### Changed

- **deny 后静默窗默认从 120 秒缩短为 15 秒**（`ASTROLABE_DENY_SILENCE_SECS` 可覆盖），降低单一 deny 误消音后续合法排查的时长。

## [0.6.0] - 2026-10-05

### Added

- **C# (.cs), C# script (.csx), Razor and cshtml, and Visual Basic (.vb) syntactic graph.**
  - C# (`.cs`) and C# script (`.csx`).
  - Razor and cshtml: C# extracted from `@code` and `@using`. No Razor language server.
  - Visual Basic (`.vb`).
  - Optional Roslyn via `ASTROLABE_LSP_CSHARP` (`dotnet` plus `Microsoft.CodeAnalysis.LanguageServer.dll`, no auto-download).

### Known Limitations

- Official Roslyn packages do not ship Visual Basic assemblies, so VB go-to-definition was not verified.
- No Windows test environment.

## [0.5.0] - 2026-10-03

### Added

- **Dart（.dart）语言全链路代码图谱与精确语义支持。**
  - **Tree-sitter 语法解析**：集成 `tree-sitter-dart 0.2`（ABI 兼容 host 0.27，141 个真实文件验证 0 ERROR 语法节点）。抽取 class、enum、mixin、function、getter、setter 等核心符号；识别 `_` 前缀私有成员命名约定并准确设置 `is_exported` 状态；完整捕获 `library_import`、`export`、`part` 及 `part of` 导入导出关系。
  - **Pubspec 与依赖解析器（Resolver）**：实现针对 `pubspec.yaml` 的零依赖行级解析（列 0 严格锚定 `name:`，彻底规避依赖块内的嵌套 `name:` 陷阱），建立包名到 `lib/` 源码目录的精确映射；解析 `package:<pkg>/...`、相对路径与 `part` 指令；将 `dart:` SDK 库与外部第三方包识别并返回 `None`（排除于仓库内图谱）；支持包含多个 `pubspec.yaml` 的 monorepo 结构，同名包冲突按路径深度取最浅者；在扫描（scan）、文件监听（watch）与解析器排除（resolver excludes）三层防御式硬排除 `.dart_tool/`。
  - **按需 LSP 与 dart language-server 调度**：接入随 Dart / Flutter SDK 自带的 `dart language-server`（prompt-only 交互提示，无需独立下载分发矩阵）；支持环境变量 `ASTROLABE_LSP_DART` 覆盖可执行文件路径；LSP `initialize` 请求中将 `rootUri` 显式置 `null` 并保留 `workspaceFolders`（规避 oraios/serena#2045 在 monorepo 下触发全盘重复分析与死循环空转）；注入 `initializationOptions` 四大配置项（`onlyAnalyzeProjectsWithOpenFiles: false`, `closingLabels: false`, `outline: false`, `flutterOutline: false`）；挂载 `$/analyzerStatus` 与 `experimental/serverStatus` 就绪通知映射（实测 Dart 3.13 走标准 `$/progress`，映射机制作为老版本 analyzer 兜底）；集成测试完成真实 definition 跳转验证。
  - **重写支持与语法验证**：维护包含 67 个 Dart 关键字的 `DART_KEYWORDS`（字母序 binary_search 快速检索），重命名标识符允许 `$` 符号，开启 rename 后的 verify re-parse 语法校验。
  - **实测性能与准确率**：在真实大型混合仓库 AI-con（Flutter + Go monorepo）中实现仓库内 Dart import 100% 精确解析；204 个 `.dart` 文件、1900 个符号在 885ms 内完成冷索引，峰值内存仅 93MB。

- **显式语言声明与未覆盖诊断机制。**
  - 工具元数据（description）全面声明当前支持的语言清单，帮助宿主客户端与模型在规划阶段明确能力边界。
  - `search_code`、`find_symbol` 零命中以及 `get_dependents` 目标未找到时，主动返回“目标可能属于未支持语言”的显式诊断提示，消除模型误判“代码不存在”的歧义与空转。
  - `get_languages` 扩展输出当前已支持（supported）的语言清单及未索引（unindexed）代码文件统计。

### Changed

- **防漂移 Hook 拦截口径收敛为支持语言集。**
  - PreToolUse Hook 的全量源码文件 Read 拦截依据从 58 种扩展名全集收敛为 Astrolabe 实际支持的 28 项语言扩展名（`SUPPORTED_CODE_EXTENSIONS`），避免对未支持语言（如 `.kt`、`.scala`、`.rb`）的常规阅读产生误拦截；原 58 项 `KNOWN_CODE_EXTENSIONS` 完整保留作为未索引语言的统计分析口径。
  - `grep` 与 `mixed` 的 deny 拦截提示文案中增加“未支持语言例外”说明（若目标文件属于 Astrolabe 未索引语言，grep 为正确工具，可忽略此提醒）。

- **持久化存储向后兼容。**
  - 存储层在枚举末尾追加 `Language::Dart` 映射值（`u8 = 14`），严格保证既有 Redb 索引的向前与向后二进制兼容。旧版本二进制读取包含 Dart 文件的新索引库时，语言标签安全退化为 `None`，文件节点与元数据正常保留。

### Known Limitations

- **调用链分析（trace_calls）暂未开放**：Dart 语法层面的调用边（call edges）在 v1 中返回空结果，计划后续版本支持。
- **构建生成代码未排除**：由 build runner 生成的 `.g.dart`、`.freezed.dart` 等文件当前仍会进入索引，等待后续 glob 排除机制支持。
- **冷启动 Settle 窗口与首查询兜底**：`dart language-server` 冷启动耗时（实测约 3.2s）略超当前统一的 3.0s LSP settle 静默窗口，首次查询由 `didOpen` 触发的优先即时分析机制兜底保障正确性。
- **测试语料特定场景**：在包含多个 example 子项目的复杂语料 `flutter/packages` 中，同名包嵌套场景下的 import 解析率为 99.66%，待后续语料专项跟进。

## [0.4.1] - 2026-10-01

### Fixed

- **`search_code` 遵循调用方预算，消除误卸载与假死截断。**
  - **动态资源阈值（遵循模型意图）**：MCP resource 卸载阈值由写死 4000 改为动态计算 `max(基线4000, 钳制后budget_tokens)`，并增加 128 tokens 的 SLACK 双保险；预先扣除头部开销（35 tokens），彻底根治调用方加大 `budget_tokens`（如 5000）后反而因超过 4000 被降级为 resource 链接的问题。
  - **单行超长安全切片（UTF-8 边界安全）**：单行代码超长（>250 字符，如压缩的 `min.js` / 单行 JSON）时，以匹配项为中心截取前后各约 90 字符的安全窗口，并对匹配段长度进行封顶，避免单个压缩单行吃光几千 token 预算或导致后续匹配被全弃；定位基于原串的 `regex::Match`，杜绝 Unicode 小写变换造成的字节偏移错位 panic。
  - **前瞻匹配摘要**：当工具结果确需转存为 MCP 资源时，在首个文本块中展示前 5 行有界前瞻摘要（≤200 tokens），让模型无需调 `resources/read` 即可获知匹配概貌。
  - **零展示明确诊断**：当 `shown=0 && omitted>0` 时，如实提示首条匹配单项超过预算，指导收紧 `path_filter` 或调整参数。
  - **`trace_calls` 树结构预算防护**：对深层树形调用链渲染增加 `budget_tokens` 截断与省略提示。
  - **环境变量旋钮**：支持通过 `ASTROLABE_RESOURCE_THRESHOLD`（基线覆盖）与 `ASTROLABE_MAX_BUDGET_TOKENS`（硬上限覆盖，默认 32000）按需调整。

### Changed

- **根探测护栏：任何目录启动都不会失控。** cwd 哨兵的判定链改为：向上找 `.git`/`.serena`（优先，嵌套仓不受影响）→ 直接子目录含 `.git` 即进入多项目调度模式 → 非 git 目录按文件数把关（≤20000 索引，超限拒绝启动并给出 `ASTROLABE_ROOT` / cd 指引）。显式指定的根跳过拦截。此前在一个 35 万文件的"项目收纳目录"启动会把整个目录当巨型仓库索引（实测 5 GB 内存 + 持续高 CPU）；该场景现在要么调度、要么拒绝。`ASTROLABE_MAX_ROOT_FILES` 可调。

- **Watcher 改为定向 diff。** 事件先按排除目录前缀过滤（`.astrolabe`/`target`/`node_modules` 等——写自己的缓存不再唤醒自己扫全树）；唤醒后只对事件路径做增量核对（目录事件展开子树），单次变动路径数超 `ASTROLABE_STORM_PATHS`（默认 5000，如 git checkout 大分支）才退回整库核对。安全兜底扫描从固定 600s 改为默认 1800s（`ASTROLABE_SAFETY_SECS`，0 关闭），且仅在事件通道声明不可信（溢出/全脏）时缩短到 60s 快扫；多进程相位 jitter 保留。

- **冷建期间编辑不再丢失。** watcher 注册与基线登记提前到冷建之前，建图期间到达的变更合并后在就绪时一次性增量补账（旧顺序会把这批编辑折进基线，导致新索引"出生即陈旧"）。

### Added

- **多项目目录调度模式。** 父目录含多个 git 子仓时不再建总索引：按工具调用的路径/文本提示路由到具体子仓，用到哪个才为哪个建索引，store 与 leader 锁都落在子仓目录；同时活跃子仓上限 3（`ASTROLABE_RESIDENT_ROOTS`），闲置 300s 自动释放 watcher/锁/语言服务器（`ASTROLABE_IDLE_EVICT_SECS`）；提示歧义时返回子仓清单让模型自选。

- **查询时新鲜度屏障。** 完整性敏感工具与 `apply_rename` 系列在作答前核对索引新鲜度：个别疑点文件当场增量补修（≤`ASTROLABE_BARRIER_MAX`，默认 64）；疑点超限则后台重建并在结果尾部如实标注 staleness；水位过期无疑点时主动请求一次校验。事件漏发不再表现为"静默缺引用"。

- **溢出加固。** watcher 事件通道 1024 → 65536，接收侧合并去重路径而非堆积事件对象；溢出置不信任标志并触发快扫兜底。

- **scan 契约 API 与嗅探缓存。** `path_admission`（单路径 gitignore 链重放，与全量扫描结论一致性有性质测试）、`count_files`（早停计数）、binary 嗅探按 (path, mtime, len) 缓存，权威扫描不再逐文件重读 8KB。

- **README 新规则章节。** 仓库定位判定链、多项目模式玩法、索引新鲜度机制与人话版环境变量速查表（新增 8 个旋钮）全部写入 README 第六节。

## [0.3.0] - 2026-09-29

### Changed

- **MCP 监视重建改为增量应用。** Watcher `ChangeSet` 先按语言过滤（`added`/`modified` 仅保留 `Language::from_path` 可识别的源文件；`removed` 全保留），再合并节流窗口内的全部变更，一次 `IncrementalIndex::apply_changeset`；无 Ready 快照时退回 `IncrementalIndex::build`。失败仍保留旧图。两次重建默认最小间隔 2s（`ASTROLABE_REINDEX_MS`，`0` 关闭等待仍 drain+merge）。The previous full `index_repo` on every save is gone.

- **Leader 门控持久化。** 同仓多进程用 `IndexerLock`（`.astrolabe/indexer.lock`）选举：leader `IndexOptions.persist = true` 写 `index.redb`；follower 纯内存增量、不碰 store。leader 退出后 OS 释放 flock，follower 下个周期 `try_acquire` 可晋升。`try_acquire` 失败记 warn、按 follower 处理。

### Added

- **`.astrolabe` 扫描排除与安全扫描 jitter。** `scan` 硬排除 `.astrolabe/`（避免把解析缓存扫进图）。`WatchConfig::safety_interval` 默认 600s（`Duration::ZERO` 关闭），`safety_jitter` 默认开启，多进程全树安全扫描错峰。

- **`ASTROLABE_PARSE_CACHE_MB`。** 可选，覆盖增量索引内存 LRU（默认 256 MiB），风格对齐 `ASTROLABE_CACHE_MB`。

## [0.2.0] - 2026-09-26

### Added

- **C / C++ tree-sitter + clangd discovery (P0).** `.c`, `.h` map to `Language::C` with `tree-sitter-c`; `.cpp`, `.cc`, `.cxx`, `.hpp`, `.hh` map to `Language::Cpp` with `tree-sitter-cpp`. Embedded symbols, imports, and calls queries. LSP discovery probes `clangd` (`--background-index`) then `ccls`. Include paths capture `#include "..."` and `<...>`. Override via `ASTROLABE_LSP_C` / `ASTROLABE_LSP_CPP`.

- **Apple ObjC / ObjCpp / Swift discovery (P0).** Recognize `.m` (`Language::ObjC`), `.mm` (`Language::ObjCpp`), and `.swift` (`Language::Swift`). Discovery probes `sourcekit-lsp` first (Xcode / Command Line Tools). ObjC / ObjCpp fall back to `clangd` when SourceKit is absent. Override via `ASTROLABE_LSP_SWIFT` / `ASTROLABE_LSP_OBJC` / `ASTROLABE_LSP_OBJCPP`.

- **PHP tree-sitter + LSP discovery (P0).** `.php` maps to `Language::Php` with
  `tree-sitter-php` (`LANGUAGE_PHP`) and embedded symbols/imports/calls queries.
  Discovery prefers `intelephense --stdio` (`npm i -g intelephense`; free tier
  works without a key; premium needs a purchased `INTELEPHENSE_LICENSE_KEY` —
  no pirated keys), then `phpactor language-server` (MIT, PHP 8.1+; composer
  global or phar). Override via `ASTROLABE_LSP_PHP`. Include/require paths
  capture `string_content` for both `string` and `encapsed_string`.

- **Vue SFC indexing + Volar discovery (P0).** `.vue` is a first-class
  `Language::Vue`. Indexing extracts `<script>` / `<script setup>` (JS/TS/TSX)
  into the shared parse pipeline — `tree-sitter-vue` is ABI-incompatible with
  tree-sitter 0.27, so embedding is intentional. LSP discovery probes
  `vue-language-server` (`npm i -g @vue/language-server`, override
  `ASTROLABE_LSP_VUE`). P0 is **single-process Volar only**; Serena-style
  dual-server / `@vue/typescript-plugin` coordination is an explicit follow-up,
  not a silent fallback.

- **Session-gated language-server install UX (MCP).** Precise tools that hit
  `Unavailable` now name the server and tell the model to ask the user, then
  call `ensure_language_server`. Without `confirm_install` the tool returns a
  `needs_install` plan (name, `version_policy=latest`, size if known) and does
  not download; with `confirm_install=true` it calls the core installer trait
  (currently a stub/`TODO` until the artifact installer merges).
  `get_languages` rows include `Ready` / `needs_install` / `AST-only`. L1/L2
  instructions and precise-tool descriptions document the gate.

### Fixed

- **`search_code` 字面/正则与截断声明。** 默认字面搜索（`regex=false`）；`A|B` 等正则语法必须显式 `regex=true`。`query` / `regex` / `path_filter` / `budget_tokens` 补齐 schema 说明。结果正文回显 `mode: literal|regex`，字面模式下 query 含 `|`、`.*`、`\b` 等元字符时给出警告；`search_code` / `find_symbol` 每条结果声明 `shown` / `omitted` / `truncated`（Claude Code 默认丢弃 structuredContent，故写入正文）。不做翻页：需要更多命中时加大 `budget_tokens` 或收紧 `path_filter`。

## [0.1.1] - 2026-09-22

首个 tag release（`v0.1.1`），内容与上方条目相同。

### Added

- **文件级代码图谱。** 扫描 → tree-sitter 解析 → 按构建配置解析 import → 建图。五门语言：Python、Go、Java、Rust、TypeScript/TSX/JavaScript。确定性：无 LLM、无向量；PageRank 固定 40 轮、阻尼 0.85。
- **导入解析（验收契约 100%）。** 分母 3012 条仓库内 import（语法提取口径）。读 `pyproject.toml` / `setup.cfg` / `setup.py`、`go.mod`/`go.work`、Maven/Gradle 源根、Cargo workspace、`tsconfig` `paths` 与 workspace 包。先前方案按条数加权约 15%。
- **符号抽取。** 每语言独立的 tree-sitter query（`symbols` / `imports` / `calls`）。符号召回门槛 ≥90%；README 记录 Python 100.00%、Rust 99.41%、Go 99.29%、Java 96.51%、TypeScript 93.97%。
- **置信度。** 每条边和工具输出携带 `exact | scoped | syntactic | unknown`。import 边为 `scoped`；名字匹配调用边为 `syntactic`。
- **MCP server（stdio）。** 十三个工具（`TOOL_COUNT=13`），以 `resolve_context` 为主入口。图谱层八个：`get_repo_skeleton`、`find_symbol`、`search_code`、`get_dependents`、`trace_calls`、`get_hotspots`、`get_languages`；精确层五个经 `LiveBackend` 按需拉起语言服务器：`find_references`、`goto_definition`、`get_diagnostics`、`plan_rename`、`apply_rename`（gated：仅 `exact`/`scoped` 或 `force=true` 才写盘；写后重解析，失败回滚；不可逆）。协议 `2026-07-28`，兼容无 `initialize` 握手；`tools/list` 带 24 小时 `ttlMs`。每个响应保证 `content[0]` 为非空文本（Cursor 会丢弃纯 `structuredContent`）。
- **解析缓存。** 按 `language` + 内容哈希写入被索引仓库的 `.astrolabe/index.redb`（redb，批次 ≤2048）。未改动文件跳过 tree-sitter。目录自带 `.gitignore`。缓存失败不阻断索引。
- **有界文件缓存。** moka，按字节 weigher + `time_to_idle`（默认 15 分钟）。`ASTROLABE_CACHE_MB` 默认 256，`0` 表示不缓存。
- **文件监视与后台重建。** 原生操作系统事件驱动（`notify`，空闲 0% CPU 占用）唤醒快照 diff，自动降级为 10s 轮询兜底；支持 500ms 防抖合并与重建侧排水，设 `ASTROLABE_WATCH_SECS=0` 可彻底关闭监听，指定 `N` 秒可强制纯轮询模式。重建期间旧索引继续服务；失败保留旧图。
- **资源治理。** 每语言一把 `Parser` 的池；解析预算 5 s 且真正打断；`IndexReport` 列出每一个解析失败和「看起来像仓库内」却未解析的 import。
- **索引性能门禁。** `index_bench` 在独立进程里测 `index_repo`；`scripts/bench.sh --ci` 对照 `crates/astrolabe-core/examples/baselines/*.json`。测量方法见 `docs/PERFORMANCE.md`。
- **发布骨架。** GitHub Release 六目标三元组（`.github/workflows/release.yml`）；npm 平台包布局与 SHA256 自愈回退（尚未推 registry）；`cargo deny` 许可证与 advisory 门禁。双许可 MIT OR Apache-2.0。
- **Phase 2 LSP。** `lsp/` 已实现（discovery、stdio transport、空闲回收池、queries、diagnostics）。MCP 经 `LiveBackend` 暴露 `find_references`、`goto_definition`、`get_diagnostics`、`plan_rename`、gated `apply_rename`。不常驻；缺服务器返回 `confidence: unknown` 与安装提示，不静默降级成名字匹配。

### 有意未做（0.1.0 缺口）

- **无独立确认协议的 rename apply。** `apply_rename` 已 gated（`is_auto_applicable` 或 `force=true`），但仍无 plan-id / 统一用户确认步骤；不可逆，调用方需自知。
- **调用边。** 库默认关闭。开启后边数约 1531 → 98154（64 倍），既漏报也过报。MCP 为 `trace_calls` 打开，并强制 `syntactic`。
- **整图快照持久化。** 只持久化解析结果。`FileId` 随当前文件集稠密分配，不能做跨会话增量的边表主键。
- **crates.io / npm 发布。** 版本号已是 `0.1.0`，尚未发版。

### 测量过、写进代码的限制（不是回归）

- 文件级 import 图对语言服务器召回 100%；名字匹配调用图 TypeScript 66%、Python 18%。因此文件级走图、符号级走 LSP，静态分流。
- 同类工具四次全库引用搜索让 LSP 子进程 186 MB → 719 MB，94% 的增长在宿主外。本项目不常驻语言服务器。
- OpenVisio 静默 `catch` 丢掉约 20% 文件（205/1026）；WASM 解析器泄漏到 5 GB RSS。本项目把这两条当成缺陷，而不是「以后再加日志」。

## [0.1.0] - 2026-09-19

开源初始版本（未单独打 tag；tag 与 `Cargo.toml` 版本必须一致，见 `.github/RELEASING.md`）。
