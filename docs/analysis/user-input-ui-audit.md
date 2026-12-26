# User-Input & Tool-Approval UI Audit

**Date:** 2026-12-26  
**Status:** Audit and fix plan only — no code changed.  
**Test Method:** Live headless Chromium (Puppeteer) against LocalMind (`http://localhost:3333`, Flask API `:5000`, FastAPI `:8000`, `beam:cloud` via Ollama), capturing Shadow DOM snapshots every 200–250 ms and 31 screenshots across two full runs (Run 1: Temporary Chat + early click during stream; Run 2: Regular isolated session waiting for each pause across `ask_user`, `execute_code`, `add_memory`, and `fetch_web_page`).

---

## Executive Summary

Testing the 17-tool sequential prompt live in headless Chromium exposed **10 distinct UI, state, and visual bugs** across the pause/resume lifecycle. While sequential pausing at `ask_user`, `execute_code`, `add_memory`, and `fetch_web_page` now blocks later tools in regular chats, the **UI presentation, workflow continuity, duration tracking, status transitions, and Temporary Chat resumption** still have serious inconsistencies:

| # | Severity | Issue | Primary Files |
|---|---|---|---|
| 1 | **P0 Critical** | Temporary Chat skips remaining tool calls after `ask_user`, showing 16 unexecuted tools as "done" while the model hallucinates results | `src/services/chat.service.ts` |
| 2 | **P1 High** | `ask_user` (and approval) cards render and become clickable **while the LLM is still streaming** | `src/utils/workflow-view.ts`, `src/components/localmind-message/localmind-message.tsx` |
| 3 | **P1 High** | Resuming after `ask_user` / tool approvals splits **one prompt into multiple assistant bubbles** with separate headers & a second `"Thinking…"` placeholder | `src/services/chat.service.ts`, `src/components/localmind-app/localmind-app.tsx` |
| 4 | **P1 High** | Answered `ask_user` card stays **permanently pinned outside the collapse**, breaks chronological order, and stacks over every later approval card | `src/utils/workflow-view.ts`, `src/components/localmind-message/localmind-work-summary/localmind-work-summary.tsx` |
| 5 | **P1 High** | All unstarted future tool calls flash into `steps` (`steps=17`, all shimmering) while earlier tools run, then abruptly vanish (`17 → 4`, `17 → 12`, `17 → 16`) when pausing | `src/utils/workflow-view.ts` |
| 6 | **P1 High** | Header shows past-tense `"Thought for 5s"` / `"Worked for 7s"` while paused for user input, and `"Worked for 7s"` **freezes forever** (never counting resumed tool time) | `src/services/chat.service.ts`, `src/utils/workflow-view.ts` |
| 7 | **P1 High** | Status ticker shows **blank text with a floating `>` chevron stranded 100–300 px to the right** during every transition, and lags ~450 ms behind newly opened approval cards | `src/components/localmind-agent-status/localmind-agent-status.css`, `localmind-agent-status.tsx` |
| 8 | **P2 Medium** | Pending approval cards (`execute_code`, `fetch_web_page`) miss untrusted-context warnings from earlier tools in the same batch, and resolved `add_memory` loses its expand chevron | `src/components/localmind-message/localmind-message.tsx`, `localmind-work-summary.tsx`, `localmind-tool-approval-card.tsx` |
| 9 | **P2 Medium** | Visual & behavioral inconsistencies across the 3 interactive card types (`ask_user`, `execute_code`, `tool-approval-card`) + active composer during pending tool approvals | `localmind-code-execution.css`, `localmind-tool-approval-card.css`, `localmind-question-card.css`, `localmind-app.tsx` |
| 10 | **P3 Minor** | Instant layout jump on card dismissal, brief missing Shoelace icons on first frame, and dev CSP inline-script console error | `localmind-message.tsx`, `src/global/app.ts` |

---

## Detailed Findings & Fix Plans

### 1. [P0 Critical] Temporary Chat Skips Remaining Tool Calls After `ask_user`

