# AGENTS.md

Guidelines and reference for AI coding agents working in **LocalMind** (`D:/Projects/LocalMind`).

---

## 1. Architecture Overview

LocalMind is a local-first AI chat web application with three main runtime layers:

1. **Frontend (`src/`)**: A **StencilJS** (`@stencil/core` v4) Single-Page Application using **Shoelace** (`@shoelace-style/shoelace`) Web Components, **`@stencil/store`** for reactive state, and **Dexie** (IndexedDB `LocalMindDB`) for client-side persistence (`conversations`, `messages`, `settings`, `memories`, `projects`, `projectSources`).
2. **LLM, Tools, Image-Gen & Upscaler Backend (`backend/llm_api.py`)**: A **Flask** server on `http://localhost:5000` (with `flask-cors`) that proxies streaming chat and model operations to **Ollama**, streams tool execution (Python/JS code execution, OpenStreetMap geo search), and mounts both the `image_gen` Flask Blueprint (`/api/image-gen`, powered by `stable-diffusion.cpp` for local text-to-image, image-to-image, and multi-reference editing) and the `upscaler` Flask Blueprint (`/api/upscale`, powered by `upscayl-ncnn` Vulkan super-resolution).
3. **TTS & STT Backend (`backend/tts_api.py`)**: A **FastAPI** + **Uvicorn** server on `http://localhost:8000` providing local text-to-speech via `piper-tts` (`PiperVoice`) with WAV caching (`backend/tts_cache/`) and downloadable voice management (`/api/tts/*`), plus local speech-to-text (`/api/transcribe*`) via `faster-whisper`. If Piper is unavailable, `TtsService` (`src/services/tts.service.ts`) falls back to the browser's `window.speechSynthesis`.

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

*(Note: on Windows PowerShell with restricted script execution, use `npx.cmd stencil test --spec` to run frontend unit/spec tests.)*

### Backend Tests
Run from the repository root with `.venv` active:
```sh
python -m unittest backend.test_code_execution
python -m unittest backend.test_geo_tools
python -m unittest backend.test_image_gen
python -m unittest backend.test_upscaler
python -m unittest backend.test_tts_voices
python -m unittest backend.test_whisper_stt
```

