# LocalMind — LLM Response Display Modes (Verbose vs. Concise)

This document analyzes how LocalMind currently streams, groups, and renders multi-round LLM workflows and provides a complete architectural and UI/UX implementation blueprint for adding a **Response Display Mode** setting in **Settings → General**:

- **Verbose (current behavior):** Displays every step of the agent's workflow inline—collapsible `Thinking...` blocks, intermediate pre-tool commentary, tool-call indicators, expandable `Run Python/JavaScript` code execution cards, and the final answer.
- **Concise (new Gemini-style mode):** While the agent is working across one or more thinking/tool rounds, displays a **single live status line** that smoothly transitions through what the agent is currently doing (e.g., `Thinking...` → `Searching for "best ramen in Tokyo"...` → `Getting weather for Tokyo...` → `Writing response...`). Once the agent finishes all steps, the status line disappears and only the **final, clean, formatted response** (along with any user-facing deliverables such as images, diagrams, maps, or PDFs) is presented.

---

## Table of Contents

1. [How LocalMind Currently Renders Responses](#1-how-localmind-currently-renders-responses)
2. [UX & Behavioral Specification](#2-ux--behavioral-specification)
3. [Settings, Persistence & Internationalization](#3-settings-persistence--internationalization)
4. [Live Agent Activity State Machine](#4-live-agent-activity-state-machine)
5. [Extracting the Clean Final Response (Non-Destructive Grouping)](#5-extracting-the-clean-final-response-non-destructive-grouping)
6. [Single-Line Status Indicator Component Design](#6-single-line-status-indicator-component-design)
7. [Edge Cases & Interaction Matrix](#7-edge-cases--interaction-matrix)
8. [File-by-File Implementation Plan & Testing Strategy](#8-file-by-file-implementation-plan--testing-strategy)

---

## 1. How LocalMind Currently Renders Responses

Understanding the existing pipeline makes it clear why this feature can be built cleanly as a **presentation + live-status layer** without altering Ollama prompts or IndexedDB storage:

1. **Multi-round workflow (`src/services/chat.service.ts:80-467`):**
   - Each user prompt creates a single `workflowId = nanoid()` (`chat.service.ts:103`).
   - Up to `MAX_TOOL_EXECUTION_ITERATIONS = 5` tool rounds run inside `while (true)`.
   - Each round pushes a new `role: 'assistant'` `Message` with that `workflowId` to `state.activeMessages` and streams `thinking`, `content`, and `tool_calls` into ordered `MessagePart[]` (`chat.service.ts:535-556`).
   - When `tool_calls` are detected, `toolService.executeToolCalls()` (`src/services/tool.service.ts:10-143`) runs each tool sequentially, pushing `role: 'tool'` messages (with live `onProgress` updates for streaming tools) and returning generated `MessageAttachment[]`.
2. **Workflow grouping (`src/components/localmind-app/localmind-app.tsx:379-435`):**
   - `getDisplayMessages()` filters out `role: 'tool'` messages and merges all `role: 'assistant'` messages sharing a `workflowId` into one `groupedMessage`, concatenating `content`, `thinking`, `tool_calls`, `parts`, and `attachments`.
   - **Key observation:** Because `getDisplayMessages()` concatenates `message.content` from *every* round, pre-tool preamble text (e.g., *"Let me look that up for you..."* from round 1) is currently merged into the same `groupedMessage.content` as the final answer (from round 2+).
3. **Message rendering (`src/components/localmind-message/localmind-message.tsx:465-677`):**
   - Iterates `getMessageParts(this.message)` and renders every `thinking` (`<sl-details>`), `text` (Markdown), `tool_call` (`<div class="tool-indicator">`, `<localmind-question-card>`, or `renderCodeExecutionBlock`), and `map` (`<localmind-map>`), followed by `attachments` (generated images, Mermaid diagrams) and `<localmind-message-actions>`.
   - `localmind-message.tsx:235-318` already contains `getToolStatus(call: ToolCall)` which maps most tool names and arguments to human-readable status phrases!

---

## 2. UX & Behavioral Specification

### Mode Comparison

| Stage | **Verbose** (`'verbose'`) | **Concise** (`'concise'`) |
| --- | --- | --- |
| **Waiting for first token** | `<localmind-request-spinner>` (three bouncing dots) | Single-line status: `Thinking...` |
| **Model emits `thinking`** | Expandable `<sl-details summary="Thinking...">` streams live | Single-line status: `Thinking...` |
| **Model emits intermediate text before a tool call** | Rendered inline as Markdown immediately | Hidden; single-line status remains `Thinking...` (or `Working...`) |
| **Model calls 1+ tools in a round** | All tool badges / code-execution cards appear inline | Single-line status updates live as **each** tool executes: e.g., `Searching for "weather in Paris"...` → `Getting weather for Paris...` |
| **Tool emits `onProgress`** (e.g., image gen, upscaler, code exec, system info) | Shown inside code-execution card / tool message | Reflected on the single line (e.g., `Generating image (step 12/20)...`, `Running Python...`) |
| **Multi-round loop (rounds 2..5)** | All subsequent thinking, preambles, and tool calls append vertically | Same single line updates smoothly in place (`Thinking...` → next tool → `Drafting response...`) |
| **`ask_user` tool called** | `<localmind-question-card>` shown immediately | `<localmind-question-card>` shown immediately (workflow is paused awaiting user input); status line resumes after user answers |
| **Workflow completes** | Full trace stays visible above/around the final answer | Single-line status disappears; **only the final clean response** + user-facing deliverables (images, diagrams, maps, PDFs) fade in cleanly |
| **Historical messages when toggling setting** | Shows full stored trace | Instantly switches to clean final response only (zero data loss; toggling back to Verbose restores full trace) |

### Why Reveal Final Response After Workflow Completion (in Concise Mode)?
In Ollama's chat API, a model can emit a few tokens of text (e.g., *"I'll check both of those for you."*) and **then** emit `tool_calls` in the same round—you do not know whether a round's text is intermediate chatter or the final answer until that round finishes without `tool_calls` (or hits `done: true` with no `tool_calls` and no `isProgressOnlyResponse` retry).

Holding the message bubble hidden behind the single-line status (`Drafting response...` / `Writing response...`) until the workflow finishes guarantees:
1. No flickering/vanishing pre-tool preambles.
2. No half-finished continuation seams when `doneReason === 'length'` triggers automatic continuation.
3. The exact clean reveal requested: *status ticker while working → clean, complete, pretty response once done*.

*(Optional future enhancement: once a final round has emitted >120 characters with no tool calls, or on models without `tools` capability, you could optionally stream the final text directly; however, keeping the default strictly "status line → final clean response" is simpler, completely free of preamble flashes, and matches the requested specification.)*

---

## 3. Settings, Persistence & Internationalization

### 3.1 Type & Default Setting
- **File:** `src/types/interfaces.ts:154-195`
  Add a union type and field to `LocalMindSettings`:
  ```ts
  export type ResponseDisplayMode = 'verbose' | 'concise';

  export interface LocalMindSettings {
    // ...existing fields
    responseDisplayMode: ResponseDisplayMode;
  }
  ```
- **File:** `src/services/settings.service.ts:15-58, 76-154, 156-197`
  - Add `responseDisplayMode: 'verbose'` to `defaultSettings` (preserving current behavior as the backwards-compatible default, or `'concise'` if preferred).
  - Validate in `setupWatchers()`:
    ```ts
    const validResponseModes: ResponseDisplayMode[] = ['verbose', 'concise'];
    settingsState.responseDisplayMode = validResponseModes.includes(settingsState.responseDisplayMode)
      ? settingsState.responseDisplayMode
      : defaultSettings.responseDisplayMode;
    ```

### 3.2 Settings → General UI
- **File:** `src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx:12-123`
  - Include `responseDisplayMode: settingsState.responseDisplayMode || 'verbose'` in `componentWillLoad()` and `commitCurrentValues()`.
  - Add a new `.setting-card` right below the Language selector in `render()`:
    - **Title:** `Response display` (`settingTitleResponseDisplay`)
    - **Description:** `Choose whether to show thinking steps and tool calls inline (Verbose) or a single live status line until the final answer is ready (Concise).` (`settingDescriptionResponseDisplay`)
    - **Control:** `<sl-select>` with two `<sl-option>` items:
      - `value="verbose"` → `Verbose` (`responseModeVerbose`)
      - `value="concise"` → `Concise` (`responseModeConcise`)
    - On `onSlChange`, call `this.handleSettingChange('responseDisplayMode', value)` so changes preview immediately and persist on Save (matching Language and Instructions behavior).

### 3.3 Translations
- **File:** `src/services/i18n.service.ts`
  Add keys to `LocaleKey`, `translations.English`, and `translations.Romanian`:
  - `settingTitleResponseDisplay`: `'Response display'` / `'Afișarea răspunsului'`
  - `settingDescriptionResponseDisplay`: `'Show full reasoning and tool calls, or a single live status line until the final answer is ready'` / `'Afișează raționamentul și apelurile de instrumente, sau o singură linie de stare până la răspunsul final'`
  - `responseModeVerbose`: `'Verbose (show all steps)'` / `'Detaliat (arată toți pașii)'`
  - `responseModeConcise`: `'Concise (final answer only)'` / `'Concis (doar răspunsul final)'`

---

## 4. Live Agent Activity State Machine

To drive the single-line status accurately—including stepping through **individual** tool calls within a batch and surfacing live `onProgress` updates—add a lightweight, reactive `activeWorkflowStatus` field to the Stencil store (`src/store/store.ts`).

### 4.1 Store State Addition
- **Files:** `src/types/interfaces.ts` (`LocalMindState`), `src/store/store.ts`
  ```ts
  export type AgentActivityPhase =
    | 'starting'
    | 'thinking'
    | 'tool'
    | 'writing'
    | 'continuing';

  export interface AgentActivityStatus {
    workflowId: string;
    conversationId: string | null;
    phase: AgentActivityPhase;
    icon: string;
    parts: { text: string; emphasis?: boolean }[];
    stepCount: number;
    updatedAt: number;
  }
  ```
  Add `activeWorkflowStatus: AgentActivityStatus | null` to `LocalMindState` (initialized to `null`), with `storeService.setWorkflowStatus(status: AgentActivityStatus | null)`.

### 4.2 Shared Tool-Status Formatter (`src/utils/tool-status.ts`)
Extract `getToolStatus(call: ToolCall)` out of `src/components/localmind-message/localmind-message.tsx:235-318` into a reusable `src/utils/tool-status.ts` so both Verbose mode (`localmind-message`) and Concise mode (`ToolService` / `<localmind-agent-status>`) share one source of truth.

Also add explicit cases for the **4 tools currently missing** from `getToolStatus()` (which currently fall through to the generic `Running <name>...` default):

| Tool Name | Icon | Single-Line Status Phrase |
| --- | --- | --- |
| `execute_code` | `terminal` | `Running **Python** code...` / `Running **JavaScript** code...` |
| `install_code_module` | `box-seam` | `Installing **<package>**...` |
| `get_system_info` | `cpu` | `Inspecting system info...` |
| `render_diagram` | `diagram-3` | `Creating diagram **<title>**...` |

Add a companion `formatToolProgressStatus(call: ToolCall, progress: unknown)` helper so live progress events enrich the single line:
- `generate_image`: if progress reports `step`/`totalSteps` or `message`, show `Generating image (step 12/20)...` or `Editing image...`.
- `upscale_image`: if progress reports `percent`, show `Upscaling image (65%)...`.
- `execute_code`: show `Running Python code...` while `running: true`.
- `get_system_info`: if progress reports a stage/category, show `Checking hardware & GPU...`.

### 4.3 Lifecycle Transitions in `ChatService` & `ToolService`
Wire `storeService.setWorkflowStatus(...)` at five exact points:

1. **Workflow start (`chat.service.ts:165`, before `ollamaService.chat()`):**
   - Round 1: `{ phase: 'thinking', icon: 'stars', parts: [{ text: 'Thinking...' }] }`
   - Continuation round (`continuationAttempts > 0`): `{ phase: 'continuing', icon: 'arrow-repeat', parts: [{ text: 'Continuing response...' }] }`
   - Empty-response retry (`emptyResponseAttempts > 0`): `{ phase: 'thinking', icon: 'stars', parts: [{ text: 'Refining response...' }] }`
2. **During `readChatStream()` (`chat.service.ts:535-556`):**
   - On `json.message?.thinking`: ensure status is `Thinking...`.
   - On `json.message?.content` (first content token of a round):
     - If `toolExecutionIterations > 0` or the model has no `tools` capability, update status to `{ phase: 'writing', icon: 'pencil', parts: [{ text: 'Writing response...' }] }`.
     - If round 1 on a tool-capable model, keep `Thinking...` (or `Working...`) so we don't prematurely say `Writing response...` before a tool call.
3. **At the start of each tool in `ToolService.executeToolCalls()` (`tool.service.ts:21`):**
   - Immediately set status using `getToolStatus(call)` and increment `stepCount`.
   - Inside `publishProgress(progress)` (`tool.service.ts:45`), update status with `formatToolProgressStatus(call, progress)` if it yields a richer live label.
4. **When `ask_user` is encountered (`chat.service.ts:346`):**
   - Clear `activeWorkflowStatus` to `null` while waiting for the user to interact with `<localmind-question-card>`.
5. **In `executeWorkflow()`'s `finally` block (`chat.service.ts:436`) and `cancelWorkflow()` (`chat.service.ts:28`):**
   - Always reset `storeService.setWorkflowStatus(null)` so the status line can never get stuck on error, abort, or conversation switch.

---

## 5. Extracting the Clean Final Response (Non-Destructive Grouping)

**Critical architectural rule:** Never strip `thinking`, `tool_calls`, intermediate messages, or `tool` messages from IndexedDB or from `state.activeMessages`. Always preserve the full raw data and project a **Concise view** at display time!

### 5.1 Separating Intermediate Rounds from the Final Answer
In `localmind-app.tsx:379-435`, `getDisplayMessages()` currently groups all assistant messages with the same `workflowId` into one `groupedMessage`. We should extract this into a pure, unit-testable helper `src/utils/display-messages.ts`:

```ts
export function buildDisplayMessages(
  messages: Message[],
  mode: ResponseDisplayMode,
  activeWorkflowId: string | null,
): Message[]
```

**Algorithm for `mode === 'concise'`:**
For each `workflowId` group (ordered chronologically by round):
1. **If this workflow is currently running (`workflowId === activeWorkflowId`)**:
   - Check if the workflow has a pending unanswered `ask_user` tool call (via `getPendingAskUserMessage()`).
   - If **yes**: emit a minimal message containing ONLY the `ask_user` `tool_call` part so `<localmind-question-card>` renders immediately.
   - If **no**: **suppress** the in-progress assistant message bubble completely! Instead, `<localmind-app>` renders `<localmind-agent-status>` on that single line until the workflow finishes.
2. **If this workflow has completed**:
   - Find the index of the **last assistant message in the workflow that requested non-`ask_user` tools** (`lastToolRoundIndex`).
   - **Final text rounds** = all assistant messages in the workflow **after** `lastToolRoundIndex` (this naturally keeps all `doneReason === 'length'` continuation rounds while dropping pre-tool preamble rounds like *"Let me search for that..."*!).
     - *Fallback:* If the workflow ended at the 5-step tool limit or had no post-tool round (e.g., an error or attachment-only tool round), fall back to the last assistant message's text parts.
   - **Clean `parts` array** for the Concise message:
     - Keep ONLY `type === 'text'` parts from the **final text rounds**.
     - Keep ALL `type === 'map'` parts produced anywhere in the workflow (maps are user-facing deliverables!).
     - Keep `ask_user` `tool_call` parts ONLY if there is an unanswered question (once answered, hide the card or optionally keep answered cards—recommend keeping answered cards hidden in Concise mode for maximum cleanliness, or configurable).
     - **Omit** all `type === 'thinking'` parts, all non-`ask_user` `type === 'tool_call'` parts (badges & `execute_code` blocks), and all intermediate pre-tool `text` parts.
   - **Preserve deliverables & metadata:**
     - `content`: joined `text` parts from the final text rounds only (so Copy, Share, and Listen TTS only use the clean final response!).
     - `attachments` / `attachment`: all generated images, diagrams, and PDFs accumulated across the entire workflow.
     - `generationStats`: preserved from the final message (so the Stats popover still accurately reports `agentRounds`, `toolCalls`, tokens, and total duration).
     - `thinking`: `undefined`, `tool_calls`: `undefined` on the projected display object (leaving the underlying DB/store messages untouched).

### 5.2 Backwards Compatibility with Existing Conversations
Because older conversations in IndexedDB already store individual round messages with `workflowId` and `parts`, `buildDisplayMessages(..., 'concise', null)` automatically cleans up **all historical conversations** the instant the user switches to Concise mode—and switching back to Verbose immediately restores every thinking block, tool badge, and code execution block.

---

## 6. Single-Line Status Indicator Component Design

Create a dedicated Stencil component: `src/components/localmind-agent-status/localmind-agent-status.tsx` (+ `.css`).

### 6.1 Visual & Layout Specification
- **Structure:** A single horizontal flex row aligned where the assistant message will appear (inside `.messages-content`, replacing `<localmind-request-spinner>` when `responseDisplayMode === 'concise'` and `activeWorkflowStatus` is non-null):
  ```tsx
  <div class="agent-status-line" role="status" aria-live="polite" aria-atomic="true">
    <span class="agent-status-indicator" aria-hidden="true">
      <sl-icon name={this.status.icon}></sl-icon>
    </span>
    <span class="agent-status-text" key={this.statusKey}>
      {this.status.parts.map(part =>
        part.emphasis ? <strong>{part.text}</strong> : part.text
      )}
    </span>
  </div>
  ```
- **Single-line guarantee:**
  ```css
  .agent-status-line {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 0;
    min-height: 44px;
    max-width: 100%;
    color: #5f6368;
    font-size: 0.94rem;
    font-weight: 500;
  }

  .agent-status-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    animation: status-slide-in 200ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
  }
  ```
- **Subtle Gemini-style shimmer:** Apply a smooth `linear-gradient` text shimmer (`background-clip: text`) or a soft pulsing icon ring on `.agent-status-indicator`, with `@media (prefers-reduced-motion: reduce)` disabling animations cleanly.

### 6.2 Anti-Flicker Minimum Dwell Queue
Fast local tools (`calculator`, `convert_units`, `get_world_time`, `search_memories`) can finish in **5–20 ms**. Without smoothing, the single-line status would flash unreadably.
- Inside `<localmind-agent-status>`, keep a `displayedStatus` `@State()` with a **minimum dwell time of ~350 ms** (configurable):
  - When a new `status` prop arrives less than 350 ms after the previous change, queue it as `pendingStatus` and swap it in when the timer expires (always keeping only the *latest* pending status so it never falls behind).
  - When `status` becomes `null` (workflow finished), cancel any pending timer immediately so the final response appears with **zero artificial delay**!

### 6.3 Smooth Reveal of the Final Response
When the workflow finishes in Concise mode, `<localmind-agent-status>` unmounts and the completed `<localmind-message>` mounts in its place. Adding a subtle `220ms` opacity + `4px` upward fade-in on `.assistant-message.concise-reveal` gives a polished, intentional transition from the single status line to the final formatted response.

---

## 7. Edge Cases & Interaction Matrix

| Edge Case | Expected Behavior in Concise Mode |
| --- | --- |
| **`ask_user` clarifying question** | Status line clears; `<localmind-question-card>` appears immediately. When user submits an answer (via card or composer), status line resumes (`Thinking...`) until the final answer is ready. |
| **User clicks Stop / Cancel mid-workflow** | `chatService.cancelWorkflow()` aborts stream/tools and clears `activeWorkflowStatus = null`. If no final response was produced, nothing broken is left on screen. |
| **Error mid-workflow** (e.g., Ollama offline, tool fatal error, max tokens exceeded) | Status line clears immediately; error banner (`Alert.error`) and the final error message render clearly so the user knows what failed. |
| **5-step tool limit reached** (`chat.service.ts:359-378`) | Status line clears; the assistant's fallback message (*"I reached the five-step tool execution limit..."*) renders cleanly. |
| **Attachment-only or Map-only answer** (e.g., `generate_image` or `render_diagram` with empty text) | Even if `content` is empty, `buildDisplayMessages` keeps the message because `attachments.length > 0` or `mapWidgets.length > 0`, and `<localmind-message-actions>` should still be accessible. |
| **Retry most recent assistant reply** (`localmind-app.tsx:260-312`) | `retryMessage()` removes all messages with the target `workflowId` from UI & DB (`localmind-app.tsx:287-297`)—this works identically in Concise mode because the projected message retains the same `workflowId` and `id`. |
| **User switches conversation while generating** | `activeWorkflowStatus` checks `status.conversationId === state.activeConversationId` before rendering, and `handleConversationChangeEvent()` cancels the active workflow and clears `activeWorkflowStatus`. |
| **User toggles Verbose ↔ Concise mid-generation** | Because `settingsState` is a reactive Stencil store, `localmind-app` immediately switches between showing the live full trace vs. the single-line `<localmind-agent-status>` without interrupting the stream! |
| **Copy / Share / Listen (TTS)** | Because the Concise projected message sets `content` to the final clean text only, Copy, Share Card, and Piper TTS automatically skip pre-tool chatter and thinking blocks. |

---

## 8. File-by-File Implementation Plan & Testing Strategy

### Files to Create
1. `src/utils/tool-status.ts` — Shared `getToolStatus(call)` (all 23 tools) + `formatToolProgressStatus(call, progress)`.
2. `src/utils/display-messages.ts` — Pure `buildDisplayMessages(messages, mode, activeWorkflowId)` function handling both `'verbose'` and `'concise'` projections.
3. `src/components/localmind-agent-status/localmind-agent-status.tsx` & `.css` — Single-line animated live status indicator with anti-flicker dwell logic.

### Files to Modify
1. `src/types/interfaces.ts` — Add `ResponseDisplayMode`, `AgentActivityPhase`, `AgentActivityStatus`, `LocalMindSettings.responseDisplayMode`, and `LocalMindState.activeWorkflowStatus`.
2. `src/services/settings.service.ts` — Add `responseDisplayMode` default (`'verbose'`) and validation in `setupWatchers()`.
3. `src/services/i18n.service.ts` — Add English and Romanian strings for the new General setting.
4. `src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx` — Add the Response Display `<sl-select>` card and wire `componentWillLoad` / `commitCurrentValues`.
5. `src/store/store.ts` — Add `activeWorkflowStatus: null` and `setWorkflowStatus()` helper.
6. `src/services/chat.service.ts` — Emit `setWorkflowStatus()` transitions on workflow start, thinking, writing, continuation, `ask_user` pause, cancel, and `finally`.
7. `src/services/tool.service.ts` — Emit `setWorkflowStatus()` per tool call and on `publishProgress()`.
8. `src/components/localmind-app/localmind-app.tsx` — Replace inline `getDisplayMessages()` with `buildDisplayMessages(state.activeMessages, settingsState.responseDisplayMode, activeWorkflowId)`; render `<localmind-agent-status>` instead of `<localmind-request-spinner>` when in Concise mode.
9. `src/components/localmind-message/localmind-message.tsx` — Import `getToolStatus` from `src/utils/tool-status.ts` instead of duplicating it inline.

### Automated Tests to Add
1. `src/utils/display-messages.spec.ts`:
   - Verbose mode preserves thinking, intermediate text, tool calls, and maps identically to today.
   - Concise mode suppresses in-progress workflow messages (except pending `ask_user`).
   - Concise mode on completed multi-round workflows drops pre-tool preamble text, thinking, and tool calls, while preserving final answer text, continuation rounds, generated images, diagrams, PDFs, and map widgets.
   - Toggling between modes does not mutate the source `Message[]`.
2. `src/utils/tool-status.spec.ts`:
   - Verifies all 23 registered tools produce clear, non-generic single-line labels and handle missing/empty arguments gracefully.
3. `src/services/chat.service.spec.ts` & `src/services/tool.service.spec.ts`:
   - Verifies `state.activeWorkflowStatus` transitions (`Thinking...` → tool 1 → tool 2 → `Writing response...` → `null`) and resets to `null` on error, abort, and `ask_user`.
4. `src/services/settings.service.spec.ts` (or general settings spec):
   - Verifies `responseDisplayMode` defaults, persists to `localStorage`, and rejects invalid values.