**Observed (Run 1 — Temporary Chat):**
- The model returned `ask_user` followed by 16 more tool calls in the same assistant message.
- After clicking `1. Option A`, all 16 remaining tool calls (`get_user_latitude_and_longitude`, `execute_code`, `add_memory`, `fetch_web_page`, etc.) immediately appeared as completed rows under `Worked for 4s` within **124 ms** — **none of them executed and none prompted for approval**.
- The next LLM call ran with 16 missing tool responses and hallucinated plausible-looking results for every single tool.

**Root Cause:**
In `src/services/chat.service.ts` (`submitUserAnswer`, lines 240–241):
```ts
if (targetAssistant?.tool_calls?.length && state.activeConversationId) {
```
In Temporary Chat, `state.activeConversationId` is `null`. That truthiness check skipped `executeRemainingToolCalls()` completely and went straight to `this.executeWorkflow()`.  
Additionally, `executeRemainingToolCalls()` and `resolveToolApproval()` type `conversationId` as `string` (using `state.activeConversationId!`) instead of `string | null | undefined`, which also makes temporary-chat checks fragile (`state.activeConversationId === conversationId`).

**How to Fix:**
1. Remove `&& state.activeConversationId` from `submitUserAnswer()` (`if (targetAssistant?.tool_calls?.length)`).
2. Change `conversationId` in `executeRemainingToolCalls()`, `persistAssistantAttachments()`, and `resolveToolApproval()` to `string | null` (passing `conversationId ?? undefined` when creating `Message` objects and checking `state.activeConversationId === conversationId` cleanly).
3. Add a unit test in `src/services/chat.service.spec.ts` covering `submitUserAnswer()` and `resolveToolApproval()` with `isTemporaryChat = true` and `activeConversationId = null`.

---

### 2. [P1 High] Interactive Cards Appear and Are Clickable While Still Streaming

**Observed (Run 1 & Run 2):**
- In Run 2 at `t = 5.1s`, while `beam:cloud` was still streaming its remaining tool calls (composer showed the purple **Stop** button and the header shimmered `"Thinking…"`), `localmind-question-card` rendered immediately with all buttons enabled (`1. Option A`, `2. Option B`, `3. Option C`, `Decide for me`, `Other...`).
- Clicking an option before streaming ends (Run 1 at `t = 4.2s`) triggers `submitUserAnswer()`, which aborts the active `chatController` mid-stream, corrupting or truncating the tool batch.

**Root Cause:**
In `src/utils/workflow-view.ts` (`buildWorkflowView`, lines 199–234), `ask_user` and `pendingMatch` tool calls are added to `interactiveCalls` regardless of `options.isLive`. Because Ollama emits tool calls incrementally during streaming, the card mounts as soon as the first `ask_user` chunk arrives while `readChatStream()` is still active.

**How to Fix:**
1. In `src/utils/workflow-view.ts`, do **not** emit an interactive prompt card (`interactiveCalls`) for an unstarted (`!resultMessage`) `ask_user` or `pendingApproval` tool call while `options.isLive === true`. Wait until the stream finishes and the workflow actually pauses (`options.isLive === false`) before showing interactive prompts.
2. As defense-in-depth, guard `handleUserQuestionAnswered` and `handleToolApprovalDecided` in `localmind-app.tsx` (or `chatService`) against firing while an active LLM stream is still running for that message.

---

### 3. [P1 High] Single Prompt Splits Into Multiple Assistant Bubbles After Resuming

**Observed (Run 2 at `t = 26.1s–28.5s` & Run 1):**
- After approving the final tool (`Fetch external URL`), a brand-new `"Thinking…"` `.agent-status-placeholder` appeared below the first assistant message (`Worked for 7s` + locked question card).
- Once the final answer streamed, the conversation displayed **two stacked assistant bubbles** for one user prompt:
  - **Bubble 1 (`WPCZrnpqJixKkDM40pyQq`):** `Worked for 7s >` + locked question card, `answerLength: 0`, no message actions bar.
  - **Bubble 2 (`lcXgzfw-hUkeIc84OKgGK`):** `Thought for 2s >` + final markdown table answer + message actions bar.
- In workflows where the model pauses across 3–4 separate LLM rounds (e.g., `ask_user` → round 2 `execute_code` → round 3 `fetch_web_page` → round 4 answer), this creates **3–4 fragmented bubbles** with separate `"Worked for Xs"` headers.