### Environment Variables
- `OLLAMA_API_KEY` — Optional Ollama API key.
- `WHISPER_MODEL` — Whisper model size/repo for `faster-whisper` STT (defaults to `small` in `backend/whisper_stt.py` if unset; `.env.example` sets `large-v3-turbo`).
- Web search API keys are entered in Settings → Web Search and stored with the browser's LocalMind settings; they do not belong in `.env`.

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
│   └── store.ts                # @stencil/store state & StoreService (conversations, projects, messages, temp/deleted image cleanup)
├── types/
│   └── interfaces.ts           # Shared TypeScript interfaces (Message, MessagePart, OllamaModel, Project, ImageGen*, Upscaler*, etc.)
├── constants/                  # App constants & system prompt defaults
├── utils/                      # Helpers (conversation-images, image-download, image-normalize, message-parts, pdf-themes, sse-client, utils, utility)
├── services/
│   ├── chat.service.ts         # Streaming chat workflow, thinking/tool loop (max 5 tool rounds), conversation image context injection, abort handling
│   ├── database.service.ts     # Dexie LocalMindDB schema (v1–v4) & CRUD methods (returns deleted messages for disk image cleanup)
│   ├── ollama.service.ts       # Client for http://localhost:5000/api/*
│   ├── image-gen.service.ts    # Client for http://localhost:5000/api/image-gen/* (generation, cancellation, engine/models, drive storage & migration)
│   ├── image-cleanup.service.ts # Deletes local server image/upload files on chat/project/temp/abort cleanup & queues failed deletes in localStorage
│   ├── upscaler.service.ts     # Client for http://localhost:5000/api/upscale/* (upload staging, upscaling, cancellation, engine/models)
│   ├── tts.service.ts          # Client for http://localhost:8000 (Piper TTS & voice catalog) with Web Speech fallback
│   ├── settings.service.ts     # @stencil/store settingsState backed by localStorage
│   ├── tool.service.ts         # Executes tool calls, tracks conversationImages/activeImageId, & publishes progress/results to store
│   ├── tools/
│   │   ├── tool.interface.ts   # ToolDefinition & ToolExecutionContext
│   │   ├── index.ts            # AVAILABLE_TOOLS, toolRegistry, getOllamaToolsSchema()
│   │   └── *.tool.ts           # Individual tool implementations (incl. generate-image.tool.ts, upscale-image.tool.ts) (+ *.tool.spec.ts tests)
│   └── *.service.ts            # alert, attachment, i18n, llm-attachment, markdown, notification, speech-recognition (AudioRecorderService)
└── components/
    ├── localmind-app/          # Root shell, layout, prompt/workflow orchestration, image staging, & pagehide temp-chat cleanup
    ├── localmind-audio-visualizer/ # Real-time AnalyserNode canvas waveform visualizer
    ├── localmind-composer/     # Chat input, file/image attachments & paste, model selector, thinking/web-search/image toggles, Whisper dictation
    ├── localmind-fullscreen-image/ # Zoomable fullscreen image viewer with multi-format download menu
    ├── localmind-image-preview/ # Local image preview card component
    ├── localmind-message/      # Renders message parts (text, thinking, tool_call, map), user-attached images, & generated/upscaled image cards
    ├── localmind-project-view/ # Project workspace, sources modal, inline composer, & project chat management
    ├── localmind-sidebar/      # Conversations, projects, navigation
    ├── localmind-settings/     # Settings modal + tabs (general, model, image-gen, upscaler, web-search, appearance, memories, tts, voice)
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
  - `ChatService` (`src/services/chat.service.ts`) manages SSE streaming from `/api/chat`, `AbortController` cancellation, tool-execution loops (`MAX_TOOL_EXECUTION_ITERATIONS = 5`), system/memory/project-source/image instruction injection, and `MessageGenerationStats` (token counts, TTFT, tokens/sec, agent rounds).
  - Assistant messages store ordered `MessagePart[]` (`thinking`, `text`, `tool_call`, `map`) via `getMessageParts()` and `appendMessagePart()` (`src/utils/message-parts.ts`) so interleaved thinking, text, and tool calls render in stream order.
  - `MarkdownService` (`src/services/markdown.service.ts`) configures `marked` with a custom `$` / `$$` KaTeX math extension and `highlight.js`.
  - `src/utils/sse-client.ts` centralizes SSE parsing (`readSseStream`), API error extraction (`parseApiErrorResponse`), request IDs, and `AbortSignal` racing (`raceWithAbort`).
- **Image Generation, Editing, Upscaling & Lifecycle Privacy**:
  - **Image Generation & Editing**: `generateImageTool` (`src/services/tools/generate-image.tool.ts`) and direct `imageMode` in `localmind-app.tsx` invoke `imageGenService.generateImage()` (`src/services/image-gen.service.ts`). Supports text-to-image (`txt2img`), image-to-image (`img2img`), and multi-reference editing (`ref_edit` on models like `flux2-klein-4b`), normalizes browser data URIs via `normalizeImageDataUriForGeneration()` (`src/utils/image-normalize.ts`), and supports `AbortController` + `/api/image-gen/generate/cancel` cancellation.
  - **Image Upscaling**: When `upscalerEnabled` is active, `localmind-app.tsx` stages attached images via `upscalerService.uploadImage()` (`POST /api/upscale/upload`) into `message.stagedImages`. `upscaleImageTool` (`src/services/tools/upscale-image.tool.ts`) calls `upscalerService.upscaleImage()` (`POST /api/upscale/run`) using `stagedImageId` or conversation image fallback, with `POST /api/upscale/run/cancel` cancellation.
  - **Conversation Image Indexing**: `src/utils/conversation-images.ts` (`collectConversationImages`, `resolveConversationImage`, `formatConversationImagesContext`) assigns chronological IDs (`img_1`, `img_2`, ...) across user uploads and generated/edited/upscaled results; `ChatService` injects this summary for tool-capable models and strips raw base64 `images` when the chat model lacks `vision`.
  - **Automatic Image Cleanup on Deletion**: `ImageCleanupService` (`src/services/image-cleanup.service.ts`) and `extractServerImagePathsFromMessages()` (`src/utils/conversation-images.ts`) delete local generated, edited, upscaled, and staged-upload files from disk when a conversation is deleted (`storeService.deleteConversation`), a project is deleted with its chats (`storeService.deleteProject(..., true)`), a reply is retried/removed (`storeService.removeMessageFromDB`, excluding still-referenced images), a temporary chat is exited or unloaded (`cleanupTemporaryChatImages` / `pagehide`), or an in-flight image request is aborted. Offline deletion failures are queued in `localStorage` (`localmind_pending_image_deletions`) and flushed in `storeService.initApp()`.
