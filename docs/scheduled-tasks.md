# LocalMind Scheduled Tasks & Reminders — Implementation Specification

> **Document Purpose**: Complete architectural and behavioral specification for implementing scheduled tasks, reminders, and condition watches in LocalMind. Intended as a direct handoff guide for an implementing agent.

---

## 1. Overview & Goals

Allow LocalMind to schedule future autonomous agent turns inside an existing saved conversation, evaluate conditions or fetch updates at the scheduled time, optionally reschedule itself silently until a condition is met, and notify the user when findings are ready. Clicking a notification focuses LocalMind and jumps directly to the conversation and newly delivered assistant response.

### Target User Flows

1. **Condition Watch (Self-Rescheduling)**
   - **User**: *"Can you please announce me when the hot water comes back in Dristor, Bucharest?"*
   - **Assistant**: Checks current status/schedule if helpful, calls `schedule_task(...)`, and replies *"Sure! I'll keep checking and notify you when it's back."* An inline **Scheduled Task** card renders in the reply.
   - **30–60 min later (silent check)**: LocalMind runs an unattended check in the background, sees hot water is still off (e.g. ETA updated to 22:00), and calls `reschedule_check(nextRunAt, note)`. No message is added to the chat; the check and note are recorded in the task's check log.
   - **2 hours later (delivery)**: LocalMind checks again, confirms hot water is restored, and writes a normal assistant response. The response is persisted in the conversation, the task is marked `completed`, and the user receives a notification (OS notification if away, or unread badge + clickable toast if active in another chat). Clicking it opens the conversation at the new reply.

2. **Smart Relative Timing**
   - **User**: *"Can you please tell me the results for the football match X vs Y after it's finished?"*
   - **Assistant**: Uses web search to find the kickoff time, estimates full time (e.g. kickoff + 2 hours), and calls `schedule_task(...)` for that timestamp.
   - **At kickoff + 2h**: Runs in the background. If the match went to extra time, the assistant calls `reschedule_check` for +20 minutes; once finished, it posts the final score and notifies the user.

3. **Simple One-Shot Reminder**
   - **User**: *"Remind me at 18:00 to take the laundry out."*
   - **Assistant**: Calls `schedule_task(...)` with `nextRunAt` at 18:00 local time. At 18:00, LocalMind posts the reminder message and notifies the user.

### v1 Scope & Explicit Non-Goals

| In Scope (v1) | Out of Scope (v1) |
| --- | --- |
| Browser-executed scheduler (runs while any LocalMind tab is open, including backgrounded tabs) | Backend Python agent loop / execution with browser completely closed |
| Missed/overdue catch-up when the app is reopened | Recurring cron schedules (e.g., *"every Monday at 8:00"*) |
| Single self-rescheduling primitive covering one-shots, relative timing, and condition watches | Executing scheduled tasks inside Temporary Chats |
| Background execution against non-open conversations without disturbing the active UI | `ntfy` push delivery implementation (designed as a clean extension seam only) |
| OS notifications (when away) + sidebar unread badge & clickable toast (when active in-app) | Manual "New task" creation form in Settings (tasks are created via chat tool, managed in Settings & inline cards) |
| Unified Settings + Task Management tab inside `localmind-settings` | |

---

## 2. High-Level Architecture

```mermaid
flowchart TD
    User["User Chat Turn"] --> ChatSvc["ChatService (Per-Run WorkflowExecutionContext)"]
    ChatSvc --> Tools["ToolService + 5 Scheduling Tools"]
    Tools --> TaskSvc["ScheduledTaskService (Leader-Elected Scheduler)"]
    TaskSvc <--> DB[("Dexie LocalMindDB v5 (scheduledTasks, conversations, messages)")]
    TaskSvc <--> Sync["BroadcastChannel + Web Locks (Multi-Tab Sync)"]

    TaskSvc -->|"Task due (single background queue)"| ChatSvc
    ChatSvc -->|"reschedule_check called"| TaskSvc
    ChatSvc -->|"Normal reply / Expiry / Failure / Approval needed"| DB
    ChatSvc --> Notify["NotificationDispatcher"]

    Notify -->|"Away (hidden/unfocused)"| OSNotif["BrowserNotificationChannel (NotificationService)"]
    Notify -->|"In-app (other chat)"| InApp["InAppNotificationChannel (Unread Badge + Clickable Toast)"]
    Notify -.->|"Future seam"| Ntfy["NtfyNotificationChannel (Flask Proxy + secrets_store)"]

    OSNotif -->|"Click -> focus + deep link"| App["localmind-app (searchConversationSelected flow)"]
    InApp -->|"Click toast / sidebar row"| App
```

### Key Architectural Principles

1. **Per-run `ChatService` isolation**: Replace `ChatService`'s implicit dependency on `state.activeConversationId` / `state.activeMessages` with an explicit `WorkflowExecutionContext`. Background scheduled runs read/write Dexie directly and mirror updates into live store state *only* when the target conversation is currently open.
2. **Single self-rescheduling primitive**: Every scheduled task has a single `nextRunAt` timestamp. During a scheduled run, the model is given a run-only `reschedule_check` tool. Calling it logs a silent check and updates `nextRunAt` without writing to the conversation; producing a normal final response delivers the message and completes the task.
3. **Zero chat pollution for silent checks**: Intermediate "not yet" checks are stored strictly in `task.checkLogs` (and summarized into subsequent hidden trigger prompts), never as chat messages.
4. **Safe unattended tool execution**: Unattended runs strip `ask_user` and always-approval tools. Conditional approvals pause cleanly with an `"Action needed"` notification and render the existing approval card inside the conversation.
5. **Multi-tab safety**: Only one open browser tab owns the scheduler timer loop via the Web Locks API; all state changes propagate across tabs via `BroadcastChannel`.

---

## 3. Data Model & Persistence (Dexie Schema v5)

### 3.1 New & Updated TypeScript Interfaces (`src/types/interfaces.ts`)