**Root Cause:**
- `executeWorkflow()` in `src/services/chat.service.ts` (line 540) unconditionally creates `const workflowId = nanoid()`.
- `submitUserAnswer()`, `resolveToolApproval()`, and `continueWorkflow()` all call `this.executeWorkflow(...)` without passing the existing `workflowId`.
- `getDisplayMessages()` in `src/components/localmind-app/localmind-app.tsx` (lines 970–1018) groups assistant rounds strictly by matching `message.workflowId`.

**How to Fix:**
1. Add an optional options argument to `executeWorkflow(..., options?: { workflowId?: string; priorWorkDurationMs?: number })` in `src/services/chat.service.ts`.
2. Reuse `const workflowId = options?.workflowId ?? nanoid();`.
3. Pass `{ workflowId: assistantMessage.workflowId }` from `submitUserAnswer()`, `resolveToolApproval()`, and `continueWorkflow()`.
4. Verify `localmind-app.tsx`'s `getDisplayMessages()` cleanly merges subsequent rounds into the single grouped display message (and verify that `.agent-status-placeholder` does **not** render when `hasActiveWorkflowDisplay` is already `true` — which already works automatically once `workflowId` is reused!).

---

### 4. [P1 High] Answered `ask_user` Card Stays Permanently Outside the Collapse & Breaks Step Order

**Observed (Run 2 — `paused_execute_code_expanded`, `paused_approval_save_persistent_memory_expanded`, `paused_approval_fetch_external_url_expanded`):**
- After answering `What is your favorite color?` → `Option A`, the 110 px-tall locked `localmind-question-card` stayed permanently pinned outside `localmind-work-summary`, sitting directly above `Run Python`, `Save persistent memory`, `Fetch external URL`, and later above the final answer.
- When the user expanded `Worked for 7s`, all 15 tools that executed **after** `ask_user` (`Got your location`, `Checked the time`, `Ran Python`, ..., `Inspected system info`) rendered **above** the answered question card — reversing chronological order.
- Meanwhile, resolved approval cards (`execute_code`, `fetch_web_page`, `add_memory`) move neatly inside `localmind-work-summary` as expandable rows.

**Root Cause:**
In `src/utils/workflow-view.ts` (lines 208–219), every `ask_user` tool call is unconditionally pushed into `interactiveCalls` whether or not `resultMessage` exists.

**How to Fix:**
1. In `src/utils/workflow-view.ts`:
   - If `part.call.function.name === 'ask_user'` and `!resultMessage` (unanswered): keep it in `interactiveCalls` (when `!options.isLive`) and add `entry.msg.id` to `pausedAssistantIds`.
   - If `resultMessage` **exists** (answered): push it into `steps` as a regular `kind: 'tool'` step in its exact chronological position!
2. In `src/utils/tool-status.ts`, add a clean label for `ask_user` (e.g., past tense: `Asked "{question}"` or `Asked a question` with the selected answer highlighted/emphasized, e.g. `Answered: **Option A**`).
3. In `src/components/localmind-message/localmind-work-summary/localmind-work-summary.tsx` (`renderToolStep`), render the locked `<localmind-question-card>` (or compact Q&A block) as `detailContent` when expanding a resolved `ask_user` step row — giving it the exact same clean lifecycle as resolved approval cards.
4. Update `src/components/localmind-message/localmind-message.spec.tsx` and `src/utils/workflow-view.spec.ts` to reflect that unanswered `ask_user` stays outside while answered `ask_user` folds into the chronological step list.

---

### 5. [P1 High] Unstarted Future Tool Calls Flash Into `steps` While Earlier Tools Run (`steps=17 → 4 → 17 → 12 → 17 → 16`)

**Observed (Run 2 timeline):**
- Paused on `execute_code`: `steps = 4` (`Thought`, `location`, `time`, `search_web`).
- Immediately after clicking `Run once` (`t = 13.86s`, while `execute_code` and `get_wikipedia_summary` were running): `steps` jumped to **`17`** — every unstarted future tool (`get_weather`, `add_memory`, `fetch_web_page`, etc.) suddenly appeared in the step list with `state: 'running'` (all shimmering at once if expanded!).
- At `t = 16.4s`, when `add_memory` paused: `steps` abruptly shrank from **`17 → 12`**.
- After approving `add_memory` (`t = 20.4s`, while `get_system_info` ran): `steps` jumped back to **`17`**, then shrank to **`16`** when `fetch_web_page` paused!

