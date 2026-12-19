# Ollama Cloud Pricing, Per-Message Cost & Credits — Research & Implementation Plan

This document investigates how **Ollama Cloud** token pricing, prompt-cache discounts, and account credit balances work, maps what Ollama's APIs do and do not expose, and provides a complete architecture, UI/UX design, and phased implementation blueprint for **LocalMind**.

---

## Table of Contents

1. [Executive Summary & Key Findings](#1-executive-summary--key-findings)
2. [How Ollama Cloud Billing & APIs Work](#2-how-ollama-cloud-billing--apis-work)
3. [Gaps & Challenges (and How to Solve Each)](#3-gaps--challenges-and-how-to-solve-each)
4. [System Architecture & Data Flow](#4-system-architecture--data-flow)
5. [UI/UX Design & Feature Enhancements](#5-uiux-design--feature-enhancements)
6. [Concrete Step-by-Step Implementation Plan](#6-concrete-step-by-step-implementation-plan)
7. [Security, Privacy & Edge Cases](#7-security-privacy--edge-cases)

---

## 1. Executive Summary & Key Findings

Good news: **almost everything needed for per-message cost, conversation totals, AND live account credit balances is achievable cleanly**, including two official Ollama Cloud endpoints that are easy to miss.

| Capability | Officially Exposed by Ollama? | How LocalMind Should Implement It |
| --- | --- | --- |
| **Input & Output tokens per response** | **Yes** — `prompt_eval_count`, `eval_count` in `/api/chat` final chunk | Already wired in `backend/llm_api.py` and `src/services/chat.service.ts` |
| **Cached input tokens per response** | **Yes** — `prompt_eval_cached_count` in `/api/chat` final chunk | Forward `prompt_eval_cached_count` in `backend/llm_api.py` and parse in `chat.service.ts` |
| **Account credit balance** | **Yes** — `GET https://ollama.com/api/balance` (Bearer `OLLAMA_API_KEY`) | Proxy through Flask (`GET /api/cloud/balance`) with 60s caching (respects 10 req/min limit) |
| **Account spend & token history** | **Yes** — `GET https://ollama.com/api/usage?range=24h\|7d\|30d` | Proxy through Flask (`GET /api/cloud/usage`) for 24h / 7d / 30d spend dashboard |
| **Per-model token rate card (`$/1M`)** | **No** — `/api/tags` and `/api/show` omit pricing | 4-tier resolver: (1) cached fetch from `ollama.com/pricing` & `ollama.com/library/<model>`, (2) `models.dev/api.json` fallback, (3) bundled snapshot, (4) user custom overrides |

### Crucial Distinction: Local Proxy Auth vs. Cloud Account API

- Running a `:cloud` model through local Ollama (`http://localhost:11434`) works via `ollama signin` without setting `OLLAMA_API_KEY`.
- Calling `https://ollama.com/api/balance` and `https://ollama.com/api/usage` **requires an `OLLAMA_API_KEY`** (`Authorization: Bearer <key>`, created at `ollama.com/settings/keys`).
- **Design implication:** Per-message cost and total conversation cost must work **without** an `OLLAMA_API_KEY` (using token counts × rate card). Connecting an `OLLAMA_API_KEY` in Settings unlocks the live credit balance widget and 24h/7d/30d account usage breakdown.

---

## 2. How Ollama Cloud Billing & APIs Work

### 2.1 Token-Based Pricing & Prompt Caching

Ollama Cloud bills per **1 million tokens (`/1M tokens`)** across three buckets:

1. **Input (uncached)** — prompt tokens evaluated fresh.
2. **Cached input** — prompt tokens reused from KV prefix cache (significantly discounted).
3. **Output** — generated tokens (including thinking/reasoning tokens).

In Ollama's `/api/chat` final streaming chunk (`done: true`), Ollama reports:

```json
{
  "model": "beam:cloud",
  "done": true,
  "prompt_eval_count": 12000,
  "prompt_eval_cached_count": 9600,
  "eval_count": 850,
  "prompt_eval_duration": 45000000,
  "eval_duration": 310000000,
  "total_duration": 360000000
}
```

> **Critical Math Detail:** `prompt_eval_count` is the **total** prompt token count (uncached + cached), while `prompt_eval_cached_count` is the cached subset. Do **not** add them together or bill cached tokens twice.

$$\text{uncachedInput} = \max(0,\; \text{prompt\_eval\_count} - \text{prompt\_eval\_cached\_count})$$

$$\text{cost}_{\text{USD}} = \frac{\text{uncachedInput} \cdot r_{\text{input}} + \text{cachedInput} \cdot r_{\text{cached}} + \text{output} \cdot r_{\text{output}}}{1{,}000{,}000}$$

#### Worked Example (`beam:cloud`)

Using `beam:cloud`'s published rates (`$0.125` input, `$0.015` cached, `$0.40` output per 1M tokens) on the payload above (`12,000` total input, `9,600` cached, `850` output):

- **Uncached input:** `2,400` tokens × `$0.125 / 1M` = `$0.000300`
- **Cached input:** `9,600` tokens × `$0.015 / 1M` = `$0.000144`
- **Output:** `850` tokens × `$0.40 / 1M` = `$0.000340`
- **Total cost:** **`$0.000784`**
- **Without cache:** `(12,000 × $0.125 + 850 × $0.40) / 1M = $0.001840` → **Prompt caching saved `$0.001056` (57.4%)!**

### 2.2 Account Credit Tiers & Mechanics

Ollama Cloud plans combine monthly included credits with optional pay-as-you-go top-ups:

- **Pay-as-you-go (`$0/mo`):** Pay strictly per token from purchased balance (3 concurrent requests).
- **Pro (`$20/mo`):** Includes `$60` monthly usage credits (3 concurrent requests).
- **Max (`$100/mo`):** Includes `$300` monthly usage credits (10 concurrent requests).
- **Team (`$500/mo`):** Includes `$1,000` shared monthly credits (10 concurrent requests).

Included credits are consumed first and reset on the renewal date (no rollover); overages draw from purchased balance seamlessly.

### 2.3 Official Cloud Balance Endpoint (`GET https://ollama.com/api/balance`)

- **Auth:** `Authorization: Bearer <OLLAMA_API_KEY>`
- **Rate limit:** **10 requests/minute** per user
- **Response (current credit-based plans):**

```json
{
  "included": {
    "balance_usd": 72.5,
    "allowance_usd": 100,
    "period": {
      "from": "2026-09-15T09:30:00Z",
      "until": "2026-10-15T09:30:00Z"
    }
  },
  "purchased": {
    "balance_usd": 25
  }
}
```

- **Response (legacy session/weekly plans):** `included` may instead contain `session: { remaining_percent, resets_at }` and `weekly: { remaining_percent, resets_at }`. LocalMind should gracefully render both shapes!

### 2.4 Official Cloud Usage Endpoint (`GET https://ollama.com/api/usage`)

- **Auth:** `Authorization: Bearer <OLLAMA_API_KEY>`
- **Query params:** `range=24h | 7d | 30d`, optional `scope=self | team`
- **Response:**

```json
{
  "range": "24h",
  "scope": "self",
  "granularity": "hour",
  "from": "2026-09-30T02:00:00Z",
  "until": "2026-10-01T02:30:00Z",
  "totals": {
    "request_count": 15,
    "usage_usd": 0.01718,
    "input_tokens": 106000,
    "cached_input_tokens": 46000,
    "output_tokens": 13600
  },
  "buckets": [
    {
      "from": "2026-09-30T12:00:00Z",
      "until": "2026-09-30T13:00:00Z",
      "partial": true,
      "request_count": 4,
      "usage_usd": 0.0052,
      "input_tokens": 24000,
      "cached_input_tokens": 0,
      "output_tokens": 3200
    }
  ]
}
```

---

## 3. Gaps & Challenges (and How to Solve Each)

### Challenge 1: No Official JSON Pricing API for Per-Model Rates

Ollama's `/api/tags` and `/api/show` return capabilities, parameter sizes, and context lengths, **but not `$/1M` pricing**.

**Recommended Solution — 4-Tier Pricing Resolver (`backend/cloud_pricing.py`):**

1. **Tier 1 — Live Fetch from `ollama.com` + Disk Cache (Primary):**
   - Fetch `https://ollama.com/pricing` (contains the cloud rate table) and, for any installed cloud model missing from that table, fetch `https://ollama.com/library/<base_model>` to parse the `Cost /1M tokens` card (`input`, `cached`, `output`).
   - Cache normalized rates in `data/cloud_pricing_cache.json` with a **24-hour TTL** and a `fetchedAt` timestamp.
   - Provide a manual **Refresh Rates** button in Settings.
2. **Tier 2 — Structured Open Registry Fallback (`https://models.dev/api.json`):**
   - If `ollama.com` changes its HTML layout and scraping yields 0 models, fall back to the `ollama-cloud` provider section in `models.dev/api.json` (`cost.input`, `cost.cache_read`, `cost.output`), which is already structured JSON.
3. **Tier 3 — Bundled Static Snapshot (`backend/data/cloud_pricing_fallback.json`):**
   - Ship a lightweight baseline snapshot so offline or first-run users get immediate pricing without waiting on the network.
4. **Tier 4 — User Custom Rate Overrides (in Settings / `localStorage`):**
   - Let users manually set or override `{ inputPerMillion, cachedInputPerMillion, outputPerMillion }` for any model name. Highest precedence during cost calculation so brand-new models or custom enterprise rates work immediately.

**Model Name Normalization:**
Cloud models appear in `/api/tags` with names like `beam:cloud`, `qwen3-coder:480b-cloud`, or `deepseek-v3.1:671b-cloud`. Normalize lookup keys by trying:
1. Exact model string (`qwen3-coder:480b-cloud`)
2. Tag without `-cloud` / `:cloud` (`qwen3-coder:480b`)
3. Base family name (`qwen3-coder`, `beam`)

### Challenge 2: Detecting Cloud vs. Local Models Reliably

Never charge `$0.00` or show cloud pricing noise on local models. Detect cloud models using:
1. Ollama `/api/tags` metadata fields (`remote_host` or `remote_model` present on the model object), **OR**
2. Model name ending in `:cloud` or `-cloud` (case-insensitive).

Persist an `isCloud?: boolean` flag on `OllamaModel` in `src/types/interfaces.ts` during `getInstalledModels()` in `src/components/localmind-app/localmind-app.tsx`.

### Challenge 3: Multi-Round Agentic Tool Workflows (Critical Codebase Catch!)

In LocalMind, a single user prompt can trigger up to **5 tool-execution rounds** (`MAX_TOOL_EXECUTION_ITERATIONS = 5` in `src/services/chat.service.ts`). Each round sends a separate `/api/chat` request and stores a separate assistant `Message` sharing the same `workflowId`.

Currently, `getDisplayMessages()` in `src/components/localmind-app/localmind-app.tsx:526-528` does:

```ts
if (message.generationStats) {
  groupedMessage.generationStats = message.generationStats;
}
```

That **overwrites** earlier rounds' stats with the last round's stats!
- For **context window occupancy** (`calculateContextUsage`), using the last round is right because it reflects the latest full prompt + output size.
- For **billing cost**, overwriting would silently drop the cost of Rounds 1 through $N-1$!

**Fix:** When merging `groupedMessage.generationStats` across a `workflowId`:
- Keep `inputTokens`, `outputTokens`, `totalTokens` from the **final round** (preserving context-window indicator accuracy).
- **Accumulate** billable totals into workflow-level fields on the grouped display stats:
  - `workflowCostUsd` (sum of `costUsd` across all rounds)
  - `workflowBilledInputTokens`, `workflowBilledCachedTokens`, `workflowBilledOutputTokens`
  - `workflowCacheSavingsUsd` (sum of cache savings across all rounds)
- In `localmind-message-stats`, display the **total workflow cost** (with a subtle `(3 rounds)` note when `agentRounds > 1`).

### Challenge 4: `ollama-python` Dropping `prompt_eval_cached_count`

In `backend/llm_api.py:274`, only 6 fields are currently copied from each streamed chunk:

```python
for field in ('model', 'total_duration', 'prompt_eval_count', 'prompt_eval_duration', 'eval_count', 'eval_duration'):
```

1. Add `'prompt_eval_cached_count'` to that tuple.
2. Older `ollama-python` versions use Pydantic models that may store newly added server fields in `chunk.model_extra` instead of top-level attributes. Check both `getattr(chunk, field, None)` and `(getattr(chunk, 'model_extra', None) or {}).get(field)`.
3. If `prompt_eval_cached_count` is still absent (older Ollama server), default `cachedInputTokens = 0` and flag `costIsEstimated: true` so the UI shows `≈$0.0018` with a tooltip explaining that cached-token breakdown wasn't reported.

### Challenge 5: Historical Price Immutability

If Ollama lowers or raises `beam:cloud` pricing next month, past messages in IndexedDB must **still show what they actually cost when generated**.

**Fix:** Compute and persist a `cost` snapshot directly inside `MessageGenerationStats` at the moment the assistant message finishes (including the `pricingSnapshot` rates used and `pricingSource`). Never recompute historical message costs on the fly from live rates (except optionally as a fallback for legacy messages recorded before this feature existed, clearly labeled `est.`).

---

## 4. System Architecture & Data Flow

```mermaid
flowchart TD
    subgraph Frontend ["StencilJS Frontend (src/)"]
        ChatSvc["chat.service.ts\nParses prompt_eval_count,\nprompt_eval_cached_count, eval_count"]
        PricingSvc["cloud-pricing.service.ts\nResolves rates + computes cost\nManages balance/usage polling"]
        DB[("IndexedDB (LocalMindDB)\nPersists generationStats.cost\nsnapshot per assistant message")]
        MsgStats["localmind-message-stats\nPer-message & workflow cost"]
        ConvCost["localmind-cost-indicator\nConversation total + next-turn est."]
        CreditsUI["localmind-ollama-status &\nSettings -> Ollama Cloud\nLive credits & 24h/7d/30d usage"]
    end

    subgraph Backend ["Flask API (backend/llm_api.py :5000)"]
        ChatRoute["POST /api/chat\nForwards prompt_eval_cached_count"]
        PricingRoute["GET /api/cloud/pricing\n4-tier resolver + 24h disk cache"]
        BalanceRoute["GET /api/cloud/balance\n60s in-memory cache"]
        UsageRoute["GET /api/cloud/usage\n60s in-memory cache"]
    end

    subgraph External ["Local Ollama & Ollama Cloud"]
        LocalOllama["Ollama Daemon\nlocalhost:11434"]
        OllamaWeb["ollama.com/pricing\n& /library/<model>"]
        OllamaCloudAPI["ollama.com/api/balance\n& /api/usage"]
        ModelsDev["models.dev/api.json\n(Fallback)"]
    end

    ChatSvc --> ChatRoute --> LocalOllama
    ChatSvc --> PricingSvc
    PricingSvc --> PricingRoute
    PricingRoute --> OllamaWeb
    PricingRoute -.fallback.-> ModelsDev
    ChatSvc --> DB
    DB --> MsgStats
    DB --> ConvCost
    PricingSvc --> BalanceRoute --> OllamaCloudAPI
    PricingSvc --> UsageRoute --> OllamaCloudAPI
    PricingSvc --> CreditsUI
```

### Data Model Additions (`src/types/interfaces.ts`)

Because `generationStats` is stored as a nested object on `Message` in Dexie (`LocalMindDB`), adding optional fields to `MessageGenerationStats` is **100% backward-compatible** and requires **no Dexie schema version bump**.

```ts
export interface CloudModelPricing {
  model: string;                  // Normalized key, e.g. "beam" or "qwen3-coder:480b"
  inputPerMillion: number;        // USD per 1M uncached input tokens
  cachedInputPerMillion?: number; // USD per 1M cached input tokens
  outputPerMillion: number;       // USD per 1M output tokens
  source: 'ollama' | 'models.dev' | 'bundled' | 'custom';
  updatedAt: string;              // ISO timestamp
}

export interface MessageCostBreakdown {
  totalUsd: number;
  inputUsd: number;
  cachedInputUsd: number;
  outputUsd: number;
  cacheSavingsUsd: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  isEstimated: boolean;           // true if cached count missing or fallback estimate used
  pricingSnapshot: {
    inputPerMillion: number;
    cachedInputPerMillion?: number;
    outputPerMillion: number;
    source: CloudModelPricing['source'];
  };
}

// Extend existing MessageGenerationStats:
export interface MessageGenerationStats {
  model: string;
  inputTokens?: number;
  cachedInputTokens?: number;     // NEW: from prompt_eval_cached_count
  outputTokens?: number;
  totalTokens?: number;
  speedTokensPerSecond?: number;
  speedIsEstimated?: boolean;
  totalDurationSeconds?: number;
  ttftSeconds?: number;
  toolSchemaCount: number;
  agentRounds: number;
  toolCalls: number;
  isCloudModel?: boolean;         // NEW
  cost?: MessageCostBreakdown;    // NEW: immutable snapshot for this round
  workflowCost?: MessageCostBreakdown; // NEW: aggregated across rounds in getDisplayMessages()
}
```

---

## 5. UI/UX Design & Feature Enhancements

### 5.1 Per-Message Stats (`localmind-message-stats`)

Add a dedicated **Cost** section to the existing hover popover in `src/components/localmind-message-stats/localmind-message-stats.tsx` (shown only when `stats?.isCloudModel` or `stats?.cost` is present):

```text
Message stats
──────────────────────────────
Model          beam:cloud
Input          12,000 tokens (9,600 cached · 80%)
Output         850 tokens
Total          12,850 tokens
──────────────────────────────
Cost           $0.00078        ← bold/accented; shows "(3 rounds)" if agentRounds > 1
  Uncached in  $0.00030
  Cached in    $0.00014
  Output       $0.00034
  Cache saved  -$0.00106 (57%) ← green text when > 0
──────────────────────────────
Speed (wall)   ...
```

- **Smart USD formatting (`formatUsd`):**
  - `0` → `$0.00`
  - `< 0.0001` → `<$0.0001` (with full precision in `title` tooltip, e.g. `$0.000042`)
  - `< 0.01` → 4–5 decimals (`$0.00078` or `$0.0042`)
  - `< 1.00` → 4 decimals (`$0.0482`)
  - `>= 1.00` → 2 decimals (`$1.42`)
- **Optional subtle inline cost badge** next to the model name in `localmind-message-actions.tsx`:
  - `beam:cloud · $0.0008 | 11:20 PM` (toggleable in Settings, default on for cloud models).

### 5.2 Total Conversation Cost + Pre-Send Next-Turn Estimate (`localmind-cost-indicator`)

Place a compact pill right next to `localmind-context-indicator` in `src/components/localmind-composer/localmind-composer.tsx` (only rendered when the active conversation has cloud spend `> 0` OR the currently selected model is a cloud model).

- **Pill appearance:** `$0.048` (subtle chip matching `localmind-context-indicator`'s styling).
- **Click popover:**
  1. **Conversation Total:** `$0.0482` across `14` cloud responses.
  2. **Token & Cache Breakdown:** Uncached input, Cached input, Output, and **Total Saved via Cache** (`$0.0314` — visually rewards users for keeping KV cache warm!).
  3. **By-Model Breakdown:** If the user switched models mid-chat (e.g., `beam:cloud` + `gemma4:local`), list each model's share.
  4. **Next-Turn Input Estimate (High-Value Idea!):** Reuse `calculateContextUsage()`'s current context + draft token estimate to display:
     - `Est. next input: ~$0.0012 (cached) – $0.0098 (cold)`
     - Warns users *before* hitting Send when a huge conversation or large attached PDF is about to cost significantly more on a cloud model!

### 5.3 Live Account Credits & Usage Widget

1. **Compact Credits Bar (Sidebar / `localmind-ollama-status`):**
   - When an `OLLAMA_API_KEY` is configured and `/api/cloud/balance` succeeds, show a compact bar under the Ollama status card (or as an expandable Cloud pill):
     - **Credit plan:** `$42.15 / $60.00` progress bar + `Resets in 12d` (and `+$25.00 top-up` if `purchased.balance_usd > 0`).
     - **Legacy plan:** `Session: 82% · Weekly: 64%`.
     - **Color thresholds:** normal (`>30%`), amber (`10–30%`), red (`<10%`).
   - When **no** API key is configured, show nothing intrusive in the sidebar (keep local-first UX clean); show a subtle "Connect API key for live balance" link inside the conversation cost popover and Settings.
2. **Settings → Ollama Cloud Tab (or section inside Settings → Model):**
   - **Ollama API Key** input (password field with show/hide toggle, stored in `localStorage` just like Web Search API keys, plus "Test Connection" button).
   - **Account Overview Card:** Remaining included credits, purchased credits, reset date, and a 24h / 7d / 30d spend summary from `/api/cloud/usage` (total USD, requests, cache hit rate).
   - **Model Pricing Table:** Lists all installed `:cloud` models with their resolved `Input / Cached / Output` rates, source badge (`ollama.com`, `models.dev`, `bundled`, `custom`), last updated timestamp, a **Refresh Rates** button, and inline edit for custom overrides.
   - **Budget Guardrail (Improvement Idea!):** Optional soft warning threshold (e.g., *"Warn me when a single conversation exceeds `$1.00`"* or *"Warn when remaining credits drop below `$5.00`"*), surfacing a non-blocking alert or amber badge on the composer pill.

### 5.4 Model Picker Enhancements (`localmind-composer` & `localmind-models`)

Currently, cloud models in the model dropdown show a tiny manifest size (`0 B` or `~300 B`) in `formattedSize`.
- For `:cloud` models, show a clean `Cloud` tag + compact rate (`$0.125 / $0.40`) in the dropdown option instead of `0 B`, so users can compare model prices before picking one!

---

## 6. Concrete Step-by-Step Implementation Plan

### Phase 1 — Backend Token Metrics & Cloud Pricing/Credits APIs

1. **Forward `prompt_eval_cached_count` in `backend/llm_api.py`:**
   - Update `stream_ollama_response()` (`backend/llm_api.py:274`) to extract `prompt_eval_cached_count` via `getattr` + `model_extra` fallback.
   - Also preserve `remote_host` / `remote_model` fields in `list_models()` (`backend/llm_api.py:312`) if returned by `ollama.list()`.
2. **Create `backend/cloud_pricing.py`:**
   - Implement the 4-tier pricing resolver:
     - `fetch_ollama_pricing_page()` → parses `https://ollama.com/pricing`
     - `fetch_ollama_model_page(base_model)` → parses `https://ollama.com/library/<base_model>` (`Cost /1M tokens` block)
     - `fetch_models_dev_pricing()` → fallback to `https://models.dev/api.json` (`ollama-cloud`)
     - `load_bundled_pricing()` → reads `backend/data/cloud_pricing_fallback.json`
   - Disk cache at `data/cloud_pricing_cache.json` with 24h TTL + `force_refresh` support.
   - Model name normalization helper.
3. **Create `backend/cloud_account.py`:**
   - Implement `get_cloud_balance(api_key)` → proxies `GET https://ollama.com/api/balance` with a 60-second in-memory TTL cache (keyed by hash of API key) to stay strictly under the 10 req/min rate limit.
   - Implement `get_cloud_usage(api_key, range_val, scope)` → proxies `GET https://ollama.com/api/usage` with 60-second in-memory cache.
   - Resolve API key from request header `X-Ollama-Api-Key` first, falling back to `os.environ.get("OLLAMA_API_KEY")` (never returning the key to the client).
4. **Register routes in `backend/llm_api.py`:**
   - `GET /api/cloud/pricing?refresh=0|1&models=...` (local-origin check)
   - `GET /api/cloud/balance?refresh=0|1` (local-origin check)
   - `GET /api/cloud/usage?range=24h|7d|30d&scope=self|team` (local-origin check)
5. **Add backend unit tests:**
   - `backend/test_cloud_pricing.py` (HTML parsing fixtures, `models.dev` fallback, disk cache TTL, normalization)
   - `backend/test_cloud_account.py` (balance/usage response handling, legacy plan shape, 60s cache, rate-limit / 401 error handling, local-origin check)

### Phase 2 — Frontend Data Model, Cost Engine & Persistence

1. **Extend `src/types/interfaces.ts`:**
   - Add `CloudModelPricing`, `MessageCostBreakdown`, `OllamaCloudBalance`, `OllamaCloudUsage`, `isCloud?: boolean` on `OllamaModel`, and `cachedInputTokens`, `isCloudModel`, `cost`, `workflowCost` on `MessageGenerationStats`.
   - Add cloud settings fields to `LocalMindSettings`: `ollamaCloudApiKey`, `showInlineMessageCost`, `customCloudPricing`, `conversationCostWarningUsd`.
2. **Create `src/utils/cloud-cost.ts`:**
   - Pure, unit-tested helpers:
     - `isCloudModelName(modelName, modelObj?)`
     - `normalizeCloudModelKey(modelName)`
     - `calculateMessageCost(tokens, pricing)`
     - `aggregateWorkflowCost(messages)`
     - `calculateConversationCostSummary(messages, activeModel?, draftContextSummary?)`
     - `formatUsd(amount, options?)`
3. **Create `src/services/cloud-pricing.service.ts`:**
   - Reactive `@stencil/store` state holding `pricingMap`, `balance`, `usage`, `lastUpdated`, `loading`, `error`.
   - Methods: `loadPricing(forceRefresh?)`, `resolvePricingForModel(modelName)` (merging custom overrides > live cache > bundled), `refreshBalance(force?)`, `fetchUsage(range)`.
4. **Wire into `src/services/chat.service.ts` & `src/components/localmind-app/localmind-app.tsx`:**
   - In `chat.service.ts`: parse `json.prompt_eval_cached_count`, compute `cost` via `calculateMessageCost()` using `cloudPricingService.resolvePricingForModel(model.model)`, persist onto `generationStats`, and trigger a debounced `cloudPricingService.refreshBalance()` after a cloud response finishes.
   - In `localmind-app.tsx`:
     - Mark `isCloud` on models in `getInstalledModels()` and format dropdown labels nicely.
     - Fix `getDisplayMessages()` so multi-round `workflowId` grouping **aggregates** `workflowCost` across all rounds instead of overwriting with only the last round.
     - Kick off `cloudPricingService.loadPricing()` and (if API key set) `cloudPricingService.refreshBalance()` on app startup.
5. **Add frontend unit tests:**
   - `src/utils/cloud-cost.spec.ts` (exact math with cached tokens, missing cached tokens fallback, multi-round aggregation, mixed local+cloud conversation totals, USD formatting).

### Phase 3 — UI Components

1. **Update `src/components/localmind-message-stats/localmind-message-stats.tsx` & `.css`:**
   - Display cached token count/percentage, per-message (or multi-round workflow) cost breakdown, and cache savings.
2. **Update `src/components/localmind-message-actions/localmind-message-actions.tsx`:**
   - Optional inline cost chip next to model name & timestamp.
3. **Create `src/components/localmind-cost-indicator/`:**
   - Companion pill next to `localmind-context-indicator` in `localmind-composer.tsx`.
   - Shows conversation total, cache savings, per-model breakdown, and pre-send next-turn cost estimate.
4. **Update `src/components/localmind-ollama-status/` (or add `localmind-cloud-credits`):**
   - Compact credits remaining bar + reset countdown (supports both USD credit plans and legacy percentage plans).
5. **Add Settings UI (`localmind-settings-cloud` tab or section in `localmind-settings-model`):**
   - API key field, live balance & 24h/7d/30d usage summary, model rate card table with Refresh + custom overrides, inline cost toggle, and optional budget warning threshold.

---

## 7. Security, Privacy & Edge Cases

- **API Key Hygiene:** Follow LocalMind's existing Web Search credential pattern (`AGENTS.md` §2 & §7) — store the user's `OLLAMA_API_KEY` in browser `localStorage` (Settings), send it only to `localhost:5000` via `X-Ollama-Api-Key`, never log it, and never write it into source files or `.env` templates.
- **Local-Origin Protection:** Enforce the same `Origin` check (`localhost`, `127.0.0.1`, `::1`) on `/api/cloud/pricing`, `/api/cloud/balance`, and `/api/cloud/usage` that `backend/llm_api.py` uses for `/api/tools/fetch_web_page` and `/api/tools/execute_code`.
- **Cache Location:** Store `cloud_pricing_cache.json` under `data/` (already covered by LocalMind's local data directory policy).
- **Rate Limit Safety:** Never call `/api/balance` on every keystroke or render. Gate behind a 60s backend TTL cache + debounced post-turn refresh so even rapid multi-round tool loops stay well below Ollama's 10 req/min limit.
- **Retry / Delete Consistency:** When a message is retried or deleted, `state.activeMessages` updates automatically — the conversation total should reflect active messages (or optionally note "active messages only"), while the account `/api/usage` dashboard reflects true billed spend including retried/deleted turns.
- **Temporary Chats:** Temporary chats bypass IndexedDB, so keeping `generationStats.cost` on in-memory `state.activeMessages` makes per-message and conversation totals work seamlessly in temporary chats too.
