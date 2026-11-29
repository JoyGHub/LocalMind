# AGENTS.md

Guidelines and reference for AI coding agents working in **LocalMind** (`D:/Projects/LocalMind`).

---

## 1. Architecture Overview

LocalMind is a local-first AI chat web application with three main runtime layers:

1. **Frontend (`src/`)**: A **StencilJS** (`@stencil/core` v4) Single-Page Application using **Shoelace** (`@shoelace-style/shoelace`) Web Components, **`@stencil/store`** for reactive state, and **Dexie** (IndexedDB `LocalMindDB`) for client-side persistence (`conversations`, `messages`, `settings`, `memories`, `projects`, `projectSources`).
2. **LLM, Tools & Image-Gen Backend (`backend/llm_api.py`)**: A **Flask** server on `http://localhost:5000` (with `flask-cors`) that proxies streaming chat and model operations to **Ollama**, streams tool execution (Python/JS code execution, OpenStreetMap geo search), and mounts the `image_gen` Flask Blueprint (`/api/image-gen`).
3. **TTS & STT Backend (`backend/tts_api.py`)**: A **FastAPI** + **Uvicorn** server on `http://localhost:8000` providing local text-to-speech via `piper-tts` (`PiperVoice`) with WAV caching (`backend/tts_cache/`), plus local speech-to-text (`POST /api/transcribe`) via `faster-whisper`. If Piper is unavailable, `TtsService` (`src/services/tts.service.ts`) falls back to the browser's `window.speechSynthesis`.

**Ollama** must be running locally for LLM inference and model management.

---

## 2. Prerequisites & Dev / Build Commands

