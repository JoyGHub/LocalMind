# Unsandboxed Host Execution of LLM-Generated Code & Full Host Environment Secret Leakage

- **Severity:** Critical
- **Category:** Arbitrary Code Execution / Missing Sandboxing / Credential Exposure (CWE-94, CWE-250, CWE-526)
- **Affected Files:**
  - `backend/code_execution.py` (lines 42–66, 197–210, 213–305, 387–446)
  - `backend/llm_api.py` (lines 121–174)
  - `src/services/tools/execute-code.tool.ts` (lines 16–132)
  - `src/services/chat.service.ts` (lines 442–456) & `src/services/tool.service.ts` (lines 21–118)

---

## Summary

The `execute_code` tool executes LLM-generated Python and JavaScript directly on the host operating system under the logged-in user's account without any OS, container, VM, filesystem, or network sandbox. In addition, the runner copies the entire host environment (`os.environ.copy()`) into the child process, exposing all host secrets and API keys, and executes automatically inside an unsupervised tool loop without user confirmation.

---

## Root Cause

1. **No OS, Filesystem, or Network Isolation (`backend/code_execution.py:42-66, 393-420`):**
   - `PythonRunner` spawns `sys.executable -I -X utf8 -u -c <bootstrap>` and `JavaScriptRunner` spawns `node main.js` directly on the host with only `cwd` set to a `tempfile.TemporaryDirectory`.
   - Changing `cwd` provides zero filesystem containment: executed scripts retain full read/write permissions to the user's home directory, SSH keys, browser profiles, `.env` files, LocalMind's own `backend/` Python files, and local data directories.
   - Executed scripts have unrestricted outbound and inbound network access, including access to localhost services (`127.0.0.1:5000`, `127.0.0.1:8000`, `127.0.0.1:11434`, `127.0.0.1:8888`) and external internet hosts.
2. **Full Host Environment Leakage (`backend/code_execution.py:197-210`):**
   - `_execution_env()` starts with `env = os.environ.copy()` and only strips terminal color variables.
   - Every sensitive environment variable present in the host or `.venv` session (e.g., `OLLAMA_API_KEY`, cloud provider credentials, Git/NPM/PyPI tokens, proxy credentials) is passed directly into untrusted LLM-generated code.
3. **Missing Resource Quotas (`backend/code_execution.py:213-277`):**
   - On Windows, `_create_windows_job_object()` only sets `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. It does not set `JOB_OBJECT_LIMIT_PROCESS_MEMORY`, `JOB_OBJECT_LIMIT_JOB_MEMORY`, or `JOB_OBJECT_LIMIT_ACTIVE_PROCESS`.
   - On Linux/macOS, no `rlimit` (`RLIMIT_AS`, `RLIMIT_NPROC`, `RLIMIT_FSIZE`) or cgroup limits are applied. A script can spawn a fork bomb, allocate all system RAM, or fill the disk within the 30-second timeout.
4. **Autonomous Execution Without Human Approval (`src/services/chat.service.ts:442-456`, `src/services/tool.service.ts:95-115`):**
   - Whenever a model with the `tools` capability emits an `execute_code` tool call, the frontend immediately sends it to `POST /api/tools/execute_code` without asking the user to review or approve the code.

---

## Security Impact

- **Indirect Prompt Injection -> Full Host Compromise:** Any untrusted content read by the LLM (a fetched webpage via `fetch_web_page`, a search result via `search_web`, an uploaded document/PDF/image, or a project source) can instruct the model to invoke `execute_code`. Because execution requires no user confirmation, untrusted external text can silently run arbitrary code on the host machine.
- **Credential & Sensitive Data Exfiltration:** Executed code can read host environment variables, LocalMind's local files (`data/`, `.env`, `modules/searxng/settings.yml`), and sensitive user files, then exfiltrate them over the network.
- **Persistent Host Backdooring:** Because the script can write to `backend/` or `backend/data/code_packages/`, a single malicious execution can permanently modify LocalMind's backend code or installed packages.
- **XSS Escalation Target:** Any browser-side XSS in LocalMind's origin immediately escalates to host RCE by calling `POST /api/tools/execute_code`.

---

## How to Fix

### 1. Require Explicit Sandboxing (Architectural Fix)
Do not execute untrusted LLM-generated code directly on the host OS by default. Move execution into a real isolation boundary:
- **Preferred (Container / MicroVM):** Run Python and Node inside an ephemeral, rootless Docker/Podman container (or lightweight VM) configured with:
  - `--network=none` (no internet or localhost access)
  - `--read-only` root filesystem with a size-capped `tmpfs` `/workspace` (e.g., `64m`, `noexec` where feasible)
  - `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, non-root UID/GID
  - Strict CPU (`--cpus=1`), memory (`--memory=256m --memory-swap=256m`), and PID (`--pids-limit=64`) limits
  - Mounted input files passed strictly read-only (`:ro`)