**Root Cause:**
In `src/utils/workflow-view.ts` (lines 170–246), `pausedAssistantIds` only suppresses subsequent unstarted tool calls when `pendingMatch` or an unanswered `ask_user` is encountered. While an earlier tool in the same batch is actively executing (`isLive === true`), `getPendingApprovalCalls()` returns `[]`, so `pausedAssistantIds` is empty — letting all subsequent unstarted (`!resultMessage`) tool calls fall through to `deriveToolStepState(call, undefined, true)` → `state: 'running'`.

**How to Fix:**
In `src/utils/workflow-view.ts`, track a `blockedAssistantIds = new Set<string>()` (replacing/generalizing `pausedAssistantIds`):
- When `options.isLive === true`:
  - The first tool call on `entry.msg.id` that is either actively running (`parseToolPayload(resultMessage)?.running === true`) **or** unstarted (`!resultMessage`) becomes the active live step (only if not a gated/ask_user call) and adds `entry.msg.id` to `blockedAssistantIds`.
  - Any subsequent unstarted (`!resultMessage`) tool calls on that same `entry.msg.id` are skipped until execution reaches them.
- When `options.isLive === false`:
  - Keep existing behavior for paused approval / unanswered `ask_user` (hide all subsequent unstarted calls on `entry.msg.id`).
- Result: Steps appear strictly one-by-one as they actually begin running — never flashing future unstarted tools and never shrinking on pause.

---

### 6. [P1 High] Header Says `"Thought for 5s"` / `"Worked for 7s"` While Paused, and Duration Freezes Permanently

**Observed (Run 2):**
- At `t = 6.6s` (paused waiting for `ask_user`): header showed **`Thought for 5s >`** (past-tense completed label, despite waiting on user input).
- At `t = 11.8s` (paused on `execute_code`), `t = 16.7s` (paused on `add_memory`), `t = 22.3s` (paused on `fetch_web_page`), and `t = 28.5s` (final): header stayed frozen at **`Worked for 7s >`** — even though ~18+ seconds of active tool execution occurred after the first pause!

**Root Cause:**
1. **Past-tense header while paused:** `getWorkDoneLabel()` in `src/utils/workflow-view.ts` (lines 308–322) has no awareness of active pending `interactiveCalls`, so pausing renders the completed `"Thought for Xs"` / `"Worked for Xs"` label.
2. **Frozen `workDurationMs`:** `workDurationMs` is only written in `executeWorkflow()`'s `finally` block (`src/services/chat.service.ts`, line 1050). Neither `submitUserAnswer()` nor `resolveToolApproval()` adds the elapsed time of resumed tool execution to `workDurationMs`. Furthermore, when `executeWorkflow()` resumes a workflow (Finding #3), it would overwrite `workDurationMs` instead of adding to prior active work time.

**How to Fix:**
1. **Accurate cumulative active work duration** (excluding user idle wait time while paused):
   - Add a helper in `ChatService` (e.g., `addWorkflowDuration(workflowId, elapsedMs)`) that reads the current `workDurationMs` on the latest assistant message of `workflowId`, adds `elapsedMs`, updates UI state, and commits to DB.
   - Call it in the `finally` blocks of:
     - `executeWorkflow()` (adding `performance.now() - workflowStartedAt` to any prior `workDurationMs` for that `workflowId`),
     - `submitUserAnswer()` (time spent in `executeRemainingToolCalls`),
     - `resolveToolApproval()` (time spent executing the approved tool + `executeRemainingToolCalls`).
