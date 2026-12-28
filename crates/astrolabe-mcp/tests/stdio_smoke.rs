use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    time::{Duration, Instant},
};

use astrolabe_mcp::{TOOL_CATALOG_TTL_MS, TOOL_COUNT};
use serde_json::{json, Value};

fn unique_temp_dir() -> PathBuf {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "astrolabe-mcp-stdio-{}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos(),
        id
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    std::fs::write(dir.join("hello.py"), "def greet():\n    return 'hi'\n").unwrap();
    dir.canonicalize().unwrap_or(dir)
}

struct Server {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<std::process::ChildStdout>,
    root: PathBuf,
}

impl Server {
    fn spawn() -> Self {
        Self::spawn_at(unique_temp_dir())
    }

    fn spawn_at(root: PathBuf) -> Self {
        Self::spawn_with_args(root, &["."])
    }

    fn spawn_with_args(root: PathBuf, args: &[&str]) -> Self {
        // Mirror Claude Code's global config: `args: ["."]` plus the client's cwd.
        let mut child = Command::new(env!("CARGO_BIN_EXE_astrolabe"))
            .args(args)
            .current_dir(&root)
            .env("RUST_LOG", "warn")
            .env_remove("ASTROLABE_STRUCTURED")
            .env_remove("ASTROLABE_ROOT")
            .env_remove("ASTROLABE_CONTEXT")
            .env_remove("ASTROLABE_ALWAYS_LOAD")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("start astrolabe MCP server");
        let stdin = child.stdin.take().expect("child stdin");
        let stdout = BufReader::new(child.stdout.take().expect("child stdout"));
        Self {
            child,
            stdin,
            stdout,
            root,
        }
    }

    fn call_get_lang_ready(&mut self, mut id: u64) -> Value {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let resp = self.rpc(
                id,
                "tools/call",
                json!({
                    "name": "get_lang",
                    "arguments": {"budget_tokens": 2500}
                }),
            );
            id += 1;
            assert_eq!(resp.get("error"), None, "tools/call protocol error: {resp}");
            let text = resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap_or_default();
            let still_building = text.contains("Index is building in the background")
                || text.to_lowercase().contains("still building")
                || text.to_lowercase().contains("index is building");
            if !still_building {
                return resp;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for index; last response: {resp}"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn rpc_line(&mut self, line: &str) -> Value {
        writeln!(self.stdin, "{line}").expect("write JSON-RPC request");
        self.stdin.flush().expect("flush JSON-RPC request");
        let mut response = String::new();
        self.stdout
            .read_line(&mut response)
            .expect("read JSON-RPC response");
        assert!(
            !response.trim().is_empty(),
            "server returned no JSON-RPC line for {line}"
        );
        serde_json::from_str(&response).unwrap_or_else(|error| {
            panic!("invalid JSON-RPC response for {line}: {error}; line={response:?}")
        })
    }

    fn rpc(&mut self, id: u64, method: &str, params: Value) -> Value {
        self.rpc_line(
            &json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params,
            })
            .to_string(),
        )
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn assert_tool_catalog(response: &Value) {
    assert_eq!(
        response.get("error"),
        None,
        "unexpected JSON-RPC error: {response}"
    );
    let tools = response["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("tools array missing: {response}"));
    assert_ne!(
        tools.len(),
        0,
        "tools/list must not silently return an empty catalog: {response}"
    );
    assert_eq!(tools.len(), TOOL_COUNT, "unexpected tool count: {response}");
    let mut names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    names.sort_unstable();
    let mut expected = vec![
        "find_refs",
        "find_symbol",
        "get_diag",
        "get_lang",
        "goto_def",
        "resolve_contx",
        "search_code",
    ];
    expected.sort_unstable();
    assert_eq!(names, expected, "tools/list must be exactly the 7 tools");
}

/// SEP-2549 cache hints exist only on protocol 2026-07-28. Since rmcp 3.12
/// (rust-sdk #1470) they are stripped for legacy / unversioned requests,
/// which keeps the pre-2026-07-28 wire shape.
fn assert_cache_hints(response: &Value) {
    assert_eq!(response["result"]["ttlMs"], TOOL_CATALOG_TTL_MS);
    assert_eq!(response["result"]["cacheScope"], "public");
}

fn assert_no_cache_hints(response: &Value) {
    assert!(response["result"].get("ttlMs").is_none(), "{response}");
    assert!(response["result"].get("cacheScope").is_none(), "{response}");
}

#[test]
fn stdio_tools_list_without_initialize_returns_catalog() {
    let mut server = Server::spawn();
    // Bare request: no `initialize`, no `_meta`, no `params`. This is the
    // 2026-07-28 client path that previously produced a silent empty catalog.
    let response = server.rpc_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
    assert_eq!(response["id"], 1);
    assert_tool_catalog(&response);
    assert_no_cache_hints(&response);
}

#[test]
fn stdio_tools_list_with_inline_protocol_meta() {
    let mut server = Server::spawn();
    let response = server.rpc(
        1,
        "tools/list",
        json!({
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                    "name": "astrolabe-smoke-test",
                    "version": "1.0.0"
                },
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }),
    );
    assert_eq!(response["id"], 1);
    assert_tool_catalog(&response);
    assert_cache_hints(&response);
}

#[test]
fn stdio_tools_list_after_legacy_initialize_returns_catalog() {
    let mut server = Server::spawn();
    let init = server.rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "astrolabe-smoke-test", "version": "1.0.0"}
        }),
    );
    assert_eq!(init.get("error"), None, "initialize failed: {init}");
    let response = server.rpc(2, "tools/list", json!({}));
    assert_eq!(response["id"], 2);
    assert_tool_catalog(&response);
    assert_no_cache_hints(&response);
}

