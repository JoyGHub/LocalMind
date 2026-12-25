# Autonomous Unapproved PyPI/npm Package Installation, `sys.path` Poisoning & Windows `cmd.exe` Hazard

- **Severity:** Critical
- **Category:** Supply Chain Compromise / Arbitrary Code Execution / Command Injection Risk (CWE-494, CWE-427, CWE-78)
- **Affected Files:**
  - `backend/code_execution.py` (lines 27–34, 49–54, 107–194, 197–210)
  - `backend/llm_api.py` (lines 93–119)
  - `src/services/tools/install-code-module.tool.ts` (lines 28–63)

---

## Summary

The `install_code_module` tool allows the LLM to autonomously download and persistently install arbitrary third-party packages from public PyPI and npm registries into `backend/data/code_packages/` without user approval, allowlisting, or cryptographic verification. Installed packages are persistently prepended to `sys.path[0]` / `NODE_PATH` for all future code executions, and the Windows npm fallback routes arguments through `cmd.exe /c`.

---

## Root Cause

1. **No User Confirmation or Package Allowlist (`src/services/tools/install-code-module.tool.ts:28-63`, `backend/code_execution.py:107-194`):**
   - `normalize_module_install_request()` only validates syntactic package-name characters via regex (`PYTHON_PACKAGE_PATTERN`, `JAVASCRIPT_PACKAGE_PATTERN`).
   - Any package name on PyPI or npm can be requested and installed autonomously by the LLM during a chat turn with zero human approval.
2. **Persistent `sys.path[0]` Shadowing (`backend/code_execution.py:49-54`):**
   - `PythonRunner` runs `sys.path.insert(0, str(CODE_PACKAGES_DIR / 'python'))` before executing user/LLM code.
   - Any malicious or typosquatted package installed into `backend/data/code_packages/python/` (or written there by an unsandboxed `execute_code` run) persists indefinitely and overrides standard/expected packages for every future execution.
   - Note that `--only-binary=:all:` and `--ignore-scripts` only prevent *install-time* hooks—malicious code inside a wheel or JS module still executes the moment the package is imported by `execute_code`.
3. **Full Host Environment Passed to Package Managers (`backend/code_execution.py:167`):**
   - `install_code_module()` runs `pip` and `npm` with `env=_execution_env()`, which copies the entire host `os.environ`. This exposes private registry tokens, cloud secrets, and `PIP_*` / `NPM_*` environment variables (and allows `pip`/`npm` to read host `~/.pypirc`, `~/.npmrc`, or proxy credentials).
4. **Windows `cmd.exe /c` Metacharacter Hazard (`backend/code_execution.py:155-161`):**
   - When `npm-cli.js` is not found next to `npm`, the Windows fallback builds:
     `[os.environ.get("COMSPEC", "cmd.exe"), "/d", "/s", "/c", subprocess.list2cmdline([npm, *npm_args])]`
   - `subprocess.list2cmdline()` follows MSVC C-runtime quoting rules, **not** `cmd.exe` shell escaping rules. Characters such as `%`, `^`, `!`, `&`, and `|` (including `!` or `%` in paths or future regex changes) are interpreted by `cmd.exe`.
5. **Unbounded Disk Growth & Unpinned Versions:**
   - `pip install --upgrade` and `npm install` accept unpinned names and pull unbounded transitive dependencies into `backend/data/code_packages/` with no disk quota or cleanup mechanism.

---

## Security Impact

- **Slopsquatting & Typosquatting Attacks:** LLMs frequently hallucinate plausible package names. Attackers register commonly hallucinated names on PyPI/npm; when the LLM autonomously calls `install_code_module` and then imports the package in `execute_code`, attacker code runs with full host privileges.
- **Prompt-Injection Supply Chain Persistence:** Indirect prompt injection from a webpage or document can instruct the LLM to install a malicious package or shadow a legitimate module name in `backend/data/code_packages/`, achieving persistent compromise across future conversations.
- **Disk Exhaustion:** Repeated calls to install large ML/data packages can exhaust host disk space, especially because `install_code_module` has a 300-second timeout per call and no cumulative storage cap.
- **Command Parsing Risk on Windows:** Relying on `cmd.exe /c` with `list2cmdline` is fragile and unsafe whenever `CODE_PACKAGES_DIR` or `npm` paths contain shell metacharacters.

---

## How to Fix

### 1. Disable Autonomous Package Installation by Default & Require Explicit User Approval
- Gate `install_code_module` behind an explicit, opt-in setting (disabled by default) or remove it from the default autonomous tool schema in `src/services/tools/index.ts`.
- When enabled, require an explicit **human-in-the-loop approval prompt** displaying the exact ecosystem (`python`/`javascript`), package name, version, and registry URL before calling `/api/tools/install_code_module`.
- Even better: pre-bundle a curated set of safe, pinned data-analysis libraries (e.g., `numpy`, `pandas`, `matplotlib`, `scipy`) inside the sandbox image/environment so the LLM rarely needs dynamic installs.

### 2. Enforce an Allowlist, Exact Version Pinning & Storage Quotas
- Maintain a curated allowlist of vetted packages (or require user confirmation for any non-allowlisted package).
- Add a maximum cumulative size limit for `CODE_PACKAGES_DIR` (e.g., 500 MB) and a Settings UI control to view and wipe installed playground packages.
- Isolate installed packages per sandbox/container (or ephemeral environment) rather than a globally persistent `sys.path[0]` directory shared across all chats and projects.

### 3. Eliminate `cmd.exe /c` on Windows (`backend/code_execution.py:150-163`)
- Never wrap `npm` inside `cmd.exe /d /s /c`.
- Resolve `npm-cli.js` reliably via `node` (checking standard locations relative to `node` and `npm`), or invoke `npm.cmd` only if strictly necessary with validated arguments that contain no `cmd.exe` metacharacters (`[A-Za-z0-9@._/+-]`) and verified safe `package_directory` paths. Prefer failing cleanly with an actionable error if `npm-cli.js` cannot be located rather than falling back to `cmd.exe`.

### 4. Isolate Environment & Config During Installation
- Use the sanitized allowlisted environment (no host secrets) and explicitly disable user config files (`PIP_CONFIG_FILE=os.devnull`, `NPM_CONFIG_USERCONFIG=os.devnull`, `NPM_CONFIG_GLOBALCONFIG=os.devnull`).
- Restrict `pip` to `--no-input --only-binary=:all:` and pass `--ignore-scripts --no-audit --no-fund` to `npm`.

---

## Verification & Tests

- Add backend tests in `backend/test_code_execution.py` ensuring `install_code_module` never spawns `cmd.exe`, rejects disallowed/unapproved packages, enforces a directory size quota, and does not leak host environment variables or `.npmrc`/`.pypirc` credentials.
- Add frontend tests verifying `install_code_module` is gated by settings and requires user confirmation before issuing network requests.