- **Browser-First Alternative (Zero Host Risk):** For lightweight data/math/JS/Python tasks, consider running Python via **Pyodide (WebAssembly)** in a sandboxed Web Worker and JavaScript in an isolated Web Worker / QuickJS WASM runtime with no host filesystem or network access.
- **If Host Execution Remains an Optional Mode:** Gate it behind an explicit, off-by-default setting ("Allow unsandboxed local code execution") with a clear warning banner.

### 2. Enforce Human-in-the-Loop Approval
- Before executing any `execute_code` call (especially if running on the host or with mounted files), pause the tool loop (similar to `ask_user`) and display a confirmation card showing the exact language, code, and mounted files, requiring explicit user approval ("Run once" / "Deny").
- Never auto-approve `execute_code` after the conversation has ingested untrusted external sources (`fetch_web_page`, `search_web`, uploaded files, project sources).

### 3. Replace `os.environ.copy()` with a Strict Allowlist (`backend/code_execution.py`)
- Replace `_execution_env()` so it constructs a minimal environment from scratch rather than copying `os.environ`:
  - Include only safe baseline variables: minimal `PATH` (only directories needed for Python/Node), `LANG`/`LC_ALL=C.UTF-8`, `NO_COLOR=1`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`, `NODE_DISABLE_COLORS=1`.
  - On Windows, include only `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `PATHEXT` (no `USERPROFILE`, `APPDATA`, or custom vars).
  - Point `HOME`, `TMP`, `TEMP`, and `TMPDIR` strictly to the per-execution temporary directory.

### 4. Apply OS Resource Limits Even in Fallback Mode
- **Windows:** In `_create_windows_job_object()`, also set `JOB_OBJECT_LIMIT_JOB_MEMORY` (e.g., 512 MB), `JOB_OBJECT_LIMIT_PROCESS_MEMORY`, and `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` (e.g., 16).
- **Linux/macOS:** Use a `preexec_fn` (or `posix_spawn` wrapper) setting `resource.setrlimit` for `RLIMIT_AS`, `RLIMIT_NPROC`, `RLIMIT_FSIZE`, and `RLIMIT_CPU`.

### 5. Harden Mounted Input Files
- Make files copied into `inputs/` read-only (`chmod 0o444`) and strip/reject sensitive file types (such as `.env`) unless the user explicitly approves mounting them.

---

## Verification & Tests

- Add unit tests in `backend/test_code_execution.py` asserting that secret variables injected into `os.environ` (e.g., `OLLAMA_API_KEY`, `AWS_SECRET_ACCESS_KEY`) are **absent** from `os.environ` inside executed Python and JS scripts.
- Verify that `HOME`/`TEMP`/`TMP` resolve to the temporary execution directory, not the host user's profile.
- Verify that memory and process-count limits terminate runaway allocations/fork attempts cleanly.
- Add frontend tests verifying `execute_code` pauses for user approval before sending a request to `/api/tools/execute_code`.