#[test]
fn stdio_get_lang_returns_nonempty_text() {
    let mut server = Server::spawn();
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut last;
    let mut id = 1;
    // Ready gate: wait until the index leaves Building (not "text contains python").
    // An empty / non-Python workspace would otherwise spin until the deadline.
    loop {
        last = server.rpc(
            id,
            "tools/call",
            json!({
                "name": "get_lang",
                "arguments": {"budget_tokens": 2500}
            }),
        );
        id += 1;
        assert_eq!(last.get("error"), None, "tools/call protocol error: {last}");
        let text = last["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default();
        assert!(
            !text.trim().is_empty(),
            "content[0].text must be non-empty: {last}"
        );
        assert!(
            !text.contains("not implemented yet"),
            "index path still reports unimplemented: {text}"
        );
        let still_building = text.contains("Index is building in the background")
            || text.to_lowercase().contains("still building")
            || text.to_lowercase().contains("index is building");
        if still_building {
            if Instant::now() >= deadline {
                panic!("timed out waiting for index; last response: {last}");
            }
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }

        // Index is ready (or failed). Assert on the fixture contents.
        assert!(
            text.to_lowercase().contains("python"),
            "expected python language after index ready: {text}"
        );
        assert!(
            text.contains("index_root:"),
            "tool text must declare the absolute index root: {text}"
        );
        // get_lang prints `display_path`, which strips a Windows `\\?\`
        // prefix. `canonicalize()` keeps it, so comparing the raw display
        // string fails on Windows even when the reported root is correct.
        let root = server
            .root
            .canonicalize()
            .unwrap_or_else(|_| server.root.clone());
        let root_disp = astrolabe_core::paths::display_path(&root);
        assert!(
            text.contains(&root_disp),
            "index_root should be the temp project root (unique_temp_dir creates .git): {text}"
        );
        assert!(
            last["result"].get("structuredContent").is_none()
                || last["result"]["structuredContent"].is_null(),
            "default wire format is text-only; leftover metadata hides hits in Claude Code: {last}"
        );
        return;
    }
}

/// Startup failures must reach the client as MCP results, not a bare
/// "connection closed": the handshake and tools/list work, tools/call returns
/// the reason with `isError`, and the process exits non-zero afterwards.
#[test]
fn stdio_startup_failure_is_reported_as_tool_error() {
    let missing = std::env::temp_dir().join("astrolabe-definitely-missing-dir-9f3a");
    let mut child = Command::new(env!("CARGO_BIN_EXE_astrolabe"))
        .arg(&missing)
        .env("RUST_LOG", "warn")
        .env_remove("ASTROLABE_ROOT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("start astrolabe");
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut rpc = |id: u64, method: &str, params: Value| -> Value {
        let line = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut response = String::new();
        stdout.read_line(&mut response).unwrap();
        assert!(!response.trim().is_empty(), "no response to {method}");
        serde_json::from_str(&response).unwrap()
    };
    let init = rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "stdio-smoke", "version": "1.0"}
        }),
    );
    let instructions = init["result"]["instructions"].as_str().unwrap_or("");
    assert!(instructions.contains("failed to start"), "{instructions}");
    assert!(instructions.contains("not a directory"), "{instructions}");
    assert!(!instructions.contains("index_root:"), "{instructions}");
    assert!(!instructions.contains("module root at"), "{instructions}");
    assert!(
        instructions
            .starts_with("Astrolabe failed to start; no index was built:\nnot a directory:"),
        "{instructions}"
    );

    let list = rpc(2, "tools/list", json!({}));
    assert_tool_catalog(&list);
    let call = rpc(
        3,
        "tools/call",
        json!({"name": "search_code", "arguments": {"query": "x"}}),
    );
    assert_eq!(call["result"]["isError"], json!(true), "{call}");
    let text = call["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("not a directory"), "{text}");
    assert!(text.contains("failed to start"), "{text}");
    drop(stdin);
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(1));
}