2. **Clear paused header state:**
   - In `getWorkDoneLabel(view, displayMessage)` (`src/utils/workflow-view.ts`): check whether `view.interactiveCalls` contains an active pending item:
     - Pending approval (`item.pendingApproval`) → `'Waiting for approval'` (or `'Paused · Waiting for approval'`)
     - Unanswered `ask_user` → `'Waiting for your answer'`
   - Once the user responds and the turn truly finishes with no pending interactive calls, the header transitions cleanly to the accurate cumulative `'Worked for Xs'` (or `'Thought for Xs'`).

---

### 7. [P1 High] Blank Status Text with Floating `>` Chevron During Transitions + 450 ms Stale Ticker Lag on Pause

**Observed (Run 1 `shot_03`, Run 2 `shot_04`, `shot_05`, `shot_09`, `shot_11`, `shot_14`, `shot_15`, `shot_19`, `shot_20`):**
1. **Floating `>` chevron with blank space to its left:** During every status change (`shot_09`, `shot_14`, `shot_15`, `shot_19`, `shot_20`), the text area is completely blank while the `>` chevron floats 100–300 px to the right (`curOp: "0"`, `exitOp: "0.37"` or already gone, `hdrW: 179–292px`).
2. **Wide empty gap before chevron:** In `shot_04`, `"Checking the time in Europe/Bucharest..."` has ~50 px of blank space before `>`.
3. **Stale shimmering ticker after approval card appears (`shot_05` & `t = 16.4s`):** The `Run Python` approval card was already rendered and interactive (`send=send`), while the header still shimmered `"Searching for random test query about cats…"` for ~400 ms. Same at `t = 16.4s`: `Save persistent memory` was visible while the header still shimmered `"Checking the price of bitcoin…"`.

**Root Causes:**
1. **Dead-air animation gap + grid width expansion** in `src/components/localmind-agent-status/localmind-agent-status.css`:
   - `ticker-out` finishes in `140ms` (`opacity` near `0` by `100ms`), while `ticker-in` has `140ms` delay (`opacity: 0` from `0ms–140ms`, still dim at `170ms`), leaving ~70–100 ms where **both** layers are invisible.
   - Because `.ticker` is `display: inline-grid` with both `.layer.exit` and `.layer.current` in normal grid flow (`grid-area: 1 / 1`), the container width immediately expands to `max(width(exit), width(current))`, pushing the `>` chevron out to the width of the invisible layer!
2. **450 ms dwell timer blocks live→done/paused transitions** in `src/components/localmind-agent-status/localmind-agent-status.tsx` (lines 80–106):
   - Even when `shimmer` changes from `true` → `false` (`labelKey === 'done'`), `componentWillUpdate()` still waits out the remaining `MIN_DWELL_MS = 450` ms before swapping.

**How to Fix:**
1. **Take `.layer.exit` out of layout width flow** in `localmind-agent-status.css`:
   - Make `.ticker { position: relative; display: inline-flex; align-items: center; overflow: hidden; }` (or keep `inline-grid` only for `.layer.current`, and set `.layer.exit { position: absolute; left: 0; top: 0; right: 0; }` so `.ticker` width is driven **strictly by `.layer.current`** and never stretches to an invisible exiting string).
   - Even better: keep a slight cross-slide with **vertical separation** so they never overlap in-line *and* never create a blank frame:
     - `--lm-ticker-shift: 100%;` (full line height shift so exiting text moves completely above the baseline while entering text rises from below).
     - `ticker-out`: `130ms cubic-bezier(0.4, 0, 1, 1) both`
     - `ticker-in`: `180ms cubic-bezier(0.2, 0.7, 0.2, 1) 70ms both` (entering text starts at `translateY(100%)` opacity `0` at `70ms`, when outgoing text is already shifted upward and fading past `50%` — zero collision, zero blank dead frame!).
2. **Bypass dwell delay on terminal / paused transitions** in `localmind-agent-status.tsx`:
   - When `next.key === 'done'` or (`this.current.shimmer && !next.shimmer`), cancel any pending `dwellTimer` and call `this.applySwap(next)` immediately so the status label never lags behind an approval card or completed turn.

---

### 8. [P2 Medium] Stale `historyBeforeAssistant` Drops Untrusted Warnings on Pending Cards & Hides Chevron on Resolved `add_memory`