```ts
export type ScheduledTaskStatus =
  | 'scheduled'         // Waiting for nextRunAt
  | 'running'           // Currently executing a check
  | 'awaiting_approval' // Paused waiting for user to resolve a conditional tool approval in chat
  | 'paused'            // Manually paused by user
  | 'completed'         // Delivered final result to chat
  | 'expired'           // Reached expiresAt, maxChecks, or missed overdue grace window
  | 'failed'            // Exhausted retries or no compatible model available
  | 'cancelled';        // Cancelled by user, chat tool, or conversation/message cleanup

export interface ScheduledTaskCheckLog {
  id: string;
  attempt: number;
  checkedAt: number;
  durationMs?: number;
  outcome: 'rescheduled' | 'delivered' | 'awaiting_approval' | 'failed' | 'expired';
  nextRunAt?: number;
  note?: string;       // Model-provided summary carried forward to future silent checks
  error?: string;
  modelUsed?: string;
  costUsd?: number;    // Estimated/actual cloud cost for this check, if cloud model
}

export interface ScheduledTask {
  id: string;
  conversationId: string;
  projectId?: string | null;
  sourceMessageId: string;          // Assistant message that created this task
  sourceWorkflowId?: string;
  title: string;                    // Short human label, e.g. "Hot water in Dristor"
  prompt: string;                   // Self-contained instructions for what to check/do
  condition?: string;               // Optional completion condition for watches
  isConditionWatch: boolean;        // True if task may reschedule itself until condition met
  status: ScheduledTaskStatus;
  createdAt: number;
  updatedAt: number;
  nextRunAt: number;                // Epoch ms of next scheduled trigger
  lastRunAt?: number;
  expiresAt: number;                // Epoch ms deadline after which task expires
  checkCount: number;               // Number of executed attempts so far
  maxChecks: number;                // Effective cap for this task (respects local/cloud defaults)
  minIntervalMs: number;            // Minimum allowed spacing between checks
  consecutiveFailures: number;      // For exponential backoff retries (resets on non-error run)
  modelName: string;                // Pinned Ollama model name at creation time
  thinkingLevel: ThinkingLevel;     // Pinned thinking level at creation time
  isCloudModel: boolean;            // True if pinned model is Ollama Cloud
  pendingApprovalMessageId?: string;// Set while status === 'awaiting_approval'
  deliveredMessageId?: string;      // Final assistant message ID posted on completion/expiry
  lastError?: string;
  checkLogs: ScheduledTaskCheckLog[];
}

export interface ScheduledRunMetadata {
  taskId: string;
  taskTitle: string;
  triggeredAt: number;
  outcome: 'delivered' | 'expired' | 'failed' | 'awaiting_approval';
  totalChecks: number;
  silentChecksSummary?: Array<{
    checkedAt: number;
    note?: string;
  }>;
}
```

#### Additions to Existing Interfaces

1. **`Message`** (`src/types/interfaces.ts`):
   - `scheduledTaskId?: string;` — Links a delivered/expiry/approval assistant message to its `ScheduledTask`.
   - `scheduledRunMeta?: ScheduledRunMetadata;` — Drives the subtle `Scheduled follow-up · HH:MM` pill and expandable check-summary drawer on assistant messages.
   - `createdScheduledTaskIds?: string[];` — Optional fast lookup of tasks created during this message/workflow so `localmind-message` can render inline `localmind-scheduled-task-card` widgets directly.

2. **`Conversation`** (`src/types/interfaces.ts`):
   - `hasUnreadUpdate?: boolean;` — True when a background scheduled run delivered a message (or requires approval/notified expiry) while the user was not viewing this conversation.
   - `unreadCount?: number;` — Count of unread scheduled updates in this conversation (cleared to `0` / `false` when opened).
   - `lastViewedAt?: number;` — Timestamp of last time the user actively viewed this conversation.

3. **`LocalMindState`** (`src/types/interfaces.ts` & `src/store/store.ts`):
   - `scheduledTasks: ScheduledTask[];` — Reactive cache of tasks (kept in sync with Dexie & `BroadcastChannel`).
   - `runningScheduledTaskId: string | null;` — ID of the currently executing background/scheduled task (if any).
   - `runningScheduledConversationId: string | null;` — Conversation ID of the running scheduled task (used to show subtle running indicator and support live UI attach).

4. **`LocalMindSettings`** (`src/types/interfaces.ts` & `src/services/settings.service.ts`):
   - `scheduledTasksEnabled: boolean;` (default: `true`)
   - `scheduledTaskMinIntervalMinutes: number;` (default: `5`, range `1–120`)
   - `scheduledTaskMaxChecks: number;` (default: `24`, range `1–100`)
   - `scheduledTaskDefaultExpiryHours: number;` (default: `24`, range `1–168`)
   - `scheduledTaskOverdueGraceHours: number;` (default: `24`, range `1–168`)
   - `scheduledTaskCloudMaxChecks: number;` (default: `6`, range `1–24`)
   - `blockScheduledTasksOnCloud: boolean;` (default: `false`)

### 3.2 Dexie Schema Migration v4 → v5 (`src/services/database.service.ts`)

Add `scheduledTasks!: Table<ScheduledTask, string>;` to `LocalMindDB` and define version 5 (keeping versions 1–4 intact):

```ts
this.version(5).stores({
  conversations: 'id, updatedAt, isTemporary, projectId',
  messages: 'id, conversationId, timestamp',
  settings: 'key',
  memories: 'id, createdAt',
  projects: 'id, updatedAt',
  projectSources: 'id, projectId, createdAt',
  scheduledTasks: 'id, conversationId, status, nextRunAt, sourceMessageId',
});
```

> Note: Existing `Conversation` rows do not require a destructive upgrade callback because `hasUnreadUpdate`, `unreadCount`, and `lastViewedAt` are optional fields defaulted on read (`Boolean(c.hasUnreadUpdate)`).

#### New `DatabaseService` Methods

- `getScheduledTasks(): Promise<ScheduledTask[]>` (ordered by `nextRunAt` asc for active, `updatedAt` desc for ended)
- `getScheduledTask(id: string): Promise<ScheduledTask | undefined>`
- `getScheduledTasksForConversation(conversationId: string): Promise<ScheduledTask[]>`
- `getDueScheduledTasks(now: number): Promise<ScheduledTask[]>` (`status === 'scheduled'` and `nextRunAt <= now`)
- `upsertScheduledTask(task: ScheduledTask): Promise<void>`
- `updateScheduledTask(id: string, patch: Partial<ScheduledTask>): Promise<ScheduledTask | undefined>`
- `deleteScheduledTask(id: string): Promise<void>`
- `deleteScheduledTasksForConversations(conversationIds: string[]): Promise<void>`
- `clearEndedScheduledTasks(): Promise<void>` (deletes `completed`, `expired`, `failed`, `cancelled` tasks)
- `markConversationUnread(conversationId: string, increment?: number): Promise<void>`
- `clearConversationUnread(conversationId: string): Promise<void>`

#### Mandatory Cleanup Hooks

- `deleteConversation(id)`: include `db.scheduledTasks` in the Dexie transaction and delete all tasks where `conversationId === id`; notify `scheduledTaskService` to abort if that task is currently running.
- `deleteProject(id, deleteConversations)`: when `deleteConversations === true`, include `db.scheduledTasks` in the transaction and delete tasks for all removed `conversationIds`.
- `editAndRegenerate` / `retryAssistantResponse` (`src/services/chat.service.ts`): whenever messages after an edited/retried point are truncated from Dexie, find any active (`scheduled`, `paused`, `awaiting_approval`, `running`) tasks whose `sourceMessageId` is among the deleted message IDs and mark them `cancelled` (aborting if running).

---

## 4. `ChatService` Refactoring: Per-Run Context & Background Execution

### 4.1 Current Limitations to Resolve