/// A parent directory holding exactly one git repo serves that repo directly:
/// no `root` argument, no "cannot route" error.
#[test]
fn stdio_single_nested_repo_is_selected_automatically() {
    let parent = unique_temp_dir();
    // `unique_temp_dir` makes `parent` itself a repo; build a clean parent.
    let outer = parent.join("outer");
    let solo = outer.join("solo");
    std::fs::create_dir_all(solo.join(".git")).unwrap();
    std::fs::write(
        solo.join("lib.py"),
        "def only_here_marker():\n    return 1\n",
    )
    .unwrap();
    std::fs::remove_dir_all(parent.join(".git")).unwrap();
    // `outer` has no marker of its own, but `parent/..` might: run from outer
    // with a temp dir that is not inside a repo.
    let mut child = Command::new(env!("CARGO_BIN_EXE_astrolabe"))
        .arg(".")
        .current_dir(&outer)
        .env("RUST_LOG", "warn")
        .env_remove("ASTROLABE_ROOT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("start astrolabe");
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut id = 1;
    let text = loop {
        let line = json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{
            "name":"find_symbol","arguments":{"query":"only_here_marker"}}})
        .to_string();
        id += 1;
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut response = String::new();
        stdout.read_line(&mut response).unwrap();
        let value: Value = serde_json::from_str(&response).unwrap();
        let text = value["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if text.contains("Index is building in the background") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }
        break text;
    };
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&parent);
    assert!(text.contains("only_here_marker"), "{text}");
    assert!(!text.contains("cannot route"), "{text}");
}