- **Adding an LLM Tool**:
  - Implement `ToolDefinition` (`src/services/tools/tool.interface.ts`) in `src/services/tools/<name>.tool.ts`.
  - Register it in `AVAILABLE_TOOLS` in `src/services/tools/index.ts` (and gate it in `getOllamaToolsSchema()` if controlled by a setting).
  - `ToolService` (`src/services/tool.service.ts`) invokes tools with `{ messageId, signal, ollamaModelName, onProgress, conversationImages, activeImageId }`, publishing live `onProgress` updates to `role: 'tool'` messages and processing generated attachments via `llmAttachmentService`.
- **Testing, Formatting & Linting**:
  - **Unit/Spec Tests**: Frontend specs (`*.spec.ts` / `*.spec.tsx`, e.g., `src/services/chat.service.spec.ts`, `src/components/localmind-app/localmind-app.spec.tsx`, `src/services/tools/*.tool.spec.ts`) use `@jest/globals` and `jest.mock(...)` for store/settings/nanoid dependencies.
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
├── requirements.txt            # av, faster-whisper, nvidia-cublas/cudnn (win/linux), fastapi, Flask, flask-cors, httpx, ollama, Pillow, piper-tts, python-multipart, uvicorn
├── llm_api.py                  # Flask app (port 5000): /api/chat (SSE), /api/tools/*, Ollama model routes, /api/open-explorer, registers image_gen & upscaler
├── code_execution.py           # Python (sys.executable -I -u) & Node.js runner in temp dirs (10s default, 30s max)
├── geo_tools.py                # OpenStreetMap Overpass & Photon place search + SSE helpers
├── tts_api.py                  # FastAPI app (port 8000): /health, /tts, /api/transcribe*, mounts tts router
├── whisper_stt.py              # WhisperSTTManager singleton (faster-whisper, CUDA/CPU runtime fallback, HF model download/delete/preload/unload)
├── default_voice_model/        # Committed default Piper .onnx/.onnx.json voice
├── tts/                        # FastAPI APIRouter (/api/tts)
│   ├── __init__.py
│   ├── catalog.py              # Built-in + downloadable Piper voices catalog & custom models/tts/*.onnx resolution
│   ├── routes.py               # /voices, /voices/{voice_id}/download (SSE), /voices/{voice_id} (DELETE)
│   └── voice_manager.py        # PiperVoice thread-safe cache, download, & deletion
├── image_gen/                  # Flask Blueprint (/api/image-gen)
│   ├── __init__.py
│   ├── routes.py               # /generate, /generate/cancel, /images/* (GET/DELETE/batch delete), /status, /storage*, /install, /models*
│   ├── catalog.py              # Curated stable-diffusion.cpp model catalog (txt2img, img2img, ref_edit) & custom weight scan
│   ├── generator.py            # Cancellable sd-cli/sd-server execution, txt2img/img2img/ref_edit modes, input image validation
│   ├── installer.py            # Downloads & extracts stable-diffusion.cpp release assets (CUDA/Vulkan/Metal/CPU)
│   ├── model_manager.py        # Model downloads (SSE) & deletion
│   └── storage.py              # Multi-drive storage paths, disk checks, data/.gitignore guard, & SSE drive migration
├── upscaler/                   # Flask Blueprint (/api/upscale)
│   ├── __init__.py
│   ├── routes.py               # /status, /install, /models*, /upload, /uploads/*, /images/*, /files/delete, /run, /run/cancel
│   ├── catalog.py              # Curated NCNN upscaler models, bundled + custom models/upscale scan, downloads/deletion
│   ├── installer.py            # Downloads & auto-bootstraps upscayl-ncnn binary & bundled models
│   └── runner.py               # Cancellable upscayl-bin execution, Pillow EXIF normalization, Lanczos target scaling
├── test_code_execution.py      # unittest suite for code_execution.py
├── test_geo_tools.py           # unittest suite for geo_tools.py
├── test_image_gen.py           # unittest suite for image_gen (generation, img2img, ref_edit, cancellation, storage, image deletion)
├── test_upscaler.py            # unittest suite for upscaler (catalog, installer, runner, upload, cancellation, file deletion)
├── test_tts_voices.py          # unittest suite for tts voice catalog & FastAPI routes
└── test_whisper_stt.py         # unittest suite for WhisperSTTManager & /api/transcribe*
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
  - Chat & Ollama proxy: `POST /api/chat` (SSE), `GET /api/models`, `POST /api/models/pull` (SSE), `DELETE /api/models`, `POST /api/show`, and `POST /api/open-explorer` (Windows Explorer file reveal).
  - Tool endpoints: `POST /api/tools/execute_code` (SSE, `DEFAULT_TIMEOUT_SECONDS = 10`, `MAX_TIMEOUT_SECONDS = 30`), `POST /api/tools/search_web` (searches Tavily, Brave, Serper, SearXNG, or DuckDuckGo using credentials from the Web Search settings), `POST /api/tools/search_nearby_places` (SSE), `POST /api/tools/search_place_by_query` (SSE).
  - Image Gen Blueprint (`/api/image-gen` in `backend/image_gen/routes.py`): `POST /generate`, `POST /generate/cancel`, `GET /images/<path:filename>`, `DELETE /images/<path:filename>`, `POST /images/delete`, `GET /status`, `POST /storage`, `POST /storage/move` (SSE), `POST /install` (SSE), `DELETE /install`, `GET /models`, `DELETE /models`, `POST /models/<model_id>/download` (SSE), `DELETE /models/<model_id>`.
  - Upscaler Blueprint (`/api/upscale` in `backend/upscaler/routes.py`): `GET /status`, `POST /install` (SSE), `DELETE /install`, `GET /models`, `POST /models/<model_id>/download` (SSE), `DELETE /models/<model_id>`, `POST /upload`, `GET /uploads/<path:filename>`, `DELETE /uploads/<path:filename>`, `GET /images/<path:filename>`, `DELETE /images/<path:filename>`, `POST /files/delete`, `POST /run`, `POST /run/cancel`.
  - *(Note: There is an existing `# TODO` in `llm_api.py` about evaluating Flask vs. FastAPI.)*
