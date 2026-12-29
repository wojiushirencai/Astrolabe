> **注（v0.12.0）**：本文为历史对齐记录；`plan_rename`、`apply_rename` 等入口已于 v0.12.0 移除，当前 MCP 目录固定 7 个工具。

# 客户端适配对齐：Serena vs Astrolabe

只读对照笔记。反映 **本机磁盘现状**（`crates/astrolabe-mcp/`）。不改 Rust 源码。

## 状态总表

| 项 | 状态 | 落点 |
|---|---|---|
| project root：`.git` 优先，其次 `.astrolabe/project.yml`（兼容 Serena 的 `.serena/project.yml`） | **已落地** | `root.rs`（git 向上 → 子仓 → 项目文件向上；显式路径不 walk） |
| 内置 context YAML | **已落地** | `contexts/{default,claude-code,cursor,codex}.yml`（+ template） |
| `context.rs` / `cli.rs` | **已落地** | `--context` / `ASTROLABE_CONTEXT`；`--help` 列出四名 |
| structured 输出策略 | **已落地** | context 默认 + `ASTROLABE_STRUCTURED` 覆盖；始终非空 `content[0].text` |
| `excluded_tools` → `tools/list` retain | **已落地**（已测） | `server.rs::listed_tools`；内置 yml 均为 `[]` |
| CHANGELOG / ARCHITECTURE Phase 2 | **已更新** | LSP + MCP `find_references` / `get_diagnostics` / `plan_rename`；无 `apply_rename`；`goto_definition` core 有、MCP 未暴露 |
| `openai_tool_compatible` schema sanitize | **已落地** | `openai_schema.rs`；`listed_tools` 在 excluded 之后对 `codex`/`oaicompat*` sanitize |
| 内置 yml 填 `excluded_tools` | **暂空** | 等与客户端重复的文件/shell 工具出现 |
| `astrolabe context list` 子命令 | **未做** | `--help` 已列名；无 list/create/edit |
| README：`--context` / `ASTROLABE_CONTEXT` | **已更新** | 环境变量表有 `ASTROLABE_CONTEXT`；Codex/Claude Code 示例用 `args` + `--context=…`；Cursor 为 `["."]` + 可选 `--context=cursor` |
| MCP `goto_definition` | **未暴露** | core `lsp/queries` 有 |
| `apply_rename` / 安全写入层 | **未做** | 仅 `plan_rename` |
| 用户级 context 目录约定 | **未做** | 已支持路径加载，无 `~/.astrolabe/contexts` |
| 同步回 Mac 主仓 | **待做** | 本 box 改动需另推/同步 |
| prompt / mode / `single_project` | **有意不做** | 薄适配层；[已移除 / 历史归档] 原 `hooks.rs` 防漂移 hook 已移除，详见 [HOOKS.md](HOOKS.md) |
| `codebuddy` 客户端对齐 | **MCP 已支持** | context 走 `default` 温和级；[已移除 / 历史归档] 原 hook 枚举/classify/输出格式已移除 |
| `grok` 客户端对齐 | **MCP 已支持** | context 走 `default` 温和级；[已移除 / 历史归档] 原 hook 枚举/classify/输出格式已移除 |
| `cursor` CLI 客户端对齐 | **MCP 已支持** | context 保持 `cursor`；[已移除 / 历史归档] 原 hook 枚举/原生扁平 deny/`conversation_id` fallback 已移除 |
| `kimicode` 客户端对齐 | **MCP 已支持** | context 走 `default` 温和级；[已移除 / 历史归档] 原 hook 枚举/CC 同构 deny 输出已移除 |
| `zcode` 客户端对齐 | **MCP 已支持** | context 走 `default` 温和级；[已移除 / 历史归档] 原 hook 枚举/CC 同构 deny 输出已移除 |
| `opencode` 客户端对齐 | **MCP 已支持** | context 走 `default` 温和级；[已移除 / 历史归档] 原 hook 枚举/TS 插件桥接拦截已移除 |
| Unattached（按需 `index_root`）模式 | **已落地** | `main.rs` / `server.rs` / `instructions.rs`（GUI 宿主从 `/`、`$HOME` 或非 git 目录启动自动进入按需模式，免启动报错） |
| Client-agnostic `default` L1 + `initialize.clientInfo` 自动识别 | **已落地** | `default` L1 不含 Claude Code 专属 `ToolSearch` 提示；未显式指定 `--context` 时结合 `initialize.clientInfo` 自动匹配宿主 |
| `astrolabe setup` 无损重跑与 GUI 共享 LSP 环境 | **已落地** | `npm/packages/astrolabe/lib/setup/{merge-entry,lsp-env,clients}.js`（13 个可写客户端无损合并；7 个 GUI 宿主共享 LSP `env` 探测） |