Today in `src/services/chat.service.ts`:
- `executeWorkflow(...)` reads `state.activeConversationId`, `state.activeMessages`, `state.isTemporaryChat`, and `state.activeProjectSources` directly.
- `isActiveConversation()` aborts/exits silently if the user navigates away.
- A single `this.chatController: AbortController` aborts any prior workflow on every call.
- `localmind-app.tsx`'s `conversationChangeEvent` calls `cancelActiveRequest()` → `chatService.cancelWorkflow()`.
- `tool.service.ts` gathers images/files/project sources from `state.activeMessages` / `state.activeProjectSources`.
- `compaction.service.ts` reads `state.activeMessages`.

### 4.2 `WorkflowExecutionContext` Design

Introduce an explicit per-run context object inside `chat.service.ts`:

```ts
export interface WorkflowExecutionContext {
  mode: 'foreground' | 'scheduled';
  conversationId: string | null;        // null only for temporary foreground chats
  projectId: string | null;
  isTemporaryChat: boolean;
  workflowId: string;
  startedAt: number;
  abortController: AbortController;
  messages: Message[];                  // Working copy of conversation messages for this run
  projectSources: ProjectSource[];      // Loaded from DB for background runs, or store for foreground
  scheduledTask?: ScheduledTask;        // Present only when mode === 'scheduled'
  isAttachedToUI: () => boolean;        // () => !this.isTemporaryChat && state.activeConversationId === this.conversationId (or temp foreground)
  // Transient tracking for scheduled runs:
  rescheduleRequested?: {
    nextRunAt: number;
    note?: string;
    durationMs?: number;
  };
  draftMessages: Message[];             // Messages produced during a scheduled run; committed only on delivery/approval/expiry
}
```

### 4.3 Dual-Path Persistence & Live UI Attachment

1. **Separate controllers**:
   - Maintain `private foregroundContext: WorkflowExecutionContext | null = null;`
   - Maintain `private backgroundContext: WorkflowExecutionContext | null = null;`
   - `cancelWorkflow()` (called by Stop button or switching away from a foreground chat) **only aborts `foregroundContext`**. Navigating between conversations MUST NOT abort `backgroundContext`.
   - Add `cancelScheduledRun(taskId?: string)` specifically for cancelling/preempting `backgroundContext`.

2. **Silent-check buffering vs. live streaming**:
   - **Important subtlety for condition watches**: Because a scheduled check may call `reschedule_check` (and therefore must NOT leave a chat message behind), handle draft persistence carefully:
     - While `mode === 'scheduled'`, keep newly generated assistant/tool round messages in `ctx.draftMessages` (in memory) rather than immediately committing them to Dexie.
     - If `ctx.isAttachedToUI()` is true (the user is viewing that conversation while the check runs), expose `runningScheduledConversationId` + live activity status (e.g. `"Checking scheduled task..."` via `localmind-agent-status`) without permanently mutating `state.activeMessages` until the run commits.
     - **Outcome A (`reschedule_check` called)**: Discard `ctx.draftMessages` (clean up any tool-generated temporary media if applicable), clear live indicator, and return `{ outcome: 'rescheduled', nextRunAt, note }` to `ScheduledTaskService`. Chat history remains completely untouched.
     - **Outcome B (Normal final answer produced)**: Tag the final assistant message(s) with `workflowId`, `scheduledTaskId`, and `scheduledRunMeta` (including silent check summary). Commit all `ctx.draftMessages` to Dexie in order (which also bumps `conversation.updatedAt` and re-sorts the sidebar), and if `ctx.isAttachedToUI()`, append them directly to `state.activeMessages` so they appear seamlessly.
     - **Outcome C (Conditional approval paused)**: Tag the assistant message containing the pending tool call with `scheduledTaskId` and `scheduledRunMeta` (`outcome: 'awaiting_approval'`). Commit `ctx.draftMessages` to Dexie, sync to `state.activeMessages` if attached, and return `{ outcome: 'awaiting_approval', pendingApprovalMessageId }`.