**Observed (Run 2 — `shot_07`, `shot_12`, `shot_17`, `shot_18`):**
- In `shot_07` (`Run Python`) and `shot_17` (`Fetch external URL`), `search_web` and `get_wikipedia_summary` had already executed earlier in the same batch, yet **neither approval card displayed an untrusted-context warning** (`warn: null` on `Run Python`; only the model-URL reason on `Fetch external URL`).
- In `shot_18` (`Worked for 7s` expanded after approving `add_memory`), `Saved a memory` rendered as a static row with **no chevron**, even though it had just required approval in `shot_12` — making the approval record uninspectable.

**Root Cause:**
1. `src/components/localmind-message/localmind-message.tsx` (`renderInteractiveCall`, line 155) computes `hasUntrustedContext(historyBefore, ...)` using `this.getHistoryBeforeAssistant(assistantMessage)` — slicing **before** `assistantMessage`, which omits tool messages produced by earlier calls in the same assistant batch!
2. `src/components/localmind-message/localmind-work-summary/localmind-work-summary.tsx` (`renderToolStep`, lines 140–158) uses the exact same `getHistoryBeforeAssistant(step.assistantMessage)` when deciding whether a resolved gated tool (`add_memory`, `fetch_web_page`) should be expandable!
3. **Watch out when fixing this:** in `src/components/localmind-message/localmind-tool-approval-card/localmind-tool-approval-card.tsx` (lines 176–182), `add_memory`'s `this.reason` *already* includes `"while untrusted external content (...) is present"`, AND the component unconditionally appends `"Untrusted content in conversation (...). Verify this action before approving."` when `this.untrustedReasons.length > 0` — which will duplicate the warning sentence unless deduplicated!

**How to Fix:**
1. In `localmind-message.tsx` (`renderInteractiveCall`), compute `untrusted` from `this.history` (all messages up to now, including earlier tool results in the current batch).
2. In `localmind-work-summary.tsx`, add a helper `getHistoryBeforeStep(step)` that slices `this.history` up to `step.resultMessage.id` (when `step.resultMessage` exists in `this.history`), falling back to `getHistoryBeforeAssistant(step.assistantMessage)`. Use it for both `install_code_module` and `isGatedApprovalTool(toolName)`.
3. In `localmind-tool-approval-card.tsx`, avoid duplicating the untrusted-content text when `this.call.function.name === 'add_memory'` (since `this.reason` already states the exact untrusted sources).

---

### 9. [P2 Medium] Visual & Behavioral Inconsistencies Across Interactive Cards & Composer

**Observed (Run 2 — `shot_02`, `shot_07`, `shot_12`, `shot_17`):**
1. **Mismatched card chrome across user-input cards:**
   - `localmind-question-card` (`shot_02`): sharp left corners (`0 8px 8px 0`) + **3 px purple left accent bar**, no status badge pill.
   - `localmind-tool-approval-card` (`shot_12`, `shot_17`): sharp left corners (`0 8px 8px 0`) + **3 px amber left accent bar** + `Approval required` pill.
   - `localmind-code-execution` (`shot_07`): rounded all-around (`10px`) + **1 px uniform amber border** (no 3 px left bar) + `sl-details` collapse chevron next to the `Approval required` pill.
2. **Warning icon misalignment in `localmind-tool-approval-card.css` (`shot_12`):**
   - `.approval-warning sl-icon` lacks `flex: 0 0 auto; margin-top: 2px;` (which `localmind-code-execution.css` line 181 has), causing the shield icon to sit slightly off-center vertically on multi-line warnings.
3. **Unresolved dangling approvals if user types in the composer instead of clicking Approve/Deny:**
   - While paused on `execute_code` / `add_memory` / `fetch_web_page`, the composer (`Ask anything` + purple Send button) looks completely idle. Unlike `ask_user` (where `localmind-app.tsx` line 191 intentionally records the prompt as a bypassed answer), sending a message while a tool approval is pending does **not** resolve/deny the pending approval — leaving unresolved tool calls in history.