## 1. context 列表 + `structured_tool_output`

| | Serena | Astrolabe（现状） |
|---|---|---|
| 形态 | YAML context（+ 独立 mode）；含 prompt、`single_project`、tool overrides | 薄 YAML：`name` / `structured_tool_output` / `excluded_tools` / `notes`；**无** prompt/mode |
| 内置 | 十余个（`desktop-app`、`claude-code`、`codex`、`grok`、`ide`、`oaicompat-agent`…） | 四个：`default`、`claude-code`、`cursor`、`codex`（`crates/astrolabe-mcp/contexts/*.yml` 编译期嵌入） |
| 选择 | `--context`；用户目录可覆盖 | `--context` / `ASTROLABE_CONTEXT`（CLI 优先）；可传自定义 `.yml` 路径 |
| 列表 | `serena context list`（+ create/edit/delete） | **无** list 子命令；`--help` 列四名；另有 `ClientContext::builtin_names()` |
| structured | context 字段，`null`=auto；`claude-code.yml` 显式 `false` | bool/`null`；默认 off；`ASTROLABE_STRUCTURED` 可覆盖 |

**客户端实测硬规则（两边一致）：**

- **Claude Code**：不会解包 `structuredContent`，而是用它**替换** `content[0].text` → 默认关闭 structured；残缺 metadata 会让模型以为索引为空。
- **Cursor**：纯 `structuredContent`、无文本会被静默丢弃 → 必须保证 `content[0]` 非空文本。
- **Astrolabe**：始终先发非空文本（首行 `index_root:`）；`cursor`/`codex` 开 structured 时附带完整 `text`+`root`，禁止只发 stub。

## 2. project-from-cwd 规则

Serena `--project-from-cwd`：从进程 cwd **单次向上**找最近边界——`.serena/project.yml` **或** `.git`（目录或 worktree/submodule 指针）；就近获胜，嵌套 worktree 不被祖先劫持。找不到 → 项目 **inactive**。

Astrolabe（`root.rs`，主标记为 `.astrolabe/project.yml`，`.serena/project.yml` 仅作 Serena 兼容）：

- `.` / 省略 → `resolve_root`，**git 优先**，存**绝对路径**：
  1. 向上找最近的 `.git` → 仓库根（仓库内更近的项目文件不会拆分仓库）；
  2. 否则看 cwd 的直接子目录：恰好 1 个含 `.git` → 该子仓；≥2 个 → 多项目调度（cwd 有项目文件也一样）；
  3. 否则向上找最近的 `.astrolabe/project.yml` 或 `.serena/project.yml`（同一目录两者都有即同一根；该目录自身装着子仓时不采纳）；只有空的 `.astrolabe/` / `.serena/` 不算；
  4. 否则在**非 TTY 的 MCP stdio 启动**下进入 **unattached（按需）模式**（`NotGit` / `TooLarge` 场景，如 GUI 宿主从 `/`、`$HOME` 或非 git 目录启动）：服务端正常启动并暴露全部 7 个工具，调用时传入 `index_root` 即可动态按需索引（最多常驻 3 仓）；交互式终端 TTY 启动仍会拒绝 `NotGit` / `TooLarge` 并以退出码 `2` 退出，显式传不存在路径或非法参数也同样失败。设置 `ASTROLABE_ALLOW_NON_GIT_ROOT=1` 时仍按 cwd 直接索引。
  - 祖先目录（用户主目录或文件数超限）上的标记会被忽略并 warn。
- 显式路径 → 只 canonicalize，**不**向上走（≈ Serena `--project`）；不可索引时改服务子仓，没有子仓则在非 TTY MCP stdio 下进入 unattached 模式（交互式 TTY 以退出码 `2` 拒绝，路径不存在时拒绝启动）。
- 工具调用的 `index_root` 与多项目父目录用同一判定（`is_indexable_root`）：不可索引的 `index_root` 直接报错并列出子仓；父目录休眠。
- **差异**：Serena 就近获胜，`.serena/project.yml` 可压过祖先 `.git`；Astrolabe git 优先。无标记时 Serena 保持 inactive；Astrolabe 走子仓探测，仍无则自动进入 unattached（按需 `index_root`）模式。