/// Reproduce the session failure over the same native stdio entry point used
/// by Claude Code, with a disposable repository rather than a live index DB.
#[test]
fn stdio_subroot_correction_round_trips_with_unchanged_index_root() {
    let root = unique_temp_dir();
    for scope in ["ai-proxy", "src/daemon"] {
        let dir = root.join(scope).join("relay/channel/antigravity");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("claude_request_convert_diff_test.go"),
            "package antigravity\nfunc MarkerGo() {}\n",
        )
        .unwrap();
    }
    let mut server = Server::spawn_at(root);
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut id = 0;
    loop {
        id += 1;
        let response = server.rpc(
            id,
            "tools/call",
            json!({
                "name": "find_symbol", "arguments": {"query": "greet"}
            }),
        );
        let text = response["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default();
        if !text.contains("Index is building") {
            assert!(text.contains("greet"), "{response}");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "index never became ready: {response}"
        );
        std::thread::sleep(Duration::from_millis(25));
    }
    for scope in ["ai-proxy", "src/daemon"] {
        // cwd-relative index_root must retain its original semantics, too.
        id += 1;
        let error = server.rpc(
            id,
            "tools/call",
            json!({
                "name": "search_code", "arguments": {
                    "query": "MarkerGo", "index_root": scope,
                    "path_filter": "antigravity/claude_request_convert_diff_test.go"
                }
            }),
        );
        assert_eq!(error["result"]["isError"], true, "{error}");
        let message = error["result"]["content"][0]["text"].as_str().unwrap();
        let suggested = message
            .split("e.g. \"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        assert_eq!(
            suggested, "relay/channel/antigravity/claude_request_convert_diff_test.go",
            "{message}"
        );
        id += 1;
        let success = server.rpc(
            id,
            "tools/call",
            json!({
                "name": "search_code", "arguments": {
                    "query": "MarkerGo", "index_root": scope, "path_filter": suggested
                }
            }),
        );
        assert_ne!(success["result"]["isError"], true, "{success}");
        let text = success["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("MarkerGo"), "{text}");
        assert!(text.contains(&format!("{scope}/{suggested}")), "{text}");
    }
}

fn spawn_unattached_stdio_case(max_root_files: Option<&str>, create_files: usize) {
    let base = unique_temp_dir();
    let _ = std::fs::remove_dir_all(base.join(".git"));
    let _ = std::fs::remove_file(base.join("hello.py"));
    let startup_cwd = base.join("startup_cwd");
    let repo = base.join("target_repo");
    std::fs::create_dir_all(&startup_cwd).unwrap();
    for i in 0..create_files {
        std::fs::write(startup_cwd.join(format!("f{i}.txt")), "x").unwrap();
    }
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::write(
        repo.join("mod.py"),
        "def unattached_smoke_fn():\n    return 42\n",
    )
    .unwrap();
    let startup_canon = startup_cwd.canonicalize().unwrap_or(startup_cwd.clone());
    let repo_canon = repo.canonicalize().unwrap_or(repo.clone());
    let startup_disp = astrolabe_core::paths::display_path(&startup_canon);
    let repo_disp = astrolabe_core::paths::display_path(&repo_canon);

    let mut cmd = Command::new(env!("CARGO_BIN_EXE_astrolabe"));
    cmd.arg(".")
        .current_dir(&startup_cwd)
        .env("RUST_LOG", "warn")
        .env_remove("ASTROLABE_ROOT")
        .env_remove("ASTROLABE_ALLOW_NON_GIT_ROOT")
        .env_remove("ASTROLABE_STRUCTURED")
        .env_remove("ASTROLABE_CONTEXT")
        .env_remove("ASTROLABE_ALWAYS_LOAD")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(limit) = max_root_files {
        cmd.env("ASTROLABE_MAX_ROOT_FILES", limit);
    } else {
        cmd.env_remove("ASTROLABE_MAX_ROOT_FILES");
    }
    let mut child = cmd.spawn().expect("start astrolabe");
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut rpc = |id: u64, method: &str, params: Value| -> Value {
        let line = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut response = String::new();
        stdout.read_line(&mut response).unwrap();
        assert!(!response.trim().is_empty(), "no response to {method}");
        serde_json::from_str(&response).unwrap()
    };

    let init = rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "stdio-smoke", "version": "1.0"}
        }),
    );
    let instructions = init["result"]["instructions"].as_str().unwrap_or("");
    assert!(
        instructions.contains("unattached (on-demand) mode"),
        "{instructions}"
    );
    assert!(instructions.contains("Pass index_root"), "{instructions}");
    assert!(!instructions.contains("index_root: "), "{instructions}");
    assert!(!instructions.contains("cd into"), "{instructions}");
    if let Some(limit) = max_root_files {
        assert!(
            instructions.contains(&format!("limit {limit}")),
            "{instructions}"
        );
    } else {
        assert!(
            instructions.contains("is not inside a git repository"),
            "{instructions}"
        );
    }

    let list = rpc(2, "tools/list", json!({}));
    assert_tool_catalog(&list);

    let omitted = rpc(
        3,
        "tools/call",
        json!({"name": "get_lang", "arguments": {}}),
    );
    assert_eq!(omitted["result"]["isError"], json!(true), "{omitted}");
    let omitted_text = omitted["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        omitted_text.contains("unattached (on-demand) mode"),
        "{omitted_text}"
    );
    assert!(omitted_text.contains("Pass `index_root`"), "{omitted_text}");
    assert!(!omitted_text.contains("cd into"), "{omitted_text}");
    assert!(
        !omitted_text.starts_with(&format!("index_root: {startup_disp}")),
        "{omitted_text}"
    );

    let repo_arg = repo_canon.to_string_lossy().into_owned();
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut id = 4;
    let lang_text = loop {
        id += 1;
        let resp = rpc(
            id,
            "tools/call",
            json!({"name": "get_lang", "arguments": {"index_root": repo_arg}}),
        );
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        if text.contains("python") && resp["result"]["isError"] != json!(true) {
            break text.to_string();
        }
        assert!(
            Instant::now() < deadline,
            "get_lang with index_root never became ready: {resp}"
        );
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(
        lang_text.starts_with(&format!("index_root: {repo_disp}")),
        "{lang_text}"
    );

    id += 1;
    let search = rpc(
        id,
        "tools/call",
        json!({
            "name": "search_code",
            "arguments": {"query": "unattached_smoke_fn", "index_root": repo_arg}
        }),
    );
    assert_ne!(search["result"]["isError"], json!(true), "{search}");
    let search_text = search["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        search_text.starts_with(&format!("index_root: {repo_disp}")),
        "{search_text}"
    );
    assert!(search_text.contains("mod.py"), "{search_text}");

    id += 1;
    let sym = rpc(
        id,
        "tools/call",
        json!({
            "name": "find_symbol",
            "arguments": {"query": "unattached_smoke_fn", "index_root": repo_arg}
        }),
    );
    assert_ne!(sym["result"]["isError"], json!(true), "{sym}");
    let sym_text = sym["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        sym_text.starts_with(&format!("index_root: {repo_disp}")),
        "{sym_text}"
    );
    assert!(sym_text.contains("unattached_smoke_fn"), "{sym_text}");

    drop(stdin);
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(0));
    let _ = std::fs::remove_dir_all(&base);
}

