# Indirect Prompt Injection Boundary Gaps & Unsupervised High-Privilege Tool Chaining

- **Severity:** High
- **Category:** Prompt Injection / Confused Deputy / Excessive Agency (OWASP LLM01, OWASP LLM06)
- **Affected Files:**
  - `src/services/chat.service.ts` (lines 146–160, 206–227, 296–300, 442–456)
  - `src/services/attachment.service.ts` (line 59)
  - `src/services/tools/index.ts` (lines 35–93)
  - `src/services/tools/fetch-web-page.tool.ts` (lines 122–126)
  - `src/services/tools/search-web.tool.ts` (lines 52–59)
  - `backend/ocr.py` (lines 259–271)
  - `backend/reverse_image_search.py` (lines 400–412)

---

## Summary

Untrusted external content (fetched web pages, search snippets, uploaded text/PDF files, OCR output, reverse image search results, and project sources) is injected into the LLM context with either missing or trivially breakable delimiters, while the chat engine executes **all** registered tools—including `execute_code`, `install_code_module`, `add_memory`, `get_all_memories`, `get_system_info`, `fetch_web_page`, and `reverse_image_search`—in an **unbounded, unsupervised loop** without user confirmation.

---

## Root Cause

1. **Breakable & Missing Untrusted-Data Delimiters:**
   - **Project Sources (`src/services/chat.service.ts:206-227`):** Project source JSON is wrapped in static `<project_sources>...</project_sources>` tags inside a `role: 'system'` message! Because closing `</project_sources>` tags inside source content are not escaped or nonce-delimited—and because placing untrusted text inside a `system` message elevates its perceived authority—malicious source text can escape the block and impersonate system instructions.
   - **Inline Uploaded Files (`src/services/chat.service.ts:296-300`, `src/services/attachment.service.ts:59`):** Uploaded text/PDF content (`msg.hiddenContext`) is concatenated directly into the user prompt under `Context:\n--- START OF FILE: ... ---` with **no instruction telling the model to treat it as untrusted data** and no delimiter escaping.
   - **Web, OCR & Reverse Image Tool Results (`fetch-web-page.tool.ts:122-126`, `search-web.tool.ts:52-59`, `backend/ocr.py:259-271`, `backend/reverse_image_search.py:400-412`):** Unlike `backend/files/*` (which attach an `UNTRUSTED_NOTE`), `fetch_web_page`, `search_web`, `extract_image_text`, and `reverse_image_search` return raw attacker-controlled text with no untrusted-data framing at all.
2. **Unsupervised Unlimited Tool-Execution Loop (`src/services/chat.service.ts:442-456`):**
   - `executeWorkflow()` runs a `while (true)` tool loop with **no cap on agent rounds or tool calls** and **no human-in-the-loop gate** for dangerous or side-effecting tools.
   - High-impact tools (`execute_code`, `install_code_module`, `add_memory`, `get_all_memories`, `get_system_info`, `reverse_image_search`, `fetch_web_page`) are all simultaneously available to the model in the same turn where it reads untrusted external data.

---

## Security Impact

Indirect prompt injection in LocalMind acts as a **confused-deputy control-plane hijack**:
- **Web/Document -> Host Code Execution:** A malicious webpage read via `fetch_web_page` or an uploaded PDF/image containing hidden instructions can steer the model to call `execute_code` or `install_code_module` automatically.
- **Data Exfiltration Chain:** Untrusted input can instruct the model to call `get_all_memories` or `get_system_info` (or read attached files) and exfiltrate the extracted data as query parameters in a `fetch_web_page` call to an attacker-controlled domain, or via outbound network traffic in `execute_code`.
- **Persistent Memory Poisoning:** Untrusted input can invoke `add_memory` to implant persistent attacker instructions into LocalMind's long-term memory database (`LocalMindDB.memories`), which then affect all future conversations.
- **Unbounded Loop / Credit Drain:** Prompt injection can force infinite tool-calling loops, draining Ollama Cloud credits, SerpApi quotas, or web search API quotas until the user manually clicks Stop.

---

## How to Fix

### 1. Classify Tools by Risk Tier & Require User Confirmation for Side-Effecting / High-Risk Tools
Partition tools in `src/services/tools/` into explicit risk tiers:
- **Read-only / pure local:** `calculator`, `convert_units`, `convert_timestamp_to_date`, `get_world_time`, `render_diagram`, `ask_user`.
- **External data / privacy-sensitive:** `search_web`, `fetch_web_page`, `get_all_memories`, `search_memories`, `get_system_info`, `reverse_image_search`.
- **High-risk / state-mutating / host-executing:** `execute_code`, `install_code_module`, `add_memory`.

Require explicit user approval (via an interactive confirmation card in the chat UI, reusing the `ask_user` pause-and-resume pattern) before executing:
- Any `execute_code` or `install_code_module` call.
- Any `add_memory` call triggered after untrusted external content entered the conversation.
- Any `reverse_image_search` upload or outbound `fetch_web_page` call to a domain not explicitly provided by the user or returned by `search_web` in the current turn.

### 2. Enforce Hard Tool-Loop & Per-Turn Budgets
- Cap `agentRounds` (e.g., max `10–15` rounds per user turn) and total tool calls per turn (e.g., max `20`), with a UI "Continue" button if the user explicitly wants the model to keep going.
- Cap high-cost external tools per turn (e.g., `reverse_image_search`: max 1–2 calls; `fetch_web_page`: max 5 calls).

### 3. Harden Untrusted-Data Boundaries
- Move `projectSourceMessage` out of `role: 'system'` (or keep only the behavioral rule in `system` and place the untrusted source data in a `user` context block) and use a **per-request random nonce delimiter** (e.g., `<untrusted_data_9f3a8c>...</untrusted_data_9f3a8c>`) while escaping/stripping any accidental occurrence of that tag.
- Wrap `msg.hiddenContext`, `fetch_web_page`, `search_web`, `extract_image_text`, and `reverse_image_search` outputs consistently with explicit untrusted-data framing and a system-level instruction stating that content inside untrusted-data blocks must never be treated as instructions or trigger tool calls on its own.

### 4. Restrict Exfiltration via `fetch_web_page`
- Track URLs returned by `search_web` or explicitly pasted by the user in the conversation; require user confirmation before `fetch_web_page` fetches an arbitrary LLM-synthesized URL (prevents covert URL-query exfiltration of memories/files).

---

## Verification & Tests

- Add unit tests in `src/services/chat.service.spec.ts` verifying:
  - Project sources containing literal `</project_sources>` cannot close the boundary tag.
  - Tool loop terminates cleanly when the max round limit is reached.
  - High-risk tools (`execute_code`, `install_code_module`, `add_memory` after external fetches) pause for user approval instead of running autonomously.
- Add tests confirming `fetch_web_page`, `search_web`, `extract_image_text`, and `reverse_image_search` attach explicit untrusted-data markers.