## 3. `openai_tool_compatible` / Codex 怪癖

Serena（`mcp.py`）：context ∈ `{chatgpt, codex, oaicompat-agent}` 时 `_sanitize_for_openai_tools`：

- `integer` → `number`（+ `multipleOf: 1`）
- 去掉 union 里的 `null`
- 尽量折叠仅差 integer/number 的 `oneOf`/`anyOf`

另：Codex App **不在项目目录启动**会话（需手动 activate）；Codex CLI 常用 `--project-from-cwd`；另有 hooks（Serena 侧，Astrolabe 无）。

Astrolabe：**已实现**（`openai_schema::sanitize_for_openai_tools`）。`codex`（及 `oaicompat*`）在 `listed_tools` 中、`excluded_tools` retain **之后**重写 `inputSchema`；领域类型（`usize` 等）不变。

## 4. `excluded_tools` 模式

Serena：context / mode / project / global 多层 `ToolInclusionDefinition`。CLI agent context 常排除与客户端重复的文件/shell 工具。

Astrolabe：**解析 + `tools/list` retain 已落地**（`server.rs` 单测 `excluded_tools_are_omitted_from_catalog`）。内置四个 yml 均为 `[]`——图谱工具与客户端内置重叠少，暂时够用。无 mode 层、无 `fixed_tools`。**缺口**是「按客户端填非空列表」，不是 enforcement。

## 5. 异常 / 空结果：Precise·Unknown vs Serena `[]`

| 场景 | Serena | Astrolabe |
|---|---|---|
| 冷 LSP / 缺服务器 / 忙 | 常返回空列表 JSON（`[]`），语义像「零命中」 | `Precise<T>` + `Confidence::Unknown` + 非空 `note` |
| 权威空命中 | 空列表 | `Exact` + 空 `value` 才表示「确实没有」 |
| 索引未就绪 | （依赖 LSP 状态） | 「索引正在构建… confidence: unknown」，**不**伪装成空图 |
| 改名等写操作 | 可直接改 | `plan_rename` 只出计划；低于安全置信度不自动落盘 |

动机：冷 `rust-analyzer` 对 references 回 `[]` 而非错误；当成权威「无引用」会让智能体删活代码。

## 6. 推荐下一步（重写：已完 vs 剩余）

### 已完成（勿再当缺口）

1. ~~`root.rs` 项目标记~~ — `.git` 优先；无 git 时认 `.astrolabe/project.yml`（兼容 Serena 的 `.serena/project.yml`）。
2. ~~内置 context + `context.rs`/`cli.rs`~~ — 四个 yml；`--context` / env；`--help` 列名。
3. ~~structured 策略 + 非空文本~~ — Claude Code 默认关；cursor/codex 开且带完整 payload。
4. ~~`excluded_tools` catalog 过滤~~ — retain 已测；yml 填值另议。
5. ~~CHANGELOG / ARCHITECTURE Phase 2 表述~~ — LSP 三工具接线；明确无 `apply_rename`、MCP 无 `goto_definition`。
6. ~~`openai_tool_compatible` schema sanitize~~ — `openai_schema.rs`；codex/`oaicompat*` 的 `listed_tools`。
7. ~~**Codebuddy / Grok hook 接线**~~ — `[已移除 / 历史归档]` 原 `hooks.rs` 中的 hook client 枚举、classify 与 deny 输出已移除；MCP context 保持走 `default`。

### 仍缺（按优先级）

1. ~~**`openai_tool_compatible` schema sanitize**~~ — 已落地，见「已完成」与 §7。
2. ~~**README 补齐**~~ — 环境变量表已有 `ASTROLABE_CONTEXT`；Codex/Claude Code 用 `args = [".", "--context=…"]`；Cursor `["."]` + 可选 `--context=cursor`。
3. **可选：`astrolabe context list`** — `--help` 已够用时可缓做；用户级 `~/.astrolabe/contexts` 覆盖同理。
4. **按需填 `excluded_tools`** — 仅当增加与客户端重复的文件/shell 类工具时。
5. **MCP `goto_definition`** — core 已有，未暴露为工具。
6. **`apply_rename` / 写后重解析 / 回滚** — Phase 3；无确认步骤前不要挂 apply。
7. **同步回 Mac 主仓** — box 上的 context/root/docs 改动需另推或拷回。