/// A non-git cwd (e.g. GUI clients launched from an unmarked directory) starts
/// in unattached on-demand mode instead of locking out every tool call.
#[test]
fn stdio_not_git_cwd_starts_unattached_and_serves_index_root() {
    spawn_unattached_stdio_case(None, 0);
}

/// An oversized unmarked cwd (like `/` in GUI clients) starts in unattached
/// on-demand mode instead of locking out explicit `index_root` tool calls.
#[test]
fn stdio_too_large_cwd_starts_unattached_and_serves_index_root() {
    spawn_unattached_stdio_case(Some("2"), 4);
}

fn json_has_type_integer(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            match map.get("type") {
                Some(Value::String(t)) if t == "integer" => return true,
                Some(Value::Array(arr)) if arr.iter().any(|v| v.as_str() == Some("integer")) => {
                    return true;
                }
                _ => {}
            }
            map.values().any(json_has_type_integer)
        }
        Value::Array(items) => items.iter().any(json_has_type_integer),
        _ => false,
    }
}

/// Spawning `astrolabe .` without `--context` auto-detects known MCP clients
/// from `initialize.params.clientInfo.name` while keeping unknown clients on
/// the clean `default` profile.
#[test]
fn stdio_initialize_client_info_auto_detects_context() {
    struct Case {
        client_name: &'static str,
        expect_toolsearch: bool,
        expect_cursor_prefix: bool,
        expect_always_load: bool,
        expect_openai_sanitized: bool,
        expect_structured: bool,
    }
    let cases = [
        Case {
            client_name: "cursor-vscode",
            expect_toolsearch: false,
            expect_cursor_prefix: true,
            expect_always_load: false,
            expect_openai_sanitized: false,
            expect_structured: true,
        },
        Case {
            client_name: "cursor-agent",
            expect_toolsearch: false,
            expect_cursor_prefix: true,
            expect_always_load: false,
            expect_openai_sanitized: false,
            expect_structured: true,
        },
        Case {
            client_name: "codex-mcp-client",
            expect_toolsearch: false,
            expect_cursor_prefix: false,
            expect_always_load: false,
            expect_openai_sanitized: true,
            expect_structured: true,
        },
        Case {
            client_name: "claude-code",
            expect_toolsearch: true,
            expect_cursor_prefix: false,
            expect_always_load: true,
            expect_openai_sanitized: false,
            expect_structured: false,
        },
        Case {
            client_name: "antigravity",
            expect_toolsearch: false,
            expect_cursor_prefix: false,
            expect_always_load: false,
            expect_openai_sanitized: false,
            expect_structured: false,
        },
    ];

    for case in cases {
        let client_name = case.client_name;
        let mut server = Server::spawn();
        let init = server.rpc(
            1,
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": client_name, "version": "1.0.0"}
            }),
        );
        assert_eq!(
            init.get("error"),
            None,
            "{client_name}: initialize failed: {init}"
        );
        let instructions = init["result"]["instructions"].as_str().unwrap_or_default();
        assert_eq!(
            instructions.contains("ToolSearch"),
            case.expect_toolsearch,
            "{client_name}: ToolSearch mismatch in instructions: {instructions}"
        );
        assert_eq!(
            instructions.contains("mcp__astrolabe__"),
            case.expect_toolsearch,
            "{client_name}: mcp__astrolabe__ mismatch in instructions: {instructions}"
        );
        assert_eq!(
            instructions.contains("astrolabe-find_symbol"),
            case.expect_cursor_prefix,
            "{client_name}: cursor prefix mismatch in instructions: {instructions}"
        );

        let list = server.rpc(2, "tools/list", json!({}));
        assert_tool_catalog(&list);
        let tools = list["result"]["tools"].as_array().unwrap();
        for tool in tools {
            let always_load = tool
                .get("_meta")
                .and_then(|m| m.get("anthropic/alwaysLoad"))
                .and_then(Value::as_bool);
            if case.expect_always_load {
                assert_eq!(
                    always_load,
                    Some(true),
                    "{client_name}: {} missing _meta[\"anthropic/alwaysLoad\"] == true: {tool}",
                    tool["name"]
                );
            } else {
                assert!(
                    always_load.is_none(),
                    "{client_name}: {} must omit _meta[\"anthropic/alwaysLoad\"]: {tool}",
                    tool["name"]
                );
            }
        }
        let has_integer = json_has_type_integer(&list["result"]["tools"]);
        if case.expect_openai_sanitized {
            assert!(
                !has_integer,
                "{client_name}: OpenAI-sanitized tools/list must not contain \"integer\": {list}"
            );
        } else {
            assert!(
                has_integer,
                "{client_name}: non-OpenAI tools/list should retain integer parameter types: {list}"
            );
        }

        let call = server.call_get_lang_ready(3);
        let structured = call["result"].get("structuredContent");
        if case.expect_structured {
            let obj = structured
                .and_then(Value::as_object)
                .unwrap_or_else(|| panic!("{client_name}: expected structuredContent: {call}"));
            assert!(obj.get("root").is_some(), "{client_name}: {call}");
            assert!(
                obj.get("text").and_then(Value::as_str).is_some(),
                "{client_name}: {call}"
            );
        } else {
            assert!(
                structured.is_none() || structured == Some(&Value::Null),
                "{client_name}: expected text-only (no structuredContent): {call}"
            );
        }
    }
}

