# LocalMind: Collapsed Agent Activity ("Worked for Xs")

**Status:** Research and plan only. No code has been changed.
**Audience:** The agent that will build this feature.
**Supersedes:** [`response-display-modes.md`](./response-display-modes.md). That earlier plan was never built. Its "Verbose vs. Concise" setting was **rejected** (see §1.2), and several of its line numbers and constants are now stale (for example, `MAX_TOOL_EXECUTION_ITERATIONS` no longer exists). Some ideas are reused here: the tool-status extraction, the anti-flicker dwell time, and the non-destructive display projection.

---

## Table of Contents

1. [Goal and confirmed product decisions](#1-goal-and-confirmed-product-decisions)
2. [Reference design (Antigravity / Copilot)](#2-reference-design-antigravity--copilot)
3. [How LocalMind renders a turn today](#3-how-localmind-renders-a-turn-today)
4. [Target UX specification](#4-target-ux-specification)
5. [Data model: splitting a workflow into steps and the final answer](#5-data-model-splitting-a-workflow-into-steps-and-the-final-answer)
6. [Live activity state (what the single line shows)](#6-live-activity-state-what-the-single-line-shows)
7. [Timing: "Worked for Xs" and "Thought for Xs"](#7-timing-worked-for-xs-and-thought-for-xs)
8. [Labels: present tense (live) and past tense (step rows) for all 31 tools](#8-labels-present-tense-live-and-past-tense-step-rows-for-all-31-tools)
9. [Components and styling](#9-components-and-styling)
10. [Animation specification](#10-animation-specification)
11. [Interactive cards, errors, and other edge cases](#11-interactive-cards-errors-and-other-edge-cases)
12. [File-by-file implementation plan](#12-file-by-file-implementation-plan)
13. [Testing plan and acceptance criteria](#13-testing-plan-and-acceptance-criteria)

---

## 1. Goal and confirmed product decisions

### 1.1 Problem

When you send a prompt such as `Run this python code: print("Hello from Python!")`, LocalMind currently shows every step inline, stacked vertically:

1. A bordered "THINKING..." `sl-details` card.
2. A large "Run Python" code-execution card (open by default).
3. A second "THINKING..." card.
4. The final answer.

The bouncing-dots spinner also stays under all of this until the turn finishes. Most users only care about the final answer, and the trace looks messy.

### 1.2 Decisions confirmed by the user

| # | Question | Decision |
| --- | --- | --- |
| 1 | New view only, or a setting? | **Replace it completely.** The new collapsed view is the only view. There is no setting and no "verbose" mode. |
| 2 | How should the final answer appear? | **Stream it live** under the status line as soon as the model writes text. If that round then calls a tool, the streamed text **moves into the hidden steps**. |
| 3 | Header for a thinking-only answer (no tools)? | **`Thought for Xs >`**, expandable to show the thinking. |
| 4 | Can the live line be clicked while the agent works? | **Yes.** Clicking it expands the step list, which keeps updating live, like Antigravity. |

### 1.3 Explicitly out of scope

The screenshot includes some Antigravity-only elements that should **not** be built:

- The `2/2 steps` counter and its circle icon.
- Nested group headers such as `Ran commands, edited files ⌄`. LocalMind has **one** level: the header, then a flat list of steps.
- File-edit rows (`Edited foo.tsx +1 -1`), file-type icons, and diff counts.

---

## 2. Reference design (Antigravity / Copilot)

What the attached screenshot shows, translated to LocalMind:

```
Worked for 48s ⌄                       ← header: muted grey, small chevron, no box or border
    Thought for 7s ›                   ← step rows: indented about 14px, muted grey, no cards
    Ran Python ›                       ←   rows with details have a › chevron that rotates to ⌄
    Thought for 4s ›
    Searched for "ramen tokyo"         ←   rows without details have no chevron
All three fixes are complete, …        ← final answer: normal text colour and size, directly below
```

Visual traits to copy:

- **No containers.** There are no backgrounds, borders, or left accent bars on the header or step rows. They are plain text lines.
- **Muted colour hierarchy.** The header and rows use a muted grey (`--lm-text-muted` / `--lm-text-secondary`). They brighten to `--lm-text-primary` on hover. The emphasised detail inside a label (a query, file, or language) is a step brighter and semi-bold, like the bold file names in the screenshot.
- **Small, light chevrons** after the label: `›` when collapsed and `⌄` when expanded, about 10–11px, with a rotation transition.
- **Compact vertical rhythm.** Rows are about 30–32px tall at about 14px font, with no gaps between them other than line height.
- The final answer keeps the normal assistant typography.

While the agent is working, Antigravity collapses everything into **one line** (`Thinking…`, then `Running …`, and so on) with a text shimmer. When the agent finishes, that line becomes `Worked for Xs`.

---

## 3. How LocalMind renders a turn today

All paths are relative to the repo root.

### 3.1 Workflow loop: `src/services/chat.service.ts`

- `executeWorkflow()` (about lines 316–945) creates **one `workflowId = nanoid()` per call** and captures `workflowStartedAt = performance.now()`.
- Inside `while (true)`, each **agent round**:
  - Pushes a new `role: 'assistant'` message with that `workflowId` (`pushMessageToUI`, about line 677).
  - Streams through `readChatStream()` (about lines 948–1093). This appends ordered `MessagePart`s (`thinking`, `text`, `tool_calls`) using `appendMessagePart()`, which merges consecutive `thinking` or `text` chunks.
  - Tool calls are split three ways. Some exceed a per-tool limit (`PER_TOOL_CALL_LIMITS`). Some pause the workflow (`ask_user`, or gated calls that need approval). The rest run immediately through `toolService.executeToolCalls()`.
  - The loop `break`s when the workflow pauses (approval or `ask_user`). It also stops at the turn budget (`MAX_AGENT_ROUNDS_PER_TURN = 12`, `MAX_TOOL_CALLS_PER_TURN = 20`), which sets `message.toolBudgetPaused`.
  - It `continue`s after tool rounds, after length-truncated output (`doneReason === 'length'`, up to 3 times), and once on empty or "progress-only" answers.
- On error, `Error: …` is **appended as a `text` part to the last workflow assistant message**. If no workflow output exists yet, a new assistant message is added instead.
- The `finally` block writes `generationStats.totalDurationSeconds = (performance.now() - workflowStartedAt) / 1000` onto the **last workflow assistant message that has `generationStats`**, then calls `onComplete()`.
- **Each continuation creates a new `workflowId`:** answering an `ask_user` question (`submitUserAnswer`), resolving an approval (`resolveToolApproval` → `executeWorkflow`), or pressing *Continue* after a budget pause (`continueWorkflow`). Each one shows as a **separate assistant bubble**.
- `resolveToolApproval(approved=true)` runs the approved tool under the **old** `workflowId`, outside `executeWorkflow`, and only then starts a new workflow.

### 3.2 Tool execution: `src/services/tool.service.ts`

- Tools run in sequence. Live progress (`onProgress`) creates or updates a `role: 'tool'` message (for example, `execute_code` sends `{ running: true, stdout… }`). The final result replaces that message's content.
- Tool messages carry `workflowId` and `name`, but **no call index**. Pairing a tool message with its call is done by `getToolCallResolutionMessage(messages, assistantMessage, callIndex)` in `src/utils/tool-approval.ts`.

### 3.3 Display grouping: `src/components/localmind-app/localmind-app.tsx`

- `getDisplayMessages()` (about lines 976–1048) drops `role: 'tool'` and compaction messages. It merges all assistant messages with the same `workflowId` into **one** display message by concatenating `content`, `thinking`, `tool_calls`, `parts`, and attachments. When a round ends with the same part type the next round starts with (for example, `thinking` followed by `thinking`), it joins them with `'\n\n'`. **This hides round boundaries**, so two separate "thoughts" become one part. The new step list must not depend on this merge (see §5).
- `render()` (about lines 1050–1160) maps display messages to `<localmind-message>` and passes:
  - `history={state.activeMessages}`.
  - `executionMessages`: all `execute_code` tool messages for the workflow. These are matched **by index**, which is fragile.
  - `isWritingAnswer={this.isWritingAnswer && isLast && role === 'assistant'}`.
- `<localmind-request-spinner requestIsPending={this.requestIsPending || isCompacting} label=…>` is rendered **after all messages for the whole duration of the workflow**. `requestIsPending` stays `true` until `onComplete`.
- `isWritingAnswer` and `requestIsPending` are component `@State`s. They are guarded by `this.requestId` in each handler: `handleSendPrompt`, `handleUserQuestionAnswered`, `handleToolApprovalDecided`, retry, edit, and continue.

### 3.4 Message rendering: `src/components/localmind-message/localmind-message.tsx`

- `renderPart()` renders:
  - `thinking` → `<sl-details summary="Thinking..." class="thinking-block">`, styled as a bordered card with an uppercase summary (`localmind-message.css`, "Thinking Block").
  - `text` → `<div class="assistant-response-content" innerHTML={MarkdownService.render(...)}>`.
  - `tool_call`:
    - `ask_user` → `<localmind-question-card>`. It shows a locked "selected answer" state once answered.
    - `execute_code` → `<localmind-code-execution>`. This is an `sl-details` that is **open by default** and includes the approval panel when needed.
    - `install_code_module` → `<localmind-package-install-approval>`.
    - Gated tools that need, are waiting for, or were denied approval → `<localmind-tool-approval-card>`.
    - Everything else → `<localmind-tool-indicator>`. This is a pill with a left accent bar. It contains `getToolStatus(call)`, a present-tense label table that **covers 24 of the 31 tools**.
  - `map` → `<localmind-map>`.
- Then come generated images, diagrams, the tool-budget banner, and `<localmind-message-actions>` (only when `message.content` is non-empty and not writing).
- `componentDidRender()` runs a per-token fade-in over all `.assistant-response-content` elements, using a diff of `previousResponseText`.
- Strings in the message components are **hard-coded English**. `i18n.service.ts` is only used by Settings.

---

## 4. Target UX specification

### 4.1 States of one assistant workflow bubble

```mermaid
stateDiagram-v2
    [*] --> Pending: user sends prompt
    Pending: Placeholder line ("Thinking…" / "Compacting context…")
    Pending --> Working: first assistant round pushed
    Working: Live line (ticker) + optional streaming answer below
    Working --> Working: thinking / tool / next round (line swipes to new label)
    Working --> Done: workflow finished
    Working --> Paused: ask_user or approval needed
    Paused: Header "Worked for Xs ›" + interactive card visible outside the collapse
    Done: Header "Worked for Xs ›" or "Thought for Xs ›" or no header, then the final answer
    Done --> Expanded: click header
    Expanded --> Done: click header
```

### 4.2 Walkthrough: `Run this python code: print("Hello from Python!")`

| Moment | What the user sees |
| --- | --- |
| Prompt sent, no tokens yet | `Thinking…` (shimmering) where the reply will appear. This replaces the bouncing dots. |
| Model streams `thinking` | `Thinking…` (no change, so no animation) |
| Model emits `execute_code` | Line swipes to `Running Python…` |
| Tool done, next round starts | Line swipes to `Thinking…` |
| Model streams final text | Line swipes to `Writing response…`. **The answer streams below it** with the existing per-token fade. |
| Workflow finishes | Line swipes one last time to **`Worked for 18s ›`** (no shimmer, static). The answer stays where it is. |
| User clicks the header | Chevron rotates to `⌄`. The steps expand (height animation): `Thought for 3s ›`, `Ran Python ›`, `Thought for 2s ›` |
| User clicks `Ran Python ›` | A compact code block with the code, its output, and `Exit code 0 · 41 ms` expands inline |

### 4.3 Header rules (completed workflow)

| Steps in the workflow | Header |
| --- | --- |
| Any tool step, or any intermediate-text step | `Worked for {duration}` |
| Only thinking step(s) | `Thought for {sum of thinking durations}` |
| No steps at all (plain answer from a non-thinking model) | **No header.** Only the answer is shown. |

`{duration}` format (see §7.3): `18s`, `1m 20s`, `1m`, `1h 20m`. Use a fallback with no duration when timing is unknown (for example, older messages): `Worked` / `Thought`.

### 4.4 Live line rules

- While the workflow is live, the header shows the **live label** (§6) in a ticker with a shimmer and a chevron.
- **Clicking it during work toggles the live step list.** The steps stream in real time: new rows append, and the current thinking row shows `Thinking…` with expandable streaming content. If the user leaves it expanded, it **stays expanded** after completion. The default is collapsed.
- If a live workflow has **no steps yet** but answer text is streaming (a plain answer from a model without thinking), hide the header line. If a tool call appears later, the line reappears; animate it in.

### 4.5 Final answer area

- Shown **below** the header, with no indentation and in normal styles.
- Contains: the final text (§5.2), `map` parts, generated images, diagrams, and PDF attachments. These are deliverables, so they are **never** hidden in steps.
- `<localmind-message-actions>` (copy, share, listen, stats, retry) keep working. Copy, share, and TTS should use **only the final answer text** (see §5.4).

---

## 5. Data model: splitting a workflow into steps and the final answer

### 5.1 Core rule

> **Final answer = every `text` part that comes *after the last `tool_call` part* in the workflow, in chronological order across rounds. Everything else (all `thinking`, all earlier `text`, all non-interactive `tool_call`s) becomes a step.**

This one rule covers all the important cases, both live and historical:

| Case | Result |
| --- | --- |
| Simple answer, no tools | All text is the answer. Thinking becomes a step. |
| Preamble text, then a tool call in the same round | The preamble comes before the last tool call, so it becomes a step. |
| **Live streaming:** text is streaming, then a `tool_call` arrives | The text was the answer, and now it becomes a step. This is the "move into hidden steps" behaviour from decision #2, and it needs no special code. |
| Length-continuation rounds (`doneReason === 'length'`) | All come after the last tool call, so they join into one answer. |
| `Error: …` appended to a tool round's message | Appended after that round's tool calls, so it is part of the **answer** and visible. |
| Progress-only retry (`"Let me…"`, then a retry round) | Both rounds are answer text. This matches today's behaviour and is acceptable. Optional refinement: drop a text-only round that `isProgressOnlyResponse()` would flag when a later round exists. |
| Budget pause / approval pause after a tool round | Empty answer. The header, banner, and cards are still shown. |

### 5.2 New pure helper: `src/utils/workflow-view.ts`

Build the view from the **raw per-round messages**, not from the merged display message, so round boundaries (separate thoughts) are kept.

```ts
import { Message, MessagePart, ToolCall, MapWidgetData } from '../types/interfaces';

export type ToolStepState = 'running' | 'done' | 'failed' | 'denied' | 'awaiting-approval';

export type WorkStep =
  | { kind: 'thinking'; key: string; content: string; durationMs?: number; live: boolean }
  | { kind: 'text'; key: string; content: string }                     // intermediate commentary
  | {
      kind: 'tool';
      key: string;
      call: ToolCall;                  // KEEP ORIGINAL OBJECT REFERENCE (see note)
      assistantMessage: Message;       // the round message that owns the call
      callIndex: number;
      resultMessage?: Message;         // role:'tool' message (may be a live progress message)
      state: ToolStepState;
    };

export interface WorkflowView {
  steps: WorkStep[];
  answerParts: MessagePart[];          // text (+ map) parts for the answer area, in order
  answerText: string;                  // joined answer text (used for copy/share/TTS)
  interactiveCalls: Array<{ call: ToolCall; assistantMessage: Message; callIndex: number }>; // ask_user + pending approvals
  hasToolOrTextSteps: boolean;
  thinkingDurationMs?: number;         // sum of thinking step durations, when all are known
}

export function buildWorkflowView(
  workflowMessages: Message[],         // assistant + tool messages of ONE workflowId, chronological
  history: Message[],                  // state.activeMessages (for resolution and approval lookups)
  options: { isLive: boolean; projectSourcesCount: number },
): WorkflowView;
```

Algorithm:

1. Walk the assistant messages of the workflow in order. For each one, walk `getMessageParts(msg)` and record `(msg, part, partIndexInMsg)`. Track `callIndex` per message by counting `tool_call` parts. The order matches `msg.tool_calls`; check with `msg.tool_calls.indexOf(part.call)`.
2. Find `lastToolCallPos`: the position of the last `tool_call` part, **excluding `ask_user`**. An `ask_user` call ends a workflow anyway, and its card is shown outside the collapse.
3. Classify each recorded part:
   - `thinking` → a `thinking` step. `live` is `true` when `isLive` holds and this is the very last part of the last round. `durationMs` comes from the part (§7.2).
   - `text`:
     - If it comes **after** `lastToolCallPos` → `answerParts`.
     - Otherwise → a `text` step. Skip parts that are only whitespace.
   - `tool_call`:
     - `ask_user` → `interactiveCalls`. It is always shown outside the collapse, answered or not.
     - If it is still **pending approval** (match against `getPendingApprovalCalls(history, projectSourcesCount)` by `assistantMessage.id` and `callIndex`) → `interactiveCalls`.
     - Otherwise → a `tool` step with `resultMessage = getToolCallResolutionMessage(history, msg, callIndex)` and `state` derived from it:
       - Result is missing, or its parsed JSON has `running: true` → `running`. If `isLive` is false, show `done`; the workflow was aborted.
       - Parsed JSON has `denied: true` → `denied`.
       - Parsed JSON has `error`, or `success === false` → `failed`.
       - Otherwise → `done`.
   - `map` → `answerParts`, which keeps maps visible.
4. Keys: use `${msg.id}:${partIndex}` so Stencil keeps row state, such as expansion, stable while streaming.

> [!IMPORTANT]
> Keep the **original `ToolCall` object references**. `localmind-message.getAssistantMessageForToolCall()` and `getToolCallResolutionMessage()` rely on `assistantMessage.tool_calls.includes(call)` / `indexOf(call)` identity. Do not clone calls when building steps.

> [!NOTE]
> This is a **display projection only**. Never strip `thinking`, `tool_calls`, intermediate messages, or tool messages from IndexedDB or `state.activeMessages`. Ollama context, retry, edit, compaction, and export must keep receiving the full raw data.

### 5.3 Where to call it

In `localmind-app.tsx`, keep `getDisplayMessages()` grouping, because message actions, stats, retry, and anchors rely on it. Pass the raw workflow messages to `<localmind-message>`:

```tsx
workflowMessages={message.workflowId ? state.activeMessages.filter(m => m.workflowId === message.workflowId && (m.role === 'assistant' || m.role === 'tool')) : [message]}
isWorkflowLive={Boolean(message.workflowId) && message.workflowId === state.activeWorkflowId}
```

`<localmind-message>` calls `buildWorkflowView(...)` in `render()`. This replaces the `executionMessages` index matching, which can be removed.

> [!TIP]
> For performance, compute the `workflowId → messages[]` map **once per app render** (one pass over `state.activeMessages`) instead of running `filter` for each message. This matters for long conversations (see `docs/analysis/performance-optimization.md`).

### 5.4 Copy / share / TTS content

Set the display message's `content` to `view.answerText` when it is non-empty. One way is to have `getDisplayMessages()` build the merged `content` using the same "after the last tool call" rule through a small exported helper (`getWorkflowAnswerText(workflowMessages)`), so `<localmind-message-actions>` (which reads `message.content`) automatically copies, shares, and reads only the final answer. Note: actions only render when `message.content` is truthy. Keep that behaviour for attachment-only answers, or relax it if needed.

---

## 6. Live activity state (what the single line shows)

### 6.1 Make "which workflow is live" explicit

`isWritingAnswer` on the last display message is **not reliable** for this. After you answer an `ask_user` question, `isWritingAnswer` is `true` while the last display message is still the **previous** workflow's bubble, until the new round is pushed. That bubble would wrongly show a live line.

Add to `LocalMindState` (`src/types/interfaces.ts`) and `src/store/store.ts`:

```ts
activeWorkflowId: string | null;          // workflow currently executing (rounds or approved tool run)
activeWorkflowStartedAt: number | null;   // Date.now() when it started (for live timing if ever needed)
```

Add a `storeService.setActiveWorkflow(id: string | null)` helper, and write it from these places:

| Where | Action |
| --- | --- |
| `chatService.executeWorkflow()`, right after `const workflowId = nanoid()` | `setActiveWorkflow(workflowId)` |
| `executeWorkflow()` `finally`, **only if** `state.activeWorkflowId === workflowId` | `setActiveWorkflow(null)`. Do this **before** `onComplete()`, so the final header appears in the same render as the end of `isWritingAnswer`. |
| `chatService.resolveToolApproval()` approved branch, around `toolService.executeToolCalls([targetCall]…)` | `setActiveWorkflow(assistantMessage.workflowId)`, then reset to `null` in its `finally` (guarded the same way) |
| `cancelWorkflow()` | `setActiveWorkflow(null)` |
| Conversation switch / `setActiveConversation` / temporary-chat reset in the store | Reset to `null` |

### 6.2 Deriving the live label from data (no extra status plumbing)

Derive the label **purely from the workflow's messages** instead of pushing status strings from the services. This survives re-renders and conversation switches without extra code:

```ts
// src/utils/workflow-view.ts
export type LiveActivity =
  | { kind: 'thinking' }
  | { kind: 'tool'; call: ToolCall; progress?: unknown }
  | { kind: 'writing' };

export function getLiveActivity(view: WorkflowView, lastRound: Message | undefined): LiveActivity
```

Rules, checked in order against the **last part of the last assistant round**:

1. No round yet, or the last round has no parts → `thinking`.
2. The last part is `thinking` → `thinking`.
3. The last part is `text` → `writing`.
4. The last part is a `tool_call`:
   - If the last `tool` step is `running` → `tool` (with `progress` taken from the parsed `resultMessage.content`).
   - If all calls in the round are resolved, the next round has not been pushed yet → `thinking`.

The resulting labels:

| Activity | Label |
| --- | --- |
| `thinking` | `Thinking…` |
| `tool` | `getToolLiveLabel(call, progress)`, for example `Running **Python**…` (see §8) |
| `writing` | `Writing response…` |

**Placeholder before the first round** (in `localmind-app.tsx`): render a standalone `<localmind-agent-status>` in place of `<localmind-request-spinner>` when either of these holds:

- `state.isCompacting`. Label: `Compacting context…`.
- `this.requestIsPending` and no display message has `workflowId === state.activeWorkflowId` yet (this includes the short gap before `activeWorkflowId` is set). Label: `Thinking…`.

When the first round is pushed, the placeholder unmounts and the message's own header ticker mounts showing the **same label**. To keep this seamless, both must render identically (same component and same left alignment), and the ticker must **not** run its "enter" animation on first mount (§10.2).

`localmind-request-spinner` then has no remaining usages (checked: it is only used in `localmind-app.tsx`). Delete it, or keep it for future use, and update `components.d.ts` and readme files accordingly.

### 6.3 Progress-enriched labels (optional, cheap)

The tool message holds the latest `onProgress` payload, so `getToolLiveLabel(call, progress)` can show more detail:

- `generate_image`: if the progress has `step` / `totalSteps`, show `Generating image (12/20)…`. Check the payload shape in `src/services/tools/generate-image.tool.ts` / `image-gen.service.ts`.
- `upscale_image`: show a percentage if the payload reports one.
- Everything else: the base label.

---

## 7. Timing: "Worked for Xs" and "Thought for Xs"

### 7.1 Workflow duration ("Worked for")

`generationStats.totalDurationSeconds` is ambiguous:

- For intermediate rounds, it is the **per-round** Ollama `total_duration`.
- Only the last round that has stats gets overwritten with the **workflow** wall time, in `finally`.

Add a dedicated, explicit field:

- **`src/types/interfaces.ts`**: add `workDurationMs?: number` to `Message`.
- **`chat.service.ts` `finally`**: next to the existing `totalDurationSeconds` update, set `workDurationMs = Math.round(performance.now() - workflowStartedAt)` on the **last assistant message of the workflow**, whether or not it has `generationStats`. Commit it to the DB. Errors are already caught there; reuse that `try`/`catch`.
- **`getDisplayMessages()`**: carry `workDurationMs` from the incoming message onto the grouped message (the latest value wins).
- **Read order** for the header:
  1. `workDurationMs`.
  2. The grouped `generationStats.totalDurationSeconds × 1000`, but only when `agentRounds > 1` or there was at least one tool step. For older data this was the workflow time.
  3. Otherwise, no duration (`Worked`).

Notes:

- Waiting time for approval or `ask_user` is **not** counted. Each workflow segment measures only its own run, which is the correct meaning of "worked".
- Time spent on auto-compaction inside `executeWorkflow` **is** counted. That is fine.
- `resolveToolApproval`'s approved tool run happens outside `executeWorkflow`, so it is not added to the old workflow's duration. This is acceptable. Optional: add its elapsed time to the old workflow's last message `workDurationMs`.

### 7.2 Thinking duration ("Thought for Xs")

Extend the thinking part type (this does not need a Dexie schema change, because `parts` is stored as a plain object):

```ts
export type MessagePart =
  | { type: 'thinking'; content: string; durationMs?: number }
  | ...
```

In `readChatStream()`:

- Track `thinkingRunStartedAt`:
  - For the **first** thinking run in a round, start it at the round's `startedAt` (the request start), so prompt processing counts as thinking, which matches what the user perceives.
  - For later runs, start it at the first thinking chunk of that run.
- When a non-thinking chunk (text or tool calls) arrives after a thinking run, **or** the stream ends, write `durationMs = now - thinkingRunStartedAt` onto that thinking part. It is always the last thinking part, since parts are appended in order. Include the updated `parts` in the same `updateMessageInUI` call.
- `appendMessagePart()` spreads `previousPart` when merging, so `durationMs` survives later merges. Make sure the merge **never resets** `durationMs`. Add a unit test for this.
- In `getDisplayMessages()`, the `'\n\n'` joiner between rounds also merges thinking parts. This does not affect the new step list, because §5.2 reads raw rounds. However, keep `durationMs` from being dropped there. If the merged content is still used anywhere, set it to the sum.

The step row shows `Thought for {format(durationMs)}`. If `durationMs` is missing (older messages), show `Thought`. A thinking step that is still live shows `Thinking…` with a shimmer.

The header `Thought for Xs` (§4.3) uses the **sum** of thinking durations. If any duration is missing, fall back to the workflow duration (§7.1). If that is also missing, show `Thought`.

### 7.3 Formatter: `src/utils/duration-format.ts`

```ts
export function formatWorkDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));   // never "0s"
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
// 400ms→"1s", 18_200→"18s", 80_000→"1m 20s", 60_000→"1m", 4_800_000→"1h 20m", 3_600_000→"1h"
```

---

## 8. Labels: present tense (live) and past tense (step rows) for all 31 tools

Move `getToolStatus()` from `localmind-tool-indicator.tsx` into **`src/utils/tool-status.ts`** and give it a tense parameter:

```ts
export type StatusPart = { text: string; emphasis?: boolean };
export interface ToolStatus { icon: string; parts: StatusPart[] }

export function getToolStatus(call: ToolCall, tense: 'present' | 'past' = 'present'): ToolStatus;
export function getToolLiveLabel(call: ToolCall, progress?: unknown): StatusPart[]; // present + "…"
```

Rules:

- Present tense ends with `…`. Past tense has **no** ellipsis.
- The `emphasis` part is the detail (query, URL, file, or language), using the same `getText()` trimming as today.
- Long details are cut off with a CSS **ellipsis** on the row (single line). Do not truncate in JS. Exception: shorten URLs to `host + path`.
- The `icon` field is kept for possible future use. The Antigravity look has **no icons** on rows, so do not render them.

| Tool | Live (present) | Step row (past) |
| --- | --- | --- |
| `search_web` | Searching for **{query}**… | Searched for **{query}** |
| `fetch_web_page` | Reading **{url}**… | Read **{url}** |
| `inspect_file` | Inspecting **{file_id}**… | Inspected **{file_id}** |
| `read_document` | Reading **{file_id}**… | Read **{file_id}** |
| `search_document` | Searching files for **{query}**… | Searched files for **{query}** |
| `query_tabular_data` | Querying **{file_id}**… | Queried **{file_id}** |
| `transcribe_media` | Transcribing **{file_id}**… | Transcribed **{file_id}** |
| `extract_video_frames` | Extracting frames from **{file_id}**… | Extracted frames from **{file_id}** |
| `extract_image_text` *(new)* | Reading text in **{image_id}**… | Read text in **{image_id}** |
| `reverse_image_search` *(new)* | Searching the web for **{image_id}**… | Searched the web for **{image_id}** |
| `search_place_by_query` | Finding places matching **{query}**… | Found places matching **{query}** |
| `search_nearby_places` | Finding nearby **{category}**… | Found nearby **{category}** |
| `get_weather` | Getting weather for **{location}**… | Got weather for **{location}** |
| `get_country_info` | Getting info on **{country_name}**… | Got info on **{country_name}** |
| `get_wikipedia_summary` | Looking up **{topic}**… | Looked up **{topic}** |
| `get_world_time` | Checking the time in **{timezone}**… | Checked the time in **{timezone}** |
| `get_crypto_price` | Checking the price of **{coin_id}**… | Checked the price of **{coin_id}** |
| `search_memories` | Searching your memories for **{query}**… | Searched memories for **{query}** |
| `get_all_memories` | Retrieving your saved memories… | Retrieved saved memories |
| `add_memory` | Saving a memory… | Saved a memory |
| `generate_pdf_report` | Generating a PDF about **{title}**… | Generated a PDF about **{title}** |
| `generate_image` | Generating an image of **{prompt}**… / Editing **{input_image}**… | Generated an image of **{prompt}** / Edited **{input_image}** |
| `upscale_image` | Upscaling image **{scale}x**… | Upscaled image **{scale}x** |
| `render_diagram` *(new)* | Creating diagram **{title}**… | Created diagram **{title}** |
| `calculator` | Calculating **{expression}**… | Calculated **{expression}** |
| `convert_units` | Converting **{from_unit}** to **{to_unit}**… | Converted **{from_unit}** to **{to_unit}** |
| `convert_timestamp_to_date` | Converting timestamp… | Converted timestamp |
| `get_user_latitude_and_longitude` | Getting your location… | Got your location |
| `get_system_info` *(new)* | Inspecting system info… | Inspected system info |
| `execute_code` *(new)* | Running **{Python/JavaScript}**… | Ran **{Python/JavaScript}** |
| `install_code_module` *(new)* | Installing **{package}**… | Installed **{package}** |
| `ask_user` | *(never a step; the card is shown outside)* | n/a |
| unknown / default | Running {name with spaces}… | Ran {name with spaces} |

**Result suffixes on step rows** (past tense only):

| State | Row appearance |
| --- | --- |
| `failed` | Append ` · failed` in `--lm-status-danger-text`, for example `Ran Python · failed`. For `execute_code` with a timeout, use ` · timed out`. |
| `denied` | Append ` · denied` in `--lm-text-muted`. |
| `running` | Present-tense label with a shimmer (only while the workflow is live). |

Keep `<localmind-tool-indicator>` working by having it import from `src/utils/tool-status.ts`. After this change it is no longer rendered by `localmind-message`, so it can be deleted along with its readme. The new step rows replace it.

---

## 9. Components and styling

### 9.1 New: `src/components/localmind-agent-status/` (live ticker)

A reusable single-line ticker, used by both the placeholder in `localmind-app` and the live header in the message.

```tsx
@Prop() label!: StatusPart[];      // e.g. [{text:'Running '},{text:'Python',emphasis:true},{text:'…'}]
@Prop() labelKey!: string;         // stable identity; change => animate (e.g. 'thinking', 'tool:<msgId>:<idx>', 'writing', 'done')
@Prop() shimmer: boolean = true;   // false for the final "Worked for Xs"
@State() current / outgoing        // two layers for cross-swipe
```

- Change detection uses `labelKey` only. Updating label text under the same key (for example, progress `12/20` → `13/20`) updates in place **without** animating.
- Anti-flicker dwell: each shown label stays at least **450ms**. While a label is dwelling, newer keys are queued, and only the **latest** queued key is kept. Fast tools such as `calculator` or `get_world_time`, which finish in 5–20ms, would otherwise flash.
- **Exception: completion is never delayed by more than the remaining dwell.** When the final `done` label arrives, swap to it as soon as the current dwell ends.
- `role="status"`, `aria-live="polite"`, `aria-atomic="true"`. Put the text in a visually hidden duplicate so screen readers do not read the animated outgoing layer.
- Clean up timers in `disconnectedCallback`.

### 9.2 New: `src/components/localmind-message/localmind-work-summary/` (header and steps)

```tsx
@Prop() steps!: WorkStep[];
@Prop() isLive!: boolean;
@Prop() liveLabel!: StatusPart[]; @Prop() liveLabelKey!: string;
@Prop() doneLabel!: string;           // "Worked for 18s" / "Thought for 7s" / "Worked"
@Prop() history: Message[] = [];      // passed through to code-execution step details
@Prop() codeExecutionSandboxMode
@State() expanded = false;
@State() expandedSteps: Set<string>;  // keyed by WorkStep.key (replace the Set to trigger re-render)
```

Structure:

```html
<div class="work-summary">
  <button class="work-header" aria-expanded="false" aria-controls="steps-…" onClick=toggle>
    <localmind-agent-status label=… labelKey=… shimmer={isLive}></localmind-agent-status>
    <sl-icon name="chevron-right" class="chevron"></sl-icon>
  </button>
  <div class="steps-collapse" data-open="false">      <!-- grid-rows 0fr→1fr animation -->
    <div class="steps-inner" id="steps-…">
      <!-- per step -->
      <div class="step">
        <button class="step-row" aria-expanded>Thought for 7s <sl-icon name="chevron-right" class="chevron"/></button>
        <div class="step-detail">…</div>
      </div>
    </div>
  </div>
</div>
```

- When the workflow finishes, the **same** `<localmind-agent-status>` receives `labelKey='done'`, `label=[{text: doneLabel}]`, `shimmer=false`. This gives the final swipe from `Writing response…` to `Worked for 18s` for free.
- The header is a real `<button>`: keyboard accessible, with `:focus-visible` using `--lm-focus-ring`.
- Use `chevron-right` from Shoelace's bundled Bootstrap icons, rotated 90° when expanded. Do **not** add Shoelace imports; `sl-icon` is already registered in `src/global/app.ts`.
- Step details:
  - **Thinking**: `innerHTML={MarkdownService.render(content)}` (same trust level as the answer). Style it muted and indented with a thin left rule, `max-height: 360px; overflow: auto`. A live thinking step streams its content when expanded.
  - **Intermediate text** step: rendered markdown, muted. **Not expandable**; the row *is* the text, clamped to 3 lines with `-webkit-line-clamp`, and clicking expands it to full.
  - **`execute_code`**: `<localmind-code-execution variant="step" …>` (see §9.4), passing `executionMessage={step.resultMessage}`, `assistantMessage`, and `callIndex`.
  - **`install_code_module`** and **resolved gated tools** (approved or denied): show their existing card **inside** the step detail, `<localmind-package-install-approval>` / `<localmind-tool-approval-card>`, which already show the resolved state. Pending ones are rendered outside (§11.1).
  - **Other tools**: no chevron and no detail (v1). *Optional v2:* a generic detail that shows the arguments as key/value pairs plus a short result summary.

### 9.3 Changes in `localmind-message.tsx`

New props: `workflowMessages: Message[]` and `isWorkflowLive: boolean`. Remove `executionMessages`.

New assistant render order:

1. `<localmind-work-summary>`. Render it if `steps.length > 0`, **or** if `isWorkflowLive` and there is no answer text yet. During the live no-step phase it shows `Thinking…` with zero steps; the chevron is hidden while `steps.length === 0`.
2. Interactive cards (`view.interactiveCalls`) → `<localmind-question-card>`, or the pending `<localmind-code-execution variant="card">` / `<localmind-package-install-approval>` / `<localmind-tool-approval-card>`. Reuse the existing branches in `renderPart()`, moved into a `renderInteractiveCall()` helper.
3. Answer parts: `text` → `.assistant-response-content` (keep this class; the token fade in `componentDidRender` queries it), and `map` → `<localmind-map>`.
4. Generated images, diagrams, the fullscreen diagram, and the tool-budget banner (unchanged).
5. `<localmind-message-actions>` (unchanged condition; `message.content` is now the answer-only text, §5.4).

- Remove the old `thinking` → `sl-details` branch and the default `<localmind-tool-indicator>` branch.
- **Token animation:** `componentDidRender()` only sees `.assistant-response-content` elements in the answer area. Intermediate text steps must use a **different** class (`.step-text`). Otherwise the diff would animate text in the collapsed list, or skip text when it moves out of the answer. When text moves from the answer into the steps, the answer text shrinks. The existing shared-prefix logic handles this (no animation on shrink). Then `previousResponseText` resets naturally.

### 9.4 Changes in `localmind-code-execution.tsx`

- Add `@Prop() variant: 'card' | 'step' = 'card'`.
- **`card`** is used **only** for the pending-approval state outside the collapse. Keep the current markup there, but restyle it to the softer look (§9.5).
- **`step`** removes its own `sl-details` and summary (the step row is the toggle). It renders one compact block:
  - A code area (highlighted, with the copy and download actions in a small top-right toolbar that appears on hover).
  - A divider.
  - An output area (stdout, stderr in danger colour, error).
  - A footer line in muted text, for example `Exit code 0 · 41 ms` / `Timed out` / `Running…` with a small `sl-spinner`.
  - Reuse the existing `renderExecutionOutput()` and `highlightCode()`.
- Default `isOpen` stays `true` for `card`. For `step`, it is irrelevant.

### 9.5 Styling tokens (match Antigravity, using existing theme variables)

Use **only** existing `--lm-*` variables so all themes work. Do not use hard-coded hex values.

```css
/* localmind-work-summary.css */
:host { display: block; }
.work-summary { margin: 0 0 6px; font-size: 0.875rem; line-height: 1.5; }

.work-header {
  all: unset; display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 0; cursor: pointer; color: var(--lm-text-muted); border-radius: 6px;
  transition: color 120ms ease;
}
.work-header:hover { color: var(--lm-text-primary); }
.work-header:focus-visible { outline: 2px solid var(--lm-focus-ring); outline-offset: 2px; }

.chevron { font-size: 0.7rem; transition: transform 160ms ease; opacity: 0.8; }
[aria-expanded='true'] > .chevron { transform: rotate(90deg); }

.steps-collapse { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 220ms cubic-bezier(.2,.7,.2,1); }
.steps-collapse[data-open='true'] { grid-template-rows: 1fr; }
.steps-inner { overflow: hidden; padding-left: 14px; }

.step-row {
  all: unset; display: flex; align-items: center; gap: 6px; min-height: 30px; max-width: 100%;
  color: var(--lm-text-muted); cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.step-row:hover { color: var(--lm-text-primary); }
.step-row strong { color: var(--lm-text-secondary); font-weight: 600; }
.step-row.static { cursor: default; }
.step-row.static:hover { color: var(--lm-text-muted); }
.step-suffix.failed { color: var(--lm-status-danger-text); }

.step-detail { margin: 2px 0 10px; }
.thinking-detail {
  padding: 2px 0 2px 12px; border-left: 1px solid var(--lm-border-subtle);
  color: var(--lm-text-muted); font-size: 0.8125rem; line-height: 1.6; max-height: 360px; overflow: auto;
}
.step-text { color: var(--lm-text-muted); font-size: 0.875rem; }

@media (prefers-reduced-motion: reduce) {
  .chevron, .steps-collapse { transition: none; }
}
```

Code-execution `step` variant:

```css
.code-step {
  border: 1px solid var(--lm-code-border); border-radius: 8px; background: var(--lm-code-bg); overflow: hidden;
  font-size: 0.8125rem; max-width: 100%;
}
.code-step pre { margin: 0; padding: 10px 12px; max-height: 280px; overflow: auto; }
.code-step .divider { border-top: 1px solid var(--lm-code-border); }
.code-step .footer { padding: 6px 12px; color: var(--lm-text-muted); font-size: 0.75rem; }
```

Remove the obsolete `.thinking-block` rules from `localmind-message.css`.

---

## 10. Animation specification

### 10.1 Label swipe (the "fade with a swiping effect")

The interpretation is a **vertical ticker**: the old label slides **up** and fades out while the new one slides **up from below** and fades in. Both layers overlap in one grid cell, so the line height never changes.

```css
/* localmind-agent-status.css */
:host { display: inline-block; min-width: 0; max-width: 100%; }
.ticker { display: inline-grid; overflow: hidden; vertical-align: bottom; max-width: 100%; }
.ticker > .layer { grid-area: 1 / 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.layer.enter { animation: ticker-in 300ms cubic-bezier(.2,.7,.2,1) both; }
.layer.exit  { animation: ticker-out 220ms cubic-bezier(.4,0,1,1) both; pointer-events: none; }

@keyframes ticker-in  { from { opacity: 0; transform: translateY(70%);  filter: blur(2px); } to { opacity: 1; transform: none; filter: none; } }
@keyframes ticker-out { from { opacity: 1; transform: none; filter: none; } to { opacity: 0; transform: translateY(-70%); filter: blur(2px); } }

/* Shimmer while live */
.layer.shimmer {
  background: linear-gradient(90deg,
    var(--lm-text-muted) 0%, var(--lm-text-muted) 40%,
    var(--lm-text-primary) 50%,
    var(--lm-text-muted) 60%, var(--lm-text-muted) 100%);
  background-size: 250% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: shimmer 1.8s linear infinite;
}
.layer.shimmer.enter { animation: ticker-in 300ms cubic-bezier(.2,.7,.2,1) both, shimmer 1.8s linear infinite; }
@keyframes shimmer { from { background-position: 125% 0; } to { background-position: -125% 0; } }

@media (prefers-reduced-motion: reduce) {
  .layer.enter, .layer.exit { animation-duration: 1ms; }
  .layer.shimmer { animation: none; color: var(--lm-text-muted); background: none; }
}
```

- The `exit` layer is removed on `animationend`, with a 260ms fallback timer in case `animationend` never fires (for example, when the tab is hidden).
- `<strong>` emphasis inside a shimmering layer: `background-clip: text` covers descendants' glyphs, so the shimmer runs across the emphasised words too.
- *Alternative, if the user prefers a horizontal swipe:* use `translateX(12px)` → `0` → `translateX(-12px)`. Keep the distance in one CSS custom property (`--lm-ticker-shift`) so it is easy to switch.

### 10.2 First mount

The ticker must **not** play `enter` on its first render. This lets the app-level placeholder hand over to the message header with no visible jump, and keeps historical messages from animating on load.

### 10.3 Expand and collapse

- The header and step chevrons rotate 90° over 160ms.
- The step list height animates with the `grid-template-rows: 0fr → 1fr` trick over 220ms.
- Step details use the same trick.

### 10.4 Header appear and disappear

When the live line has to appear or disappear (§4.4: a no-step live workflow that starts streaming text, then calls a tool), wrap it in the same `0fr/1fr` collapse so the answer below does not jump abruptly.

---

## 11. Interactive cards, errors, and other edge cases

### 11.1 Interactive cards stay outside the collapse

| Element | Placement |
| --- | --- |
| `ask_user` question card (pending **and** answered) | Below the header, above the answer. Always visible, because it is conversation context. |
| Pending approval for `execute_code` (`localmind-code-execution` with `pendingApproval`) | Outside the collapse until resolved. Then it moves into the steps as `Ran Python` / `Ran Python · denied`. |
| Pending `install_code_module` / gated tool approval cards | Same as above. |
| Tool budget banner (`toolBudgetPaused` + **Continue**) | Unchanged, below the answer area. |

While a workflow is paused (`activeWorkflowId` is `null`, so not live), the header already reads `Worked for Xs`, which is correct. After approval, `resolveToolApproval` runs the tool under the old workflow and sets `activeWorkflowId` back to it (§6.1). The old bubble's header briefly turns live (`Running Python…`). The new workflow then starts its own bubble with its own placeholder and header.

### 11.2 Edge-case matrix

| Case | Expected behaviour |
| --- | --- |
| User presses **Stop** mid-workflow | `cancelWorkflow()` sets `activeWorkflowId = null`. `finally` still records `workDurationMs` (abort `return`s still pass through `finally`). The header becomes `Worked for Xs`. Any `running` tool step shows as `done`/neutral, not spinning (§5.2 rule). Partial answer text stays visible. |
| Error mid-workflow | `Error: …` is appended after the last tool call, so it shows in the **answer** area (§5.1). The `Alert.error` toast still shows. |
| Error before any output | `addMessage('Error: …')` creates an assistant message with no `workflowId`. There is no header; it renders as a plain answer. |
| Plain model (no tools, no thinking) | Placeholder `Thinking…`, then the header hides as soon as text streams. No header at the end. |
| Thinking-only model | Live `Thinking…` → `Writing response…` → `Thought for 7s ›`. |
| Model emits text **after** a `tool_call` in the same round | Counted as answer. This is acceptable, and Ollama normally emits tool calls last. |
| Multiple tools in one round | One step row per call, in order. The live line steps through each (`Searching…` → `Getting weather…`), using the dwell queue. |
| Very fast tools (5–20ms) | The 450ms dwell keeps labels readable. Completion is never delayed by more than the remaining dwell. |
| Retry (`retryMessage`) / edit & regenerate | No change. Both work by `workflowId` / message id, which the display message keeps. |
| Conversation switch while generating | `activeWorkflowId` is reset, and the other conversation's messages have different workflow ids. No ghost live lines. |
| Temporary chat | Same behaviour. Nothing is persisted, but `workDurationMs` lives in UI state. |
| Historical conversations (before this feature) | Rendered with the new view right away. No thinking durations → `Thought`. The workflow duration falls back to `totalDurationSeconds` or `Worked` (§7.1). |
| Compaction divider anchored to a message | Unaffected. Anchoring uses display message ids. |
| Search highlight (`highlighted`) / scroll to message | Unaffected. Optional: if a search hit is inside step content, auto-expand the summary. Check `conversation-search.service.ts` for how hits are located. |
| Chat export (`src/utils/chat-export.ts`) | Unchanged. It exports raw data. |
| Auto-scroll | Expanding steps must **not** call `chatService.scrollToBottom()`. Streaming continues to call it as today. |
| Very long thinking/output | Detail panels are capped (`max-height` + scroll), so expanding never pushes the answer off-screen by thousands of pixels. |

---

## 12. File-by-file implementation plan

### Create

| File | Purpose |
| --- | --- |
| `src/utils/workflow-view.ts` (+ `.spec.ts`) | `buildWorkflowView()`, `getLiveActivity()`, `getWorkflowAnswerText()` (§5, §6.2) |
| `src/utils/tool-status.ts` (+ `.spec.ts`) | `getToolStatus(call, tense)`, `getToolLiveLabel(call, progress)` for all 31 tools (§8) |
| `src/utils/duration-format.ts` (+ `.spec.ts`) | `formatWorkDuration()` (§7.3) |
| `src/components/localmind-agent-status/localmind-agent-status.tsx` / `.css` / `readme.md` | Ticker with swipe, shimmer, dwell queue (§9.1, §10) |
| `src/components/localmind-message/localmind-work-summary/localmind-work-summary.tsx` / `.css` / `readme.md` (+ `.spec.tsx`) | Header and collapsible step list (§9.2) |

### Modify

| File | Change |
| --- | --- |
| `src/types/interfaces.ts` | Add `durationMs?` to the thinking `MessagePart`. Add `workDurationMs?` to `Message`. Add `activeWorkflowId` and `activeWorkflowStartedAt` to `LocalMindState`. |
| `src/store/store.ts` | Initial `activeWorkflowId: null` / `activeWorkflowStartedAt: null`. Add `setActiveWorkflow()`. Reset on conversation switch and temporary-chat reset. |
| `src/services/chat.service.ts` | `setActiveWorkflow` in `executeWorkflow` (start and `finally`, guarded), in `resolveToolApproval` (approved run), and in `cancelWorkflow`. Write `workDurationMs` in `finally`. Track thinking `durationMs` in `readChatStream`. |
| `src/utils/message-parts.ts` | Make sure `appendMessagePart` keeps `durationMs` (it already does via spread; add a test). |
| `src/components/localmind-app/localmind-app.tsx` | Build the `workflowId → messages` map once per render. Pass `workflowMessages` and `isWorkflowLive`; drop `executionMessages`. Carry `workDurationMs` in `getDisplayMessages()`. Set grouped `content` to the answer-only text (§5.4). Replace `<localmind-request-spinner>` with the placeholder `<localmind-agent-status>` (§6.2). |
| `src/components/localmind-message/localmind-message.tsx` / `.css` | New render order (§9.3). Remove the old thinking and tool-indicator branches, the `.thinking-block` CSS, and the `executionMessages` prop. |
| `src/components/localmind-message/localmind-code-execution/*.tsx/.css` | `variant: 'card' \| 'step'` and the compact step styling (§9.4). |
| `src/components/localmind-message/localmind-tool-indicator/*` | Import from `utils/tool-status.ts`, or delete if unused. |
| `src/components/localmind-request-spinner/*` | Delete if unused (only `localmind-app` used it). |
| `src/components.d.ts`, component `readme.md` files | Regenerated by the Stencil build. Commit the results. |
| Existing specs: `localmind-message.spec.tsx`, `localmind-app.spec.tsx`, `tool.service.spec.ts`, `store.spec.ts` | Update expectations that rely on `sl-details.thinking-block`, `localmind-tool-indicator`, `executionMessages`, or `localmind-request-spinner`. |

> [!NOTE]
> Per `AGENTS.md`: every new component uses the `localmind-` prefix, Shadow DOM, and an explicit `h` import, and removes listeners and timers in `disconnectedCallback`. Do **not** add new Shoelace side-effect imports, because `sl-icon` and `sl-spinner` are already registered. Keep `noUnusedLocals` and `noUnusedParameters` clean. Format with `.prettierrc.json`. Specs use `@jest/globals`.

### Suggested order of work

1. Utilities and their unit tests (`duration-format`, `tool-status`, `workflow-view`).
2. Data and service changes (`interfaces`, `store`, `chat.service` timing and active workflow).
3. `localmind-agent-status` (ticker) in isolation.
4. `localmind-work-summary` and the `localmind-code-execution` step variant.
5. Wire `localmind-message` and `localmind-app`. Remove the spinner and the old branches.
6. Update existing specs. Run `npx.cmd stencil test --spec` and `npm run build`.
7. Manual QA (§13.3).

---

## 13. Testing plan and acceptance criteria

### 13.1 Unit tests (`npx.cmd stencil test --spec`)

**`workflow-view.spec.ts`**

- Plain answer → no steps; all text in `answerParts`.
- Thinking, then text → 1 thinking step; the text is the answer.
- Round 1 `[thinking, text "Let me run it", tool_call execute_code]` + tool message + round 2 `[thinking, text answer]` → steps `[thinking, text, tool(done), thinking]`, answer = round 2 text.
- Live: the last round is `[text…]` (answer), then `tool_call` is appended → that text moves to the steps.
- Length continuation: two trailing no-tool rounds → both are in the answer.
- Error text appended after a tool call → in the answer.
- `ask_user` → in `interactiveCalls`, not in the steps, and does not count as "last tool call".
- Pending approval → in `interactiveCalls`. After a denied result → a step with `state: 'denied'`.
- Tool result `{running:true}` → `running` when live, `done` when not live. `{error}` → `failed`.
- `map` parts are always in `answerParts`.
- Call object identity is kept (`step.call === assistantMessage.tool_calls[i]`).
- `getLiveActivity` for each rule in §6.2.

**`tool-status.spec.ts`**

- All 31 registered tool names (iterate `AVAILABLE_TOOLS` from `src/services/tools/index.ts`) produce a non-default label in both tenses, except `ask_user`.
- Missing or empty arguments fall back cleanly.
- Present tense ends with `…`; past tense does not.

**`duration-format.spec.ts`**

- The examples in §7.3, including 0ms → `1s` and boundaries at 59.6s, 60s, and 3600s.

**`chat.service.spec.ts`** (or the existing service spec patterns)

- `activeWorkflowId` is set during the workflow and cleared on finish, error, and abort.
- `workDurationMs` is written to the last workflow assistant message.
- A thinking part gets `durationMs` when text follows it and when the stream ends.

**`localmind-work-summary.spec.tsx`**

- Collapsed by default. A header click toggles `aria-expanded` and shows rows.
- Done label vs. live label.
- Rows without details have no chevron.
- Thinking rows show `Thought for Xs`.

**`localmind-agent-status.spec.tsx`**

- No enter animation on first render.
- Key change → two layers, then one.
- Dwell queue keeps only the latest label (use Jest fake timers).

**`localmind-message.spec.tsx`**

- The answer renders outside `localmind-work-summary`.
- The question card is visible while collapsed.
- No `.thinking-block` is left.

### 13.2 Acceptance criteria

1. For `Run this python code: print("Hello from Python!")`, the user sees **one** line that goes `Thinking…` → `Running Python…` → `Thinking…` → `Writing response…`, each change using the swipe and fade animation. The line then becomes `Worked for Ns ›` with the answer below it. No cards, borders, or bouncing dots appear during or after.
2. Clicking `Worked for Ns ›` rotates the chevron to `⌄` and reveals `Thought for …`, `Ran Python`, `Thought for …`. Clicking `Ran Python ›` shows the code, the output, and the exit code.
3. Clicking the line **during** work shows the steps updating live.
4. Durations format as `18s`, `1m 20s`, `1h 20m`.
5. Thinking-only answers show `Thought for Xs ›`. Plain answers show no header.
6. Question cards, approval prompts, maps, images, diagrams, PDFs, the budget banner, and message actions all remain visible and working.
7. Old conversations render in the new style without errors.
8. Copy, Share, and Listen use only the final answer text.
9. `prefers-reduced-motion` disables the swipe, shimmer, and height animations.
10. `npm run build` passes with no unused-locals errors, and all specs pass.

### 13.3 Manual QA scenarios

- **Python run** (the example above), both with a thinking-capable model and without.
- **Multi-tool:** "What's the weather in Paris and Tokyo, and the time in both?" Several tools in one round, plus fast tools (checks the dwell).
- **Web search, then fetch, then answer:** checks preamble text moving into the steps.
- **`ask_user` flow:** the card is visible, you answer, and the new bubble shows its own placeholder and live line.
- **Approval flow** (untrusted context + `execute_code`): the pending card is outside the collapse; approve it; the old bubble briefly goes live; the step moves inside.
- **Image generation** with a progress label, and an attachment-only answer.
- **Stop** mid-tool; **error** mid-workflow (for example, stop Ollama between rounds).
- **Long run** (more than 60s) to check the `1m Ns` format; switch conversations mid-run.
- Light and dark themes, plus any custom theme plugins, to confirm only `--lm-*` tokens are used.