### 勿优先

prompt/mode 系统、hooks、`single_project` 整套——Astrolabe 刻意保持薄适配层。

## 7. Codex / openai_tool_compatible（调查笔记）

2026-09-11：对照 Serena `_sanitize_for_openai_tools`，并对 Astrolabe schemars 1.2 输出做了 dump。**sanitize 已接线**（同日落地）。

### Serena 做什么

- 触发：`context.name ∈ {chatgpt, codex, oaicompat-agent}` → `openai_tool_compatible=True`。
- 递归：`integer`→`number`+`multipleOf:1`；type 数组去 `null`；整型-only enum→number；折叠「类型+null」与 sanitize 后相同的 oneOf/anyOf。
- 回归：openai 兼容 schema 里每个 property 都有 `type`。

### Astrolabe 现行 schema 形状

| 形状 | 出现位置 | Codex/OpenAI 风险 |
|---|---|---|
| `"type": "integer"` + `format: "uint"` + `minimum: 0` | **每个工具**的 `budget_tokens: usize` | **高** |
| `"type": ["string", "null"]` | 若干 `Option<String>` 参数 | **中** |
| `boolean` / `string` / 省略可选 | 多数 | **低** |
| `oneOf` / `anyOf` / 整型 enum | **当前无** | 暂无 |

结论：缺口曾是 **inputSchema 含 `integer` 与 null union**；现已在 `codex`/`oaicompat*` 的 `list_tools` 出口 sanitize（领域 `usize` 等类型未改）。

### 建议实现

1. ~~**优先**：纯函数 `sanitize_for_openai_tools`~~ — `crates/astrolabe-mcp/src/openai_schema.rs`；`ClientContext::openai_tool_compatible`（`codex` / `oaicompat*`）。
2. **不推荐**：把 `budget_tokens` 改成 `f64` 污染类型（仍未改）。
3. ~~**测试**~~ — `openai_schema` 单测 + `codex_list_tools_sanitizes_integer_and_null_unions`。
4. ~~**文档**~~ — `codex.yml` notes 已更新；README 仍可继续补 `--context=codex` 示例。

```text
listed_tools:
  tools = router.list_all()
  filter excluded_tools          # 已落地
  if context.openai_tool_compatible:  # 已落地
      sanitize each input_schema
  sort + return
```

## 8. Codebuddy / Grok 对齐现状（Hook 部分 `[已移除 / 历史归档]`）

- **MCP 协议对齐（现行）**：
  - **Codebuddy**：MCP context 走 `default` 温和级（无额外 schema 修改或工具过滤）。
  - **Grok**：MCP context 走 `default` 温和级。
- **历史 Hook 对齐（`[已移除 / 历史归档]`，见 [HOOKS.md](HOOKS.md)）**：
  - **Codebuddy**：原 hook 层枚举 `Client::Codebuddy`，走与 Claude Code 同构的工具名识别规则（`grep` / `read` / `search_for_pattern` / `read_file` 及 shell 兜底），输出 CC 格式结构化 deny（`hookSpecificOutput`）。
  - **Grok**：原 hook 层枚举 `Client::Grok`（支持 `grokbuild`、`grok-build` 别名），识别 `grep` 与 `read_file` 及 shell 命令，输出扁平 `{"decision":"deny","reason":...}` 格式。

## 9. Cursor CLI / Grok Build / Kimi Code / ZCode / OpenCode 对齐现状（Hook 部分 `[已移除 / 历史归档]`）

- **MCP 协议对齐（现行）**：
  - **Cursor CLI**：MCP 模式可配置 `--context=cursor`（保证 `content[0]` 非空文本）；通用走 `default`。
  - **Grok Build / Kimi Code CLI / ZCode / OpenCode**：MCP context 均走 `default` 温和级。