### Prerequisites
- **Node.js** (with `npm`) — also required on `PATH` for the JavaScript code-execution tool.
- **64-bit Python 3.10–3.14** (Python 3.15 is not supported because `piper-tts`'s `onnxruntime` dependency lacks a compatible wheel).
- **Ollama** installed and running.

### Initial Setup
```sh
py -3.14 -m venv .venv
source .venv/Scripts/activate   # Windows Git Bash; or .venv\Scripts\Activate.ps1 in PowerShell
python -m pip install -r backend/requirements.txt
npm install
```
Keep `.venv` activated in the terminal when running backend scripts so `python` resolves to the virtual environment.

### NPM Scripts (`package.json`)
| Command | Purpose |
| --- | --- |
| `npm run start` | Runs UI, LLM backend, and TTS backend together via `concurrently` |
| `npm run start:ui` | `stencil build --dev --watch --serve` |
| `npm run start:llm` | `cd backend && python llm_api.py` (Flask on port `5000`) |
| `npm run start:tts` | `cd backend && python -m uvicorn tts_api:app --reload --port 8000` (FastAPI on port `8000`) |
| `npm run build` | Production build (`stencil build` -> `dist/`, `loader/`, `www/`, and component `readme.md`s) |
| `npm run generate` | Scaffold a new Stencil component (`stencil generate`) |
| `npm test` | Run Stencil spec & E2E tests (`stencil test --spec --e2e`) |
| `npm run test.watch` | Run Stencil tests in watch mode |

### Backend Tests
Run from the repository root with `.venv` active:
```sh
python -m unittest backend.test_code_execution
python -m unittest backend.test_geo_tools
```

### Environment Variables
Configured via `.env` (see `.env.example`) and loaded in `stencil.config.ts` via `dotenv`:
- `TAVILY_API_KEY` / `VITE_TAVILY_API_KEY` — Web search tool API key.
- `OLLAMA_API_KEY` — Optional Ollama API key.
- `WHISPER_MODEL` — Whisper model size/repo for `faster-whisper` STT (defaults to `large-v3-turbo`).

---

## 3. Frontend Structure (`src/`)

```text
src/
├── index.html                  # App shell (loads Shoelace light theme, KaTeX CSS, localmind ESM)
├── index.ts                    # Package entry point
├── global/
│   ├── app.ts                  # Registers Shoelace components & sets Shoelace basePath
│   └── app.css                 # Global stylesheet
├── store/
│   └── store.ts                # @stencil/store state & StoreService (conversations, projects, messages)
├── types/
│   └── interfaces.ts           # Shared TypeScript interfaces (Message, MessagePart, OllamaModel, Project, etc.)
├── constants/                  # App constants & system prompt defaults
├── utils/                      # Helpers (message-parts, image-download, pdf-themes, utils, utility)
├── services/
│   ├── chat.service.ts         # Streaming chat workflow, thinking/tool loop (max 5 tool rounds), abort handling
│   ├── database.service.ts     # Dexie LocalMindDB schema (v1–v4) & CRUD methods
│   ├── ollama.service.ts       # Client for http://localhost:5000/api/*
│   ├── image-gen.service.ts    # Client for http://localhost:5000/api/image-gen/*
│   ├── tts.service.ts          # Client for http://localhost:8000 (Piper TTS) with Web Speech fallback
│   ├── settings.service.ts     # @stencil/store settingsState backed by localStorage
│   ├── tool.service.ts         # Executes tool calls & publishes progress/results to store
│   ├── tools/
│   │   ├── tool.interface.ts   # ToolDefinition & ToolExecutionContext
│   │   ├── index.ts            # AVAILABLE_TOOLS, toolRegistry, getOllamaToolsSchema()
│   │   └── *.tool.ts           # Individual tool implementations (+ *.tool.spec.ts tests)
│   └── *.service.ts            # alert, attachment, i18n, llm-attachment, markdown, notification, speech-recognition (AudioRecorderService)
└── components/
    ├── localmind-app/          # Root shell, layout, prompt/workflow orchestration
    ├── localmind-audio-visualizer/ # Real-time AnalyserNode canvas waveform visualizer
    ├── localmind-composer/     # Chat input, file attachments, model selector, thinking/tool toggles, Whisper dictation
    ├── localmind-message/      # Renders message parts (text, thinking, tool_call, map) & attachments
    ├── localmind-sidebar/      # Conversations, projects, navigation
    ├── localmind-settings/     # Settings modal + nested localmind-settings-* tab components
    └── localmind-*/            # Feature & modal components
```

---

## 4. StencilJS & TypeScript Conventions

- **Component Naming & Structure**:
  - Namespace is `localmind` (`stencil.config.ts`). Every component tag must use the `localmind-` prefix.
  - Each component lives in `src/components/<tag-name>/` with `<tag-name>.tsx` and `<tag-name>.css` (and an auto-generated `readme.md` from `docs-readme`).
  - Use Shadow DOM: `@Component({ tag: 'localmind-...', styleUrl: 'localmind-....css', shadow: true })`.
- **Stencil Decorators & JSX**:
  - Use `@Element()`, `@Prop()`, `@State()`, `@Event()`, `@Listen()` from `@stencil/core`.
  - JSX uses `h` (`"jsxFactory": "h"` in `tsconfig.json`). Always import `h` when rendering JSX.
  - `tsconfig.json` enforces `"noUnusedLocals": true` and `"noUnusedParameters": true`.
- **State, Persistence & Async Race-Condition Guards**:
  - Shared app state lives in `src/store/store.ts` (`state` + `storeService`) and `src/services/settings.service.ts` (`settingsState` + `settingsService`, persisted to `localStorage` under `localmind_user_settings`).
  - Client-side persistence uses Dexie (`LocalMindDB` v1–v4 in `src/services/database.service.ts`) with tables: `conversations`, `messages`, `settings`, `memories`, `projects`, and `projectSources`. Temporary chats (`state.isTemporaryChat`) bypass DB persistence in `storeService.commitMessageToDB()`.
  - Guard async selections and streaming requests with incrementing IDs (e.g., `requestId` in `localmind-app.tsx`, `conversationSelectionId` and `projectSelectionId` in `store.ts`) before mutating state after `await`.
- **Streaming, Message Parts & Rendering**:
  - `ChatService` (`src/services/chat.service.ts`) manages SSE streaming from `/api/chat`, `AbortController` cancellation, tool-execution loops (`MAX_TOOL_EXECUTION_ITERATIONS = 5`), system/memory instruction injection, and `MessageGenerationStats` (token counts, TTFT, tokens/sec, agent rounds).
  - Assistant messages store ordered `MessagePart[]` (`thinking`, `text`, `tool_call`, `map`) via `getMessageParts()` and `appendMessagePart()` (`src/utils/message-parts.ts`) so interleaved thinking, text, and tool calls render in stream order.
  - `MarkdownService` (`src/services/markdown.service.ts`) configures `marked` with a custom `$` / `$$` KaTeX math extension and `highlight.js`.
- **Adding an LLM Tool**:
  - Implement `ToolDefinition` (`src/services/tools/tool.interface.ts`) in `src/services/tools/<name>.tool.ts`.
  - Register it in `AVAILABLE_TOOLS` in `src/services/tools/index.ts` (and gate it in `getOllamaToolsSchema()` if controlled by a setting).
  - `ToolService` (`src/services/tool.service.ts`) invokes tools with `{ messageId, signal, ollamaModelName, onProgress }`, publishing live `onProgress` updates to `role: 'tool'` messages and processing generated attachments via `llmAttachmentService`.
- **Testing, Formatting & Linting**:
  - **Unit/Spec Tests**: Frontend specs (`*.spec.ts`, e.g., `src/services/chat.service.spec.ts`, `src/services/tools/*.tool.spec.ts`) use `@jest/globals` and `jest.mock(...)` for store/settings/nanoid dependencies.
  - **Prettier** (`.prettierrc.json`): `singleQuote: true`, `semi: true`, `tabWidth: 2`, `printWidth: 180`, `trailingComma: "all"`, `arrowParens: "avoid"`.
  - **ESLint** (`eslint.config.ts`): `@eslint/js` recommended + `typescript-eslint` recommended + `eslint-config-prettier`.
- **Static Assets (`stencil.config.ts`)**:
  - Build copies `src/assets`, Shoelace assets (`www/assets/shoelace`), `pdf.worker.min.js` (`www/assets/pdf.worker.min.js`), and `maplibre-gl.css` (`www/assets/maplibre-gl.css`).

---

## 5. Shoelace Conventions

- **Tree-Shaken Registration**: Import only needed Shoelace components in `src/global/app.ts` (e.g., `import '@shoelace-style/shoelace/dist/components/button/button.js';`). Do not scatter duplicate Shoelace component side-effect imports across individual `.tsx` files.
- **Assets & Theme**:
  - `src/global/app.ts` calls `setBasePath(...)` for Shoelace icons/assets; `stencil.config.ts` also copies Shoelace assets to `www/assets/shoelace`.
  - `src/index.html` loads Shoelace's light theme CSS and sets `class="sl-theme-light"` on `<body>`.
- **Styling Shadow Parts**: Style Shoelace elements from component CSS using `::part(...)` selectors (e.g., `sl-button.my-btn::part(base)`).
- **Custom Events**: Shoelace emits `sl-*` events (`sl-change`, `sl-select`, etc.). Attach listeners to element refs in `componentDidLoad()` or ref callbacks using bound handler properties, and remove them in `disconnectedCallback()`.

---

## 6. Python Backend Structure (`backend/`)

```text
backend/
├── requirements.txt            # fastapi, Flask, flask-cors, httpx, ollama, piper-tts, uvicorn
├── llm_api.py                  # Flask app (port 5000): /api/chat (SSE), /api/tools/*, model routes, /api/open-explorer
├── code_execution.py           # Python (sys.executable -I -u) & Node.js runner in temp dirs (10s default, 30s max)
├── geo_tools.py                # OpenStreetMap Overpass & Photon place search + SSE helpers
├── tts_api.py                  # FastAPI app (port 8000): /health, /tts, /voices with PiperVoice & WAV cache
├── default_voice_model/        # Committed default Piper .onnx/.onnx.json voice
├── image_gen/                  # Flask Blueprint (/api/image-gen)
│   ├── __init__.py
│   ├── routes.py               # /generate, /images/<filename>, /status, /install, model management
│   ├── catalog.py
│   ├── generator.py
│   ├── installer.py
│   └── model_manager.py
├── test_code_execution.py      # unittest suite for code_execution.py
└── test_geo_tools.py           # unittest suite for geo_tools.py
```

### Backend Conventions & Endpoints
- **Dual-Import Pattern**: Modules in `backend/` support both direct script execution (`cd backend && python llm_api.py`) and package imports (`python -m unittest backend.test_code_execution`) using:
  ```python
  if __package__:
    from .module import ...
  else:
    from module import ...
  ```
  Preserve this pattern when adding or importing modules in `backend/`.
- **Flask (`llm_api.py`, port `5000`)**:
  - Chat & Ollama proxy: `POST /api/chat` (SSE), `GET /api/models`, `POST /api/models/pull` (SSE), `DELETE /api/models`, and `POST /api/open-explorer` (Windows Explorer file reveal).
  - Tool endpoints: `POST /api/tools/execute_code` (SSE, `DEFAULT_TIMEOUT_SECONDS = 10`, `MAX_TIMEOUT_SECONDS = 30`), `POST /api/tools/search_nearby_places` (SSE), `POST /api/tools/search_place_by_query` (SSE).
  - Image Gen Blueprint (`/api/image-gen` in `backend/image_gen/routes.py`): `POST /generate`, `GET /images/<path:filename>`, `GET /status`, `POST /install` (SSE), `DELETE /install`, `GET /models`, `POST /models/<model_id>/download` (SSE), `DELETE /models/<model_id>`.
  - *(Note: There is an existing `# TODO` in `llm_api.py` about evaluating Flask vs. FastAPI.)*
- **FastAPI (`tts_api.py`, port `8000`)**:
  - Endpoints: `GET /health`, `GET /tts?text=...&voice=...` (`FileResponse` `audio/wav`), `GET /voices`, `POST /api/transcribe` (multipart audio upload -> `faster-whisper` `{ "text": ... }`).
  - Uses `lifespan` cache cleanup (`tts_cache/`), `CORSMiddleware`, `MAX_CHARS = 5000`, `inflight` request deduplication, SHA-256 WAV caching, and a lazy-loaded `WhisperModel` singleton (CUDA `float16` / CPU `int8`).
- **Security Boundaries**:
  - `/api/tools/execute_code` checks the `Origin` header and restricts requests to `localhost`, `127.0.0.1`, or `::1` (note: temp-dir execution is not an OS security sandbox).
  - `/api/image-gen/images/<filename>` validates suffixes (`.png`, `.jpg`, `.webp`) and resolves paths strictly within `data/generated_images/` to prevent path traversal.