3. **Seamless Live Attachment & User Preemption**:
   - If the user switches INTO a conversation where `state.runningScheduledConversationId === conversationId`: `localmind-app` shows the subtle `localmind-agent-status` indicator (`"Running scheduled check..."`) with a Cancel button; when the run commits, messages appear immediately in `state.activeMessages`.
   - If the user **submits a new message** in the same conversation while `backgroundContext.conversationId === conversationId`: abort `backgroundContext` immediately (discarding `draftMessages`), leave the task in `scheduled` status with `nextRunAt` pushed back by e.g. 60 seconds (or let the user's new message take full control), and run the user's foreground turn.

4. **Foreground / Background Queueing**:
   - At most **1 background scheduled run** executes at a time.
   - If `foregroundContext !== null` when a scheduled task becomes due, `ScheduledTaskService` keeps it in an in-memory ready queue and starts it as soon as the foreground turn finishes (and Ollama is idle).
   - Conversely, if a background run is active for Conversation B and the user sends a prompt in Conversation A:
     - Option A (Recommended for single-GPU local Ollama friendliness): Abort & re-queue Conversation B's background run with a short delay (e.g. run right after Conversation A finishes), because local Ollama serializes/swaps models on one GPU anyway and foreground UX must stay snappy.

5. **`ToolService` & `CompactionService` Decoupling**:
   - Pass `messages: ctx.messages`, `projectSources: ctx.projectSources`, and `conversationId: ctx.conversationId` into `toolService.executeToolCall(...)` instead of reading `state.activeMessages` / `state.activeProjectSources` globally.
   - Update `compactionService.maybeAutoCompact(...)` to accept an optional `{ conversationId, messages }` argument so background runs can auto-compact long conversations without mutating `state.activeMessages` unless attached.

### 4.4 System Prompt Time Injection & Scheduled Trigger Prompt

#### A. Current Date/Time & Timezone Injection (All Tool-Capable Chats)
In `chat.service.ts` where the system message is built (around lines 679–713), inject current local time context (when `settingsState.scheduledTasksEnabled` is on, or unconditionally for all chats):

```ts
const now = new Date();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const localTimeIso = formatLocalDateTimeWithOffset(now); // e.g. "2026-12-26T19:05:00+02:00 (Saturday)"
```

Append to the system prompt:
> `Current local date and time: ${localTimeIso} (IANA timezone: ${timeZone}).`
> If scheduling tools are exposed in this turn, add concise guidance:
> *"When the user asks to be reminded or notified later (e.g., at a specific time, after an event finishes, or when a condition becomes true), use `schedule_task`. Compute absolute ISO-8601 timestamps using the current local date/time above (for events like sports matches, look up the schedule first if needed, then estimate a sensible check time). For condition watches, set `is_condition_watch: true` and specify a clear `condition`."*

#### B. Synthetic Trigger Prompt for Scheduled Runs (Not Persisted)
During a scheduled run (`mode === 'scheduled'`), construct an ephemeral `user` message at the end of the LLM request payload (never written to Dexie or `state.activeMessages`):

```text
[INTERNAL SCHEDULED TASK TRIGGER — DO NOT QUOTE THIS HEADER]
Task ID: <task.id>
Task Title: <task.title>
Current Local Time: <localTimeIso> (<timeZone>)
Check Attempt: <checkCount + 1> of <maxChecks>
Expires At: <expiresAtLocal>
Condition Watch: <yes/no>
Goal / Instructions: <task.prompt>
Completion Condition: <task.condition || "N/A (one-shot reminder)">

Previous Silent Checks (most recent up to 5):
- [19:30] Checked Termoenergetica: outage still active, estimated fix 22:00.
- [22:05] Still listed as in progress, no new ETA.

Instructions:
1. Perform whatever read-only tool checks are needed to answer or verify the condition.
2. If this is a condition watch AND the condition is NOT yet met (and attempts remain before expiry), call `reschedule_check` with a sensible `next_run_at` (or `delay_minutes`) and a concise `note` summarizing what you found so the next check has context. Do NOT write a user-facing reply when rescheduling.
3. If the condition IS met, or this is a one-shot reminder, write a clear, helpful response directly to the user announcing your findings.
4. Never ask the user clarifying questions during a scheduled run.
```

---

## 5. Scheduling Primitive & LLM Tool Suite

### 5.1 `ToolExecutionContext` Extensions (`src/services/tools/tool.interface.ts`)

Add the following optional fields to `ToolExecutionContext`:

```ts
conversationId?: string | null;
projectId?: string | null;
workflowId?: string;
isTemporaryChat?: boolean;
isScheduledRun?: boolean;
scheduledTaskId?: string;
selectedModel?: OllamaModel | null;
thinkingLevel?: ThinkingLevel;
onRescheduleRequested?: (req: { nextRunAt: number; note?: string }) => void;
```

### 5.2 Tool Definitions (`src/services/tools/`)

Create 5 new tool files and register them in `src/services/tools/index.ts`:

#### 1. `schedule-task.tool.ts` (`schedule_task`)
- **Exposed in**: Normal (non-scheduled), non-temporary chats when `scheduledTasksEnabled` is `true` (and not blocked on cloud).
- **Parameters**:
  - `title` (`string`, required): Short summary shown in UI & notifications (max 80 chars), e.g. `"Hot water in Dristor"`.
  - `prompt` (`string`, required): Self-contained instructions describing what to check or announce when triggered.
  - `run_at` (`string`, optional): ISO-8601 timestamp with timezone offset (e.g. `"2026-12-26T21:30:00+02:00"`). Mutually optional with `delay_minutes`; at least one must be provided.
  - `delay_minutes` (`number`, optional): Minutes from now to run the first check (alternative to `run_at`).
  - `is_condition_watch` (`boolean`, optional, default `false`): `true` if the task may reschedule itself until `condition` is met.
  - `condition` (`string`, optional): Concrete description of the condition that triggers final delivery.
  - `expires_at` (`string`, optional): ISO-8601 deadline; defaults to `now + scheduledTaskDefaultExpiryHours` (capped by settings).
- **Validation & Normalization**:
  - Reject if `context.isTemporaryChat` or `!context.conversationId` (`{ success: false, error: "Scheduled tasks require a saved conversation, not a Temporary Chat." }`).
  - Parse `run_at` or compute `now + delay_minutes * 60_000`. Reject timestamps in the past (> 1 min ago).
  - Clamp `expiresAt` to a valid future timestamp after `nextRunAt`.
  - Compute `maxChecks`: `isCloudModel ? settingsState.scheduledTaskCloudMaxChecks : settingsState.scheduledTaskMaxChecks` (for one-shots where `is_condition_watch === false`, still allow up to e.g. 3 reschedules in case an event runs late like overtime in a football match, or use the configured cap).
  - Persist `ScheduledTask` via `scheduledTaskService.createTask(...)` and attach `task.id` to the current assistant message's `createdScheduledTaskIds`.
- **Return payload**: `{ success: true, task_id, title, next_run_at, expires_at, is_condition_watch, max_checks, is_cloud_model }`.

#### 2. `list-scheduled-tasks.tool.ts` (`list_scheduled_tasks`)
- **Exposed in**: Normal, non-temporary chats when `scheduledTasksEnabled` is `true`.
- **Parameters**:
  - `scope` (`string`, enum `['current_conversation', 'all']`, optional, default `'current_conversation'`).
  - `include_ended` (`boolean`, optional, default `false`).
- **Return payload**: List of matching tasks (`id`, `title`, `status`, `next_run_at`, `expires_at`, `check_count`, `max_checks`, `condition`, `conversation_id`).

#### 3. `update-scheduled-task.tool.ts` (`update_scheduled_task`)
- **Exposed in**: Normal, non-temporary chats when `scheduledTasksEnabled` is `true`.
- **Parameters**:
  - `task_id` (`string`, required)
  - `run_at` (`string`, optional) / `delay_minutes` (`number`, optional)
  - `expires_at` (`string`, optional)
  - `prompt` (`string`, optional)
  - `condition` (`string`, optional)
  - `paused` (`boolean`, optional)
- **Behavior**: Updates task in Dexie, resets timer, broadcasts update. Rejects updating already `completed` / `cancelled` tasks.

#### 4. `cancel-scheduled-task.tool.ts` (`cancel_scheduled_task`)
- **Exposed in**: Normal, non-temporary chats when `scheduledTasksEnabled` is `true`.
- **Parameters**:
  - `task_id` (`string`, required)
- **Behavior**: Aborts if running, marks `status: 'cancelled'`, updates inline card & Settings UI, returns `{ success: true, task_id, status: 'cancelled' }`.

#### 5. `reschedule-check.tool.ts` (`reschedule_check`) — **Scheduled-Run-Only**
- **Exposed in**: ONLY when `isScheduledRun === true`! Never exposed in normal user chats.
- **Parameters**:
  - `next_run_at` (`string`, optional): ISO-8601 timestamp for next check.
  - `delay_minutes` (`number`, optional): Minutes until next check.
  - `note` (`string`, required): Concise factual summary of what this check observed (max 400 chars), stored in `checkLogs` and passed to the next check.
- **Behavior**:
  - Enforces `minIntervalMs` (clamping `nextRunAt` up to `now + task.minIntervalMs` if model requests too soon).
  - Checks budget: if `task.checkCount + 1 >= task.maxChecks` OR clamped `nextRunAt >= task.expiresAt`, return `{ success: false, budget_exhausted: true, message: "No remaining check budget before expiry. Write a brief final update to the user summarizing what you found." }` so the model can gracefully write the final summary in this turn instead of looping!
  - Otherwise invoke `context.onRescheduleRequested({ nextRunAt, note })` which instructs `chatService` to immediately end the workflow loop as a silent check (discarding any draft chat message).

### 5.3 Tool Gating, Cloud Restrictions & Approvals

Update `getOllamaToolsSchema` in `src/services/tools/index.ts`:

```ts
export const getOllamaToolsSchema = (options?: {
  isCloudModel?: boolean;
  isTemporaryChat?: boolean;
  isScheduledRun?: boolean;
}) => { ... }
```

Filtering rules:
1. **Unattended Scheduled Run (`options?.isScheduledRun === true`)**:
   - **Include** `reschedule_check`.
   - **Exclude** `ask_user`, `execute_code`, `install_code_module`, `reverse_image_search` (always-approval / interactive tools).
   - **Exclude** `schedule_task`, `update_scheduled_task`, `cancel_scheduled_task`, `list_scheduled_tasks` (prevents recursive/runaway task spawning during unattended runs).
   - **Keep** all read-only / web / geo / memory / file tools subject to existing settings and `CLOUD_LOCAL_RESTRICTED_TOOLS`.
2. **Normal Chat (`!options?.isScheduledRun`)**:
   - **Exclude** `reschedule_check`.
   - For `schedule_task`, `list_scheduled_tasks`, `update_scheduled_task`, `cancel_scheduled_task`:
     - Exclude if `!settingsState.scheduledTasksEnabled`.
     - Exclude if `options?.isTemporaryChat === true`.
     - Exclude if `options?.isCloudModel && settingsState.blockScheduledTasksOnCloud`.
3. **Approval Policy (`src/utils/tool-approval.ts`)**:
   - Add the 5 new tools to `TOOL_RISK_TIERS` as `'read_only'` (no approval gate needed to create/manage/reschedule tasks).
   - Conditional approvals (`fetch_web_page` on an unknown URL, `add_memory` with untrusted context) remain active during scheduled runs. When triggered, `executeWorkflow` pauses, commits the pending approval card to the conversation, marks the task `awaiting_approval` with `pendingApprovalMessageId`, and dispatches an `'action_needed'` notification.
   - When the user clicks **Approve** or **Deny** on that card (`chatService.resolveToolApproval`), check if the message has `scheduledTaskId`: once the resumed workflow completes (or calls `reschedule_check`), update the `ScheduledTask` status accordingly (`completed` or back to `scheduled`).
4. **Tool Status Labels (`src/utils/tool-status.ts`)**:
   - Add present- and past-tense labels for all 5 new tools (required by `tool-status.spec.ts`):
     - `schedule_task`: `"Scheduling task..."` / `"Scheduled task"`
     - `list_scheduled_tasks`: `"Checking scheduled tasks..."` / `"Checked scheduled tasks"`
     - `update_scheduled_task`: `"Updating scheduled task..."` / `"Updated scheduled task"`
     - `cancel_scheduled_task`: `"Cancelling scheduled task..."` / `"Cancelled scheduled task"`
     - `reschedule_check`: `"Rescheduling next check..."` / `"Rescheduled next check"`

---

## 6. Scheduler Engine (`ScheduledTaskService`)

Create `src/services/scheduled-task.service.ts` as a singleton initialized during app boot (`localmind-app.tsx` `componentWillLoad` / `componentDidLoad`).

### 6.1 Task Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> scheduled : schedule_task()
    scheduled --> running : Timer due / Run now
    scheduled --> paused : User pauses
    scheduled --> cancelled : User / tool / cleanup cancels
    scheduled --> expired : Overdue past expiresAt or grace window

    paused --> scheduled : User resumes
    paused --> running : User clicks Run now
    paused --> cancelled : User cancels

    running --> scheduled : reschedule_check() OR transient backoff retry
    running --> awaiting_approval : Conditional tool approval triggered
    running --> completed : Normal assistant reply delivered
    running --> expired : Max checks or expiresAt reached (final note posted)
    running --> failed : Retries exhausted or no compatible model
    running --> cancelled : Cancelled mid-run

    awaiting_approval --> running : User resolves approval card
    awaiting_approval --> cancelled : User cancels / sends new message
    awaiting_approval --> expired : Deadline passed while waiting
```

### 6.2 Timer Loop & Multi-Tab Coordination

Browsers throttle `setTimeout` in background tabs and pause timers during OS sleep. To stay accurate and prevent duplicate runs across multiple LocalMind tabs:

1. **Leader Election**:
   - On startup, request an exclusive Web Lock: `navigator.locks.request('localmind-scheduler-leader', () => new Promise(() => {}))` (held until tab unloads; if `navigator.locks` is unavailable, fall back to a `localStorage` heartbeat lease).
   - Only the **leader tab** runs the scheduling tick loop and executes due tasks.
2. **Cross-Tab Sync (`BroadcastChannel('localmind-scheduled-tasks')`)**:
   - Events: `TASKS_CHANGED`, `RUNNING_STATE_CHANGED`, `CONVERSATION_UNREAD_CHANGED`, `MESSAGES_COMMITTED`, `TASK_ACTION_REQUEST` (so a non-leader tab clicking "Run now" or "Cancel" forwards the command or updates Dexie and pokes the leader).
   - Every tab subscribes to update `state.scheduledTasks`, `state.conversations` (unread badges + `updatedAt` ordering), and `state.activeMessages` (if the user is viewing the updated conversation in another tab).
3. **Drift-Resistant Tick Loop**:
   - Schedule a wake-up timeout for `Math.min(nextDueTask.nextRunAt - Date.now(), 60_000)` ms (never sleeping longer than 60 seconds when any task is active).
   - Also trigger an immediate sweep on `document` `'visibilitychange'` (when becoming visible), `window` `'focus'`, and `window` `'online'`.

### 6.3 Startup Catch-Up & Overdue Policy

On leader startup (and after OS sleep wake-up):
1. Recover any tasks stuck in `status === 'running'` from a previous crashed/closed tab → reset them to `status = 'scheduled'` so they are evaluated by catch-up.
2. Query all tasks with `status === 'scheduled'` and `nextRunAt <= now`:
   - If `now > task.expiresAt`, OR (`!task.isConditionWatch && now - task.nextRunAt > settingsState.scheduledTaskOverdueGraceHours * 3_600_000`):
     - Mark task `expired`.
     - Post a concise missed/expired assistant message in the conversation (with `scheduledRunMeta.outcome = 'expired'`).
     - Dispatch `'expired'` notification.
   - Otherwise: enqueue for immediate sequential background execution.

### 6.4 Model Resolution & Transient Failure Backoff

When starting a scheduled run:
1. Fetch installed models (`ollamaService.getInstalledModels()`).
2. Look up `task.modelName`. Verify it exists and reports the `'tools'` capability.
3. If unavailable, fall back to `settingsState.defaultModel` (if installed and reports `'tools'`).
4. If the resolved model is an Ollama Cloud model and `settingsState.blockScheduledTasksOnCloud` was turned on after scheduling, pause/fail with a clear error message rather than silently calling cloud.
5. If Ollama is unreachable or the stream throws a transient network/5xx error:
   - Increment `task.consecutiveFailures`.
   - Backoff delays: `[60_000, 300_000, 900_000]` ms (1 min, 5 min, 15 min).
   - If `consecutiveFailures <= 3` and `now + backoff < task.expiresAt`: log `{ outcome: 'failed', error }` in `checkLogs`, keep status `'scheduled'`, set `nextRunAt = now + backoff`.
   - Otherwise: mark task `'failed'`, store `lastError`, post a brief failure note in the conversation (or log) and dispatch `'failed'` notification.

### 6.5 Expiry & Max-Checks Finalization

If a task reaches `checkCount >= maxChecks` or `now >= expiresAt` without the condition being met:
- Append an assistant message to the conversation: e.g. *"I checked 24 times before the deadline (Dec 27, 19:00) and couldn't confirm that the hot water is back in Dristor. Last check note: <last note>."*
- Attach `scheduledTaskId` and `scheduledRunMeta` (`outcome: 'expired'`).
- Set task `status = 'expired'`, `deliveredMessageId = msg.id`.
- Dispatch `'expired'` notification.

---

## 7. Notification Architecture & Future `ntfy` Seam

Create `src/services/notification-dispatcher.service.ts` to decouple scheduling events from delivery channels.

### 7.1 Pluggable Channel Interface

```ts
export type ScheduledNotificationKind = 'delivered' | 'action_needed' | 'expired' | 'failed';

export interface NotificationEvent {
  kind: ScheduledNotificationKind;
  taskId: string;
  taskTitle: string;
  conversationId: string;
  projectId?: string | null;
  messageId?: string;
  title: string;   // e.g. "LocalMind · Hot water in Dristor"
  body: string;    // Preview of assistant's answer or status
}

export interface NotificationContext {
  isDocumentHidden: boolean;
  isWindowFocused: boolean;
  activeConversationId: string | null;
}

export interface NotificationChannel {
  readonly id: string;
  isEnabled(event: NotificationEvent, ctx: NotificationContext): boolean;
  send(event: NotificationEvent, ctx: NotificationContext): Promise<void>;
}
```

### 7.2 Routing Matrix (v1 Channels)

| User State | `BrowserNotificationChannel` (OS) | `InAppNotificationChannel` (Badge + Toast) |
| --- | --- | --- |
| **Viewing the target conversation** (`!hidden && focused && activeConversationId === convId`) | Suppressed | Suppressed (reply streams/appears live) |
| **In LocalMind on a different chat** (`!hidden && focused && activeConversationId !== convId`) | Suppressed | Mark conversation unread (sidebar + parent project dot) + show auto-dismissing clickable `sl-alert` toast (`"Scheduled update ready — View"`) |
| **Away from LocalMind** (`hidden \|\| !focused`) | Send OS notification (if `desktopNotificationsEnabled` & permission granted) | Mark conversation unread (no toast needed until focused, or toast suppressed) |

### 7.3 Deep-Linking on Notification / Toast Click

1. Extend `NotificationService.notify` (`src/services/notification.service.ts`) to accept an optional `onClick?: () => void` parameter (called inside `notification.onclick` right after `window.focus()` and `notification.close()`).
2. Extend `AlertService.notify` (`src/services/alert.service.ts`) to support an optional `action?: { label: string; onClick: () => void }` button inside the `sl-alert` toast (using `sl-button size="small" variant="text"`).
3. Both the OS notification `onClick` and toast `View` button dispatch a window event (or call a navigation helper) matching `localmind-app.tsx`'s existing `searchConversationSelected` handler:
   ```ts
   window.dispatchEvent(
     new CustomEvent('scheduledNotificationNavigate', {
       detail: {
         conversationId: event.conversationId,
         projectId: event.projectId ?? null,
         messageId: event.messageId,
       },
     }),
   );
   ```
4. `localmind-app.tsx` listens for `scheduledNotificationNavigate`:
   - Calls `storeService.switchConversation(conversationId, projectId)` (which also clears `hasUnreadUpdate` / `unreadCount`).
   - Scrolls to and briefly highlights `messageId` (reusing the exact scroll/highlight logic from `@Listen('searchConversationSelected')`).
   - Closes Settings modal if open.

### 7.4 Future `ntfy` Extension Seam (Not Implemented in v1)

When implementing `ntfy` in a future iteration:
- **Frontend**: Implement `NtfyNotificationChannel` conforming to `NotificationChannel` and register it in `NotificationDispatcher`. It should fire when `ntfyEnabled` is on (typically when away, or always based on user preference) by POSTing `{ title, body, priority, tags, clickUrl }` to `http://127.0.0.1:5000/api/notifications/ntfy`.
- **Backend (`backend/llm_api.py` + `backend/secrets_store.py`)**:
  - Store the `ntfy` access token/password server-side under `secrets_store` (`ntfy_api_token`) via `/api/secrets` — never in `localStorage`.
  - Validate the configured `ntfy` server URL through `backend/network_security.py` (with an explicit opt-in if self-hosted LAN `ntfy` is later supported) and protect the route with `http_security.py` (`X-LocalMind-Token`).
  - Proxying through Flask avoids browser CORS failures against `ntfy.sh` or self-hosted instances.

---

## 8. UI / UX Component Specification

All components MUST follow LocalMind's StencilJS conventions: `localmind-` tag prefix, Shadow DOM, explicit `h` import, semantic `--lm-*` CSS tokens from `src/global/app.css`, Shoelace `sl-*` components registered in `src/global/app.ts`, and `i18n.service.ts` keys.

### 8.1 Inline Scheduled Task Card (`src/components/localmind-message/localmind-scheduled-task-card/`)

- **Where rendered**: Inside `localmind-message.tsx`, rendered outside `localmind-work-summary` whenever the workflow/message created one or more tasks (`createdScheduledTaskIds` or parsed `schedule_task` tool result in `workflowMessages`).
- **Reactive state**: Subscribes to `state.scheduledTasks` (via `@stencil/store`) by `taskId` so the card stays live as checks run, pause, complete, or get cancelled.
- **Contents**:
  - Header: clock/bell icon, `task.title`, live status badge (`Scheduled`, `Running`, `Paused`, `Awaiting Approval`, `Completed`, `Expired`, `Failed`, `Cancelled`).
  - Metadata row: Next check time (relative countdown + local clock time, e.g. `"in 42m · 21:30"`), check counter (`"2 / 24 checks"` for watches), expiry time.
  - Condition text (if `isConditionWatch`).
  - **Cloud warning pill** (if `task.isCloudModel`): subtle warning indicator noting this task runs on a paid Ollama Cloud model and shows the cloud check cap.
  - Action buttons (for active/paused tasks):
    - **Run now** (triggers immediate check)
    - **Edit** (toggles compact inline edit fields for next check time & expiry)
    - **Pause / Resume**
    - **Cancel**
  - For `completed` / `expired` tasks: subtle `"Jump to result"` link (if `deliveredMessageId` exists).

### 8.2 Delivered Scheduled Response Badge (`src/components/localmind-message/`)

- When `message.scheduledRunMeta` is present on an assistant message:
  - Render a compact pill above the response body: e.g. `Scheduled follow-up · 21:05` (or `Scheduled check expired · 19:00`).
  - If `silentChecksSummary?.length` > 0, clicking the pill expands a lightweight timeline showing `"3 earlier silent checks"` with their timestamps and short notes.
  - Below the pill, render the standard `localmind-work-summary` (for the delivering run's thinking/tool steps) and answer body. Copy & TTS remain unchanged because they read `getWorkflowAnswerText()`.

### 8.3 Unified Settings & Management Tab (`src/components/localmind-settings/localmind-settings-scheduled-tasks/`)

Modeled directly after `localmind-settings-memories` (`settings` controls on top + live managed list below):

1. **Tab registration** (`src/components/localmind-settings/localmind-settings.tsx`):
   - Add `{ id: 'scheduled-tasks', icon: 'clock', label: t('tabScheduledTasks', locale) }` to `moduleTabs` (with an optional count badge of active tasks).
   - Render `<localmind-settings-scheduled-tasks>` in `renderMainArea()`.
   - Register any newly used Shoelace components (if not already in `src/global/app.ts`).

2. **Settings Cards (top half)**:
   - **Enable Scheduled Tasks** (`sl-switch`, `scheduledTasksEnabled`, default `true`) + note explaining browser-executed behavior ("Tasks run while a LocalMind tab is open and catch up when reopened").
   - **Browser Notification Status**: displays current `Notification.permission` (`Granted`, `Not enabled`, or `Blocked by browser`) with an inline button to call `NotificationService.requestPermission()`.
   - **Guardrails & Limits** (numeric inputs, validated & persisted via `settingsService.updateSetting`):
     - Minimum interval between checks (minutes, default `5`)
     - Max checks per local task (default `24`)
     - Max checks per cloud task (default `6`)
     - Default expiry window (hours, default `24`)
     - Overdue catch-up grace window (hours, default `24`)

3. **Task Management Section (bottom half)**:
   - Filter bar: **Active** (`scheduled`, `running`, `paused`, `awaiting_approval`), **Completed**, **Ended / Failed** (`expired`, `failed`, `cancelled`) + **Clear ended** button.
   - Task list rows:
     - Title, conversation name (**Open chat** button closes settings and switches to conversation), status badge, pinned model (+ cloud badge), next run / last run time, check counter (`checkCount / maxChecks`), and estimated cloud cost total (sum of `checkLogs[].costUsd` if > 0).
     - Expandable **Check Log** section listing each check's timestamp, outcome, duration, model note, and error (if any).
     - Row actions: **Run now**, **Pause / Resume**, **Edit** (next run time, expiry, prompt), **Cancel / Delete**.

4. **Cloud Settings Tab Addition (`src/components/localmind-settings/localmind-settings-cloud/`)**:
   - Add a switch for **Block scheduled tasks on cloud models** (`blockScheduledTasksOnCloud`, default `false`) alongside `blockLocalToolsOnCloud`.

### 8.4 Unread Indicators (`localmind-history`, `localmind-sidebar`, `localmind-project-view`)

- **`localmind-history.tsx`** (and project chat list in `localmind-project-view.tsx`):
  - If `conversation.hasUnreadUpdate` is true, render a crisp accent dot (using `--lm-accent` / `--sl-color-primary-500`) or small count pill on the conversation row and slightly emphasize the title weight.
  - Clicking/switching to the conversation clears `hasUnreadUpdate` and `unreadCount` in both Dexie and store (and broadcasts `CONVERSATION_UNREAD_CHANGED`).
- **`localmind-sidebar.tsx`**:
  - On each project row, if any conversation belonging to that project has `hasUnreadUpdate === true`, render a subtle unread dot next to the project name so unread project updates are visible even when the project isn't open.

---

## 9. Phased Implementation Plan & File Map

Implement in these sequential phases, verifying unit tests after each phase:

### Phase 1 — Data Layer, Settings & Time Utility
- Add interfaces to `src/types/interfaces.ts`.
- Bump Dexie schema to v5 and add task/unread CRUD + deletion cleanup hooks in `src/services/database.service.ts`.
- Add reactive store fields (`scheduledTasks`, `runningScheduledTaskId`, `runningScheduledConversationId`) and unread helpers to `src/store/store.ts`.
- Add new settings fields, defaults, and normalization watchers to `src/services/settings.service.ts`.
- Add `src/utils/time-context.ts` for formatting local ISO datetime with offset and reading the browser's IANA timezone.
- Add i18n keys to `src/services/i18n.service.ts`.

### Phase 2 — `ChatService` Per-Run Context Refactor
- Refactor `src/services/chat.service.ts` to introduce `WorkflowExecutionContext`, split `foregroundContext` vs `backgroundContext`, inject local date/time + timezone into the system prompt, and add `executeScheduledRun(task, model, availableModels)` supporting silent draft buffering, `reschedule_check` interception, conditional approval pausing, and live UI attachment.
- Update `src/services/tool.service.ts` and `src/services/compaction.service.ts` to consume context-provided `messages`, `projectSources`, and `conversationId`.
- Update `src/components/localmind-app/localmind-app.tsx` so switching conversations does not abort background scheduled runs, and sending a prompt in the same conversation preempts an active background run cleanly.
- Hook `editAndRegenerate` / `retryAssistantResponse` to cancel active tasks created by truncated messages.

### Phase 3 — Scheduling Tool Suite
- Implement the 5 tools under `src/services/tools/`:
  - `schedule-task.tool.ts`
  - `list-scheduled-tasks.tool.ts`
  - `update-scheduled-task.tool.ts`
  - `cancel-scheduled-task.tool.ts`
  - `reschedule-check.tool.ts`
- Register them in `src/services/tools/index.ts` and update `getOllamaToolsSchema` with `isTemporaryChat` and `isScheduledRun` gating.
- Update `src/utils/tool-approval.ts` (`TOOL_RISK_TIERS`) and `src/utils/tool-status.ts` (present/past labels for all 5 tools).

### Phase 4 — `ScheduledTaskService` & Multi-Tab Coordination
- Implement `src/services/scheduled-task.service.ts`:
  - Web Locks leader election + `BroadcastChannel` sync
  - Drift-resistant wake-up timer + `visibilitychange`/`focus`/`online` sweeps
  - Startup crash recovery + overdue catch-up policy
  - Model resolution + fallback + exponential backoff retry (`1m, 5m, 15m`, max 3)
  - Expiry/max-checks finalization
  - Foreground-aware single background queue
- Initialize and tear down `scheduledTaskService` in `localmind-app.tsx`.

### Phase 5 — Notifications, Deep Linking & Unread State
- Extend `src/services/notification.service.ts` (`onClick` support) and `src/services/alert.service.ts` (clickable action button in `sl-alert`).
- Implement `src/services/notification-dispatcher.service.ts` (`NotificationChannel`, `BrowserNotificationChannel`, `InAppNotificationChannel`).
- Wire `scheduledNotificationNavigate` listener in `src/components/localmind-app/localmind-app.tsx` to switch conversations, clear unread state, close settings if open, and scroll/highlight the delivered message.
- Add unread dots to `localmind-history.tsx`, `localmind-project-view.tsx`, and `localmind-sidebar.tsx`.

### Phase 6 — UI Components (Inline Card, Follow-Up Pill, Settings/Management Tab)
- Create `src/components/localmind-message/localmind-scheduled-task-card/` (`.tsx`, `.css`).
- Update `src/components/localmind-message/localmind-message.tsx` (and `src/utils/workflow-view.ts` if needed) to render inline task cards and the `Scheduled follow-up` pill + check-log expander.
- Create `src/components/localmind-settings/localmind-settings-scheduled-tasks/` (`.tsx`, `.css`) and register it in `localmind-settings.tsx`.
- Add `blockScheduledTasksOnCloud` switch to `src/components/localmind-settings/localmind-settings-cloud/localmind-settings-cloud.tsx`.
- Update `AGENTS.md` (tool count 32 → 37, schema v4 → v5, new services/components).

### Complete File Map

| Action | Path |
| --- | --- |
| **Modify** | `src/types/interfaces.ts` |
| **Modify** | `src/services/database.service.ts` |
| **Modify** | `src/store/store.ts` |
| **Modify** | `src/services/settings.service.ts` |
| **Modify** | `src/services/i18n.service.ts` |
| **Create** | `src/utils/time-context.ts` |
| **Modify** | `src/services/chat.service.ts` |
| **Modify** | `src/services/tool.service.ts` |
| **Modify** | `src/services/compaction.service.ts` |
| **Modify** | `src/services/tools/tool.interface.ts` |
| **Create** | `src/services/tools/schedule-task.tool.ts` |
| **Create** | `src/services/tools/list-scheduled-tasks.tool.ts` |
| **Create** | `src/services/tools/update-scheduled-task.tool.ts` |
| **Create** | `src/services/tools/cancel-scheduled-task.tool.ts` |
| **Create** | `src/services/tools/reschedule-check.tool.ts` |
| **Modify** | `src/services/tools/index.ts` |
| **Modify** | `src/utils/tool-approval.ts` |
| **Modify** | `src/utils/tool-status.ts` |
| **Create** | `src/services/scheduled-task.service.ts` |
| **Modify** | `src/services/notification.service.ts` |
| **Modify** | `src/services/alert.service.ts` |
| **Create** | `src/services/notification-dispatcher.service.ts` |
| **Modify** | `src/utils/workflow-view.ts` |
| **Create** | `src/components/localmind-message/localmind-scheduled-task-card/localmind-scheduled-task-card.tsx` |
| **Create** | `src/components/localmind-message/localmind-scheduled-task-card/localmind-scheduled-task-card.css` |
| **Modify** | `src/components/localmind-message/localmind-message.tsx` & `.css` |
| **Create** | `src/components/localmind-settings/localmind-settings-scheduled-tasks/localmind-settings-scheduled-tasks.tsx` |
| **Create** | `src/components/localmind-settings/localmind-settings-scheduled-tasks/localmind-settings-scheduled-tasks.css` |
| **Modify** | `src/components/localmind-settings/localmind-settings.tsx` |
| **Modify** | `src/components/localmind-settings/localmind-settings-cloud/localmind-settings-cloud.tsx` |
| **Modify** | `src/components/localmind-history/localmind-history.tsx` & `.css` |
| **Modify** | `src/components/localmind-sidebar/localmind-sidebar.tsx` & `.css` |
| **Modify** | `src/components/localmind-project-view/localmind-project-view.tsx` & `.css` |
| **Modify** | `src/components/localmind-app/localmind-app.tsx` |
| **Modify** | `src/global/app.ts` (if any additional Shoelace elements are needed) |
| **Modify** | `AGENTS.md` |

---

## 10. Testing & Verification Plan

> Reminder from `AGENTS.md`: In Stencil spec tests using fake timers, ALWAYS configure:
> `jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] })` so `page.waitForChanges()` does not hang.

### 10.1 Unit & Component Specs (`npx.cmd stencil test --spec`)

1. **`tool-status.spec.ts` (existing — must pass)**: Verifies all 5 newly registered tools have custom present- and past-tense labels.
2. **`tools/scheduled-tasks.tool.spec.ts`**:
   - `schedule_task` validates timestamps, clamps expiry, rejects Temporary Chats, applies cloud vs local `maxChecks`.
   - `reschedule_check` clamps below `minIntervalMs` and returns `budget_exhausted: true` when hitting `maxChecks` or `expiresAt`.
   - `getOllamaToolsSchema` omits scheduling tools in Temporary Chats, omits `reschedule_check` in normal chats, omits `ask_user` & always-approval tools during scheduled runs, and respects `blockScheduledTasksOnCloud`.
3. **`scheduled-task.service.spec.ts`**:
   - Due task execution, silent check logging (`checkCount` increment, `note` preserved, no chat message added), and final delivery.
   - Catch-up on startup: runs overdue tasks within grace/expiry; expires tasks past `expiresAt` or grace window with final message.
   - Exponential backoff on Ollama errors (`1m`, `5m`, `15m`, then `failed`).
   - Model fallback to `defaultModel` when pinned model is uninstalled; fails cleanly when no tool-capable model exists.
   - Conversation deletion and message edit truncation cancel associated active tasks.
4. **`chat.service.spec.ts` (additions)**:
   - Background scheduled run executes on Conversation B while Conversation A is active without mutating `state.activeMessages`.
   - Switching to Conversation B while running attaches live updates and shows committed answer on completion.
   - Conditional approval (`fetch_web_page` unknown URL) pauses in `awaiting_approval`, commits approval card, and resumes task lifecycle when user resolves it.
   - System prompt includes current local date/time and IANA timezone.
5. **`notification-dispatcher.spec.ts`**:
   - Verifies all 3 visibility/focus states (target chat focused → suppressed; other chat focused → unread + clickable toast; tab hidden → OS notification + unread).
6. **Component specs**:
   - `localmind-scheduled-task-card.spec.tsx`: status transitions, cloud warning badge, Cancel / Pause / Edit / Run Now actions.
   - `localmind-settings-scheduled-tasks.spec.tsx`: settings toggles/inputs, filter tabs, check log expansion, Open Chat navigation.

### 10.2 Headless Browser E2E Verification (Puppeteer / `headless-browser-testing` skill)

Use mocked deterministic SSE responses against a running UI to verify:
1. **Create & Inline Card**: User asks *"Notify me when hot water is back in Dristor"* → mocked tool call `schedule_task` → inline card appears in the reply with countdown and actions.
2. **Silent Check**: Trigger due check (via **Run now** or shortened test timer) → mocked SSE calls `reschedule_check` with a note → verify **zero** new messages are added to the chat, while Settings → Scheduled Tasks shows check #1 and its note in the Check Log.
3. **Background Delivery + Unread + Toast Navigation**: Switch to a different conversation → trigger due check → mocked SSE returns final answer → verify sidebar shows unread badge on the original chat + clickable toast appears → click toast → verifies navigation to original chat, highlighted new message with `Scheduled follow-up` pill, and cleared unread badge.
4. **Conditional Approval Pause**: Scheduled run invokes `fetch_web_page` on an unlisted URL → verify task status becomes `awaiting_approval`, approval card appears in chat, and approving resumes & completes the task.
5. **Temporary Chat Guard**: Open a Temporary Chat and verify `schedule_task` is absent from the tool schema sent to `/api/chat`.
6. **Build & Typecheck**: `npm run build` succeeds cleanly with zero `noUnusedLocals` / `noUnusedParameters` errors.