**How to Fix:**
1. **Unify card styling:** Give `localmind-code-execution.code-execution-pending::part(base)` a consistent border treatment matching `localmind-tool-approval-card` (either consistent 10 px rounded borders across all three cards, or consistent 3 px left accent bar across all three — matching `border-radius: 10px` with subtle 3 px left accent or uniform border looks cleanest).
2. Add `.approval-warning sl-icon { flex: 0 0 auto; margin-top: 2px; }` in `src/components/localmind-message/localmind-tool-approval-card/localmind-tool-approval-card.css`.
3. In `localmind-app.tsx` (`handlePromptEvent`), if `getPendingApprovalCalls(state.activeMessages, projectSourcesCount)` is non-empty when the user sends a new chat message, automatically record those pending calls as denied (with a note that the user sent a new message instead) before appending the new user message — or show a subtle composer hint while approval is pending.

---

### 10. [P3 Minor] Polish & Environmental Observations

1. **Instant height jump when approval cards resolve (`shot_07 → shot_09`, `shot_12 → shot_14`, `shot_17 → shot_19`):** Approving a card immediately unmounts ~200 px of height from `interactiveCalls`, causing a sudden scroll jump. Wrapping `interactiveCalls` or giving pending cards a smooth collapse exit (or keeping a brief settled transition) would soften the shift.
2. **Missing Shoelace icons on first paint frame (`shot_05`):** On the very first frame `Run Python` renders, the `shield-lock`, `play-fill`, and `x-circle` `sl-icon` slots are empty boxes until Shoelace fetches the SVG files from `assets/shoelace`. Preloading the handful of core approval/card SVGs (or ensuring browser HTTP caching headers on static assets) prevents the icon pop-in.
3. **Dev CSP inline-script error on load:** Both runs logged a CSP error (`Refused to execute inline script... sha256-Ot9IdMrOSXsgCrf7tkfYf8uFHMQvN3pjw/jRJMYYo7Q=`) from Stencil's dev-server live-reload snippet against `src/index.html`'s `script-src` policy (dev-only; production builds are unaffected).
4. **Cloud model thinking when pill is `Off`:** With `beam:cloud`, setting the composer thinking pill to `Off` still resulted in Ollama returning thinking tokens (`Thought for 5s`, `Thought for 2s`). Worth verifying separately whether `beam:cloud` ignores `think: false`.

---

## Recommended Implementation Order

1. **Phase 1 — Correctness & Workflow Integrity (Fixes #1, #2, #3, #5, #6)**
   - Fix Temporary Chat `submitUserAnswer` / `executeRemainingToolCalls` null `conversationId` bug (#1).
   - Reuse `workflowId` across `submitUserAnswer`, `resolveToolApproval`, and `continueWorkflow` so one prompt stays one assistant message (#3).
   - Accumulate `workDurationMs` across resumed execution segments and show explicit paused labels (`Waiting for your answer` / `Waiting for approval`) while interactive cards are pending (#6).
   - Suppress interactive cards while streaming (`isLive === true`) (#2) and suppress unstarted future tool steps while earlier tools are running (#5).
2. **Phase 2 — Step Lifecycle & Context Accuracy (Fixes #4, #8)**
   - Fold answered `ask_user` calls chronologically into `localmind-work-summary` with expandable Q&A detail (#4).
   - Evaluate `hasUntrustedContext` and resolved-step approval checks against live/step-ordered history instead of stale `getHistoryBeforeAssistant`, and deduplicate `add_memory`'s warning message (#8).
3. **Phase 3 — Animation & Card Polish (Fixes #7, #9, #10)**
   - Fix `localmind-agent-status` floating chevron + blank transition frames + bypass dwell delay on live→done/paused swaps (#7).
   - Harmonize card border/icon styling across `question-card`, `code-execution`, and `tool-approval-card`, and handle composer submissions during pending tool approvals (#9).
4. **Verification:**
   - Update and expand unit specs (`chat.service.spec.ts`, `tool-approval.spec.ts`, `workflow-view.spec.ts`, `localmind-work-summary.spec.tsx`, `localmind-agent-status.spec.tsx`, `localmind-message.spec.tsx`).
   - Run `npx.cmd stencil test --spec` and `npx.cmd stencil build`.
   - Re-run the headless Puppeteer audit script in **both** Regular Chat and Temporary Chat to verify visually via screenshots that every issue above is resolved.