- **历史 Hook 对齐（`[已移除 / 历史归档]`，见 [HOOKS.md](HOOKS.md)）**：
  - **Cursor CLI**：
    - 枚举：`Client::Cursor`（别名 `cursor` / `cursor-agent` / `cursor_agent` / `cursor-cli`）；
    - 工具分类：识别原生工具名 `Shell`、`Read`、`Write`、`Grep`、`Task` 及通用 shell 命令；
    - 输出格式：输出 Cursor 原生扁平 JSON `{"permission":"deny","user_message":...,"agent_message":...}`，长引导文案进 `agent_message` 直达模型；
    - 会话兼容：原生 hook payload 仅带 `conversation_id`，会话提取逻辑支持 `conversation_id` / `conversationId` fallback；
    - 接线方式：原配置 `~/.cursor/hooks.json` 或项目 `.cursor/hooks.json`，在 `preToolUse` 执行 `astrolabe hooks remind --client=cursor`，在 `sessionEnd` 执行 `astrolabe hooks cleanup`。
  - **Grok Build**：
    - 枚举：`Client::Grok`（别名 `grok` / `grokbuild` / `grok-build`）；
    - 工具分类：snake_case 工具名（`run_terminal_command` / `read_file` / `grep`）与 PascalCase 别名；
    - 输出格式：输出 Grok 一等公民原生扁平 JSON `{"decision":"deny","reason":...}`，退出码 2=阻断、1=放行；
    - 接线方式：原配置 `~/.grok/hooks/astrolabe.json`（全局）或 `.grok/hooks/astrolabe.json`（项目级需 `/hooks-trust` 授信），PreToolUse 执行 `astrolabe hooks remind --client=grok`。
  - **Kimi Code CLI**：
    - 枚举：`Client::KimiCode`（别名 `kimicode` / `kimi-code` / `kimi_code` / `kimi`）；
    - 工具分类：走与 Claude Code 同构的工具名识别规则（覆盖 `Read` / `Grep` / `Bash` 及 shell 命令）；
    - 输出格式：输出与 Claude Code 同构的 `hookSpecificOutput` 结构化决策（三字段）或 exit 2 阻断；
    - 接线方式：原在 `~/.kimi-code/config.toml` 中配置 `[[hooks]]`（示意级，具体键名以官方文档为准），stdin 传入 JSON payload。
  - **ZCode**：
    - 枚举：`Client::ZCode`（别名 `zcode` / `z-code` / `zai`）；
    - 工具分类：走与 Claude Code 同构的工具名识别规则；
    - 输出格式：输出与 Claude Code 同构的 `hookSpecificOutput` 结构化决策；
    - 接线方式：原在 `~/.zcode/cli/config.json`（Windows：`%USERPROFILE%\.zcode\cli\config.json`）的 `hooks` 中配置，结构为 `{"enabled": true, "events": {"PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": "astrolabe hooks remind --client=zcode"}]}]}}`；`enabled: true` 与 `events` 包装层必需；
    - 事件限制：ZCode 仅支持 `SessionStart` / `UserPromptSubmit` / `PreToolUse` / `PermissionRequest` / `PostToolUse` / `PostToolUseFailure` / `Stop`，且严格校验，**不得配置 `SessionEnd`**（会令整段 hooks 加载失败，issue #30）；也**不要**在 `Stop` 上挂 cleanup（每轮触发会清零计数）；
    - 状态清理：原由 `hooks remind` 内置的过期会话 GC（默认 24h，`ASTROLABE_HOOK_GC_HOURS`）兜底，或手动 `astrolabe hooks gc`；
    - 格式核实（ZCode 3.14.1 `Resources/glm/zcode.cjs`）：stdin 含 `session_id` / `hook_event_name` / `tool_name` / `tool_input` / `tool_use_id` / `transcript_path`（及 camelCase 副本）；内置工具 `Read`(`file_path`/`offset`/`limit`) / `Grep` / `Glob` / `Bash`(`command`)，MCP 工具 `mcp__<server>__<tool>`；`hookSpecificOutput.permissionDecision=deny` 与 exit 2 均为拦截；`Stop` 每轮回答结束触发（payload 带 `turnId`、`responseText`），非会话结束。
  - **OpenCode**：
    - 枚举：`Client::OpenCode`（别名 `opencode`）；
    - 工具分类：识别宿主传入的 tool 名称及 shell 命令；
    - 输出格式：输出扁平 `{"decision":"deny","reason":...}` 决策格式；
    - 接线方式：宿主无原生 hooks 命令体系，原在 `.opencode/plugins/astrolabe-guard.ts` 中编写 TS 插件挂载 `tool.execute.before` 钩子，通过 `Bun.spawnSync` 调用 `astrolabe hooks remind --client=opencode`，遇到 `decision === "deny"` 时抛出 `Error(reason)` 实现拦截。