/// Explicit `--context=default` locks the server to `default`, overriding
/// `clientInfo.name` auto-detection.
#[test]
fn stdio_explicit_default_context_overrides_client_info() {
    let mut cc = Server::spawn_with_args(unique_temp_dir(), &["--context=default", "."]);
    let init = cc.rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "claude-code", "version": "1.0.0"}
        }),
    );
    assert_eq!(init.get("error"), None, "{init}");
    let instructions = init["result"]["instructions"].as_str().unwrap_or_default();
    assert!(!instructions.contains("ToolSearch"), "{instructions}");
    assert!(!instructions.contains("mcp__astrolabe__"), "{instructions}");
    let list = cc.rpc(2, "tools/list", json!({}));
    assert_tool_catalog(&list);
    for tool in list["result"]["tools"].as_array().unwrap() {
        assert!(
            tool.get("_meta")
                .and_then(|m| m.get("anthropic/alwaysLoad"))
                .is_none(),
            "explicit --context=default must not inject alwaysLoad: {tool}"
        );
    }

    let mut codex = Server::spawn_with_args(unique_temp_dir(), &["--context=default", "."]);
    let init = codex.rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "codex-mcp-client", "version": "1.0.0"}
        }),
    );
    assert_eq!(init.get("error"), None, "{init}");
    let list = codex.rpc(2, "tools/list", json!({}));
    assert_tool_catalog(&list);
    assert!(
        json_has_type_integer(&list["result"]["tools"]),
        "explicit --context=default must not apply codex OpenAI sanitization: {list}"
    );
    let call = codex.call_get_lang_ready(3);
    let structured = call["result"].get("structuredContent");
    assert!(
        structured.is_none() || structured == Some(&Value::Null),
        "explicit --context=default must stay text-only: {call}"
    );
}