- **FastAPI (`tts_api.py`, port `8000`)**:
  - TTS endpoints: `GET /health`, `GET /tts?text=...&voice=...` (`FileResponse` `audio/wav`), `GET /api/tts/voices`, `POST /api/tts/voices/{voice_id}/download` (SSE), `DELETE /api/tts/voices/{voice_id}`.
  - STT endpoints: `POST /api/transcribe` (multipart audio upload -> `faster-whisper` `{ "text", "durationMs", "device", "model" }`), `GET /api/transcribe/status`, `GET /api/transcribe/models`, `POST /api/transcribe/models/download`, `DELETE /api/transcribe/models/{model_id}`, `POST /api/transcribe/preload`, `POST /api/transcribe/unload`.
  - Uses `lifespan` cache cleanup (`tts_cache/`), `CORSMiddleware`, `MAX_CHARS = 5000`, `inflight` request deduplication, SHA-256 WAV caching, and a thread-safe `WhisperSTTManager` singleton (CUDA `int8_float16` default with automatic CPU `int8` fallback).
- **Security & Privacy Boundaries**:
  - `/api/tools/execute_code` and all image/upload deletion routes (`/api/image-gen/images/*`, `/api/upscale/images/*`, `/api/upscale/uploads/*`, `/api/upscale/files/delete`) check the `Origin` header (when present) and restrict requests to `localhost`, `127.0.0.1`, or `::1` (note: temp-dir code execution is not an OS security sandbox).
  - Image serving and deletion routes validate filenames (`[A-Za-z0-9._-]+`, allowed image extensions `.png`, `.jpg`, `.jpeg`, `.webp`) and resolve paths strictly within `data/generated_images/` (or configured custom `image_gen` storage dirs) and `data/uploads/` to prevent path traversal.
  - All generated, edited, upscaled, and uploaded user images stay strictly local: `data/`, `data/generated_images/`, `data/uploads/`, `generated_images/`, `uploads/`, `tmp/`, `tts_cache/`, `modules/`, and `models/{image,tts,upscale}/` are excluded in `.gitignore`, and backend storage helpers write a defense-in-depth `data/.gitignore` (`*`) whenever files are written under `data/`.