## 10. 全局化加固：Unattached 模式、Client-Agnostic L1 与无损 Setup

- **Unattached（按需）模式**：桌面 IDE / GUI 宿主（如 Cursor、Antigravity、Windsurf、Cline、Roo、Continue、ZCode）在全局配置下常以 `/`、`$HOME` 或非 git 目录作为进程 cwd 以非 TTY MCP stdio 启动服务端。Astrolabe 遇到 `NotGit` / `TooLarge` 启动目录时不再报错退出（交互式终端 TTY 仍以退出码 `2` 拒绝），而是自动进入 **unattached (on-demand) mode**：跳过启动目录索引与 `go_layout_hint`，在 `instructions` 与 `tools/list` 中提示传入 `index_root`（绝对路径指向 git 仓库或含 `.astrolabe/project.yml` 的目录），按需加载并常驻最多 3 个仓库。
- **干净的客户端无关 `default` L1 与 `initialize.clientInfo` 自动识别**：
  - `default` L1 面向通用客户端，不再夹带仅属于 Claude Code 的 `ToolSearch` 延迟加载引导（`ToolSearch` 提示仅在 `claude-code` 上下文输出）。
  - 当启动参数未显式指定 `--context`（或 `ASTROLABE_CONTEXT`）时，服务端在 MCP `initialize` 阶段根据 `initialize.clientInfo` 自动识别宿主客户端（如 Claude Code、Cursor、Codex 等），统一驱动 **L1 instructions、`excluded_tools`、`anthropic/alwaysLoad`、OpenAI schema sanitize 以及 `structured_tool_output`**（并同步透传至 shared-index follower）。
- **`astrolabe setup` 无损重跑（全 13 个可写客户端）**：
  - JSON / JSONC / ZCode 合并统一通过 `merge-entry.js::mergeServerEntry`：重跑时合并 `env`（OpenCode V1/V2 为 `environment`）且**已有用户 env 键始终优先**、不被删除（并自动折叠 Windows `Path`/`PATH` 大小写冲突、防止空 `PATH` 覆盖非空 `PATH`）；保留布尔 `disabled`、OpenCode V1 用户的布尔 `enabled`（如 `enabled: false`）、用户固定的 `cwd`（全局模式未覆盖 `cwd` 时）、超时设置（`timeoutSeconds` / `timeout`）以及所有非 Astrolabe 托管的用户自定义顶层键（如 `autoApprove`、`startupTimeoutSec` 等）。
  - Codex / Grok TOML 合并统一通过 `merge-entry.js::findTomlSection` + `mergeTomlSection`：仅更新 `[mcp_servers.astrolabe]` 内的 `command` 与 `args`（兼容 UTF-8 BOM、缩进表头、表头注释与多行字符串），完整保留该段内的注释、内联 `env = { ... }`、`startup_timeout_sec`、`tool_timeout_sec` 等自定义键，以及 `[mcp_servers.astrolabe.env]` 子表。
- **GUI 宿主共享 LSP 环境探测（7 个 GUI 宿主）**：
  - `CLIENTS` 显式标注 `guiHost`：`cursor`、`antigravity`、`windsurf`、`cline`、`roo`、`continue`、`zcode` 为 `true`；`claude-code`、`codex`、`opencode`、`codebuddy`、`grok`、`kimicode`、`deepseek-harness` 为 `false`。
  - 7 个 GUI 宿主共享 `lsp-env.js`：注入去重补全后的 GUI 安全 `PATH`（补充已存在的常见开发工具目录如 `/opt/homebrew/bin`、`/usr/local/bin`、`~/.cargo/bin`、`~/.local/bin`、`~/go/bin`、`miniconda3/bin`、`anaconda3/bin`、`~/.npm-global/bin`）、`ASTROLABE_LSP_TIMEOUT=300`，以及探测到 `pyright-langserver` 时的 `ASTROLABE_LSP_PYTHON`；CLI 宿主默认保持干净，仅在已有用户 `env`/`environment` 时无损保留。

## 参考路径

- Serena：`src/serena/config/context_mode.py`、`mcp.py`、`cli.py`、`resources/config/contexts/*.yml`
- Astrolabe：`crates/astrolabe-mcp/src/{context,root,cli,server,main,precise_tools}.rs`、`crates/astrolabe-mcp/contexts/*.yml`、`docs/ARCHITECTURE.md`、`CHANGELOG.md`