/// Startup failures still auto-detect Codex from `clientInfo.name` so
/// `tools/list` receives OpenAI-sanitized schemas while keeping startup-failure
/// instructions intact.
#[test]
fn stdio_startup_failure_auto_detects_codex_tools_list() {
    let missing = std::env::temp_dir().join("astrolabe-definitely-missing-dir-codex-9f3a");
    let mut child = Command::new(env!("CARGO_BIN_EXE_astrolabe"))
        .arg(&missing)
        .env("RUST_LOG", "warn")
        .env_remove("ASTROLABE_ROOT")
        .env_remove("ASTROLABE_CONTEXT")
        .env_remove("ASTROLABE_ALWAYS_LOAD")
        .env_remove("ASTROLABE_STRUCTURED")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("start astrolabe");
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut rpc = |id: u64, method: &str, params: Value| -> Value {
        let line = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut response = String::new();
        stdout.read_line(&mut response).unwrap();
        serde_json::from_str(&response).unwrap()
    };

    let init = rpc(
        1,
        "initialize",
        json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "codex-mcp-client", "version": "1.0.0"}
        }),
    );
    let instructions = init["result"]["instructions"].as_str().unwrap_or("");
    assert!(instructions.contains("failed to start"), "{instructions}");
    assert!(!instructions.contains("ToolSearch"), "{instructions}");

    let list = rpc(2, "tools/list", json!({}));
    assert_tool_catalog(&list);
    assert!(
        !json_has_type_integer(&list["result"]["tools"]),
        "StartupFailedServer must sanitize tools/list for auto-detected codex: {list}"
    );
    drop(stdin);
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(1));
}
