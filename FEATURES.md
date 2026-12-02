# Planned Features

This document tracks new features to add to **LocalMind**, broken down into concrete implementation steps.

---

## 1. Local Whisper Speech-to-Text & Live Audio Waveform Visualizer

Replace the browser's built-in Web Speech API dictation (`SpeechRecognitionService` in `src/services/speech-recognition.service.ts`) with a local **`faster-whisper`** speech-to-text pipeline and a live audio waveform visualizer inside `localmind-composer`.

### Step 1: Backend Dependencies & Configuration (`backend/`)

- Add `faster-whisper` and `python-multipart` to `backend/requirements.txt`.
- Support configuring the Whisper model size via an environment variable (defaulting to `WHISPER_MODEL=large-v3-turbo`, i.e., `dropbox-dash/faster-whisper-large-v3-turbo`, with `small` or `base` as easy fallbacks for lower-spec CPUs).

### Step 2: Whisper Model Singleton & FastAPI Transcription Endpoint (`backend/`)

- Create a lazy-loaded, cached `WhisperModel` singleton (initializing on first request so backend startup remains instant).
- Auto-detect hardware at runtime: use `device="cuda", compute_type="float16"` when CUDA is available, falling back to `device="cpu", compute_type="int8"`.
- Expose `POST /api/transcribe` on the FastAPI server (`backend/tts_api.py` or a dedicated/mounted FastAPI router on port `8000`):
  1. Accept an uploaded audio file via `multipart/form-data` (e.g., `audio/webm`, `audio/ogg`, or `audio/wav`).
  2. Write the upload to a temporary file, run transcription with `vad_filter=True` (Silero VAD to prevent silence hallucinations) and `beam_size=1` (low-latency greedy decoding), and always delete the temporary file in a `finally` block.
  3. Return JSON: `{ "text": "<punctuated transcript>" }`.

### Step 3: Frontend Audio Recording & Analyser Service (`src/services/`)

- Replace the `SpeechRecognition` logic in `src/services/speech-recognition.service.ts` (or introduce a dedicated `src/services/audio-recorder.service.ts` + transcription client) using:
  - `navigator.mediaDevices.getUserMedia({ audio: true })`
  - `MediaRecorder` for capturing audio blobs
  - Web Audio API (`AudioContext` + `AnalyserNode`) for real-time frequency/time-domain amplitude data
- Cleanly stop all `MediaStream` tracks and close `AudioContext` on stop or cancel.
- Surface microphone permission or recording errors via `Alert.error(...)` (`src/services/alert.service.ts`).

### Step 4: Live Audio Waveform Visualizer Component (`src/components/`)

- Build a modular `<localmind-audio-visualizer>` Stencil component (or `<canvas>` bar/wave animation) driven by `requestAnimationFrame` and `AnalyserNode` audio levels so it reacts to the user's voice in real time.
- Follow LocalMind's StencilJS conventions: no `private` keyword on class properties/methods, `!` definite assignment assertions on uninitialized properties/refs/`@Event` emitters, styles in `.css` files (no inline `style={{...}}`), and `requestAnimationFrame` cleanup in `disconnectedCallback()`.

### Step 5: Composer Dictation Flow & State Transitions (`src/components/localmind-composer/`)

Implement the three-state dictation workflow inside `localmind-composer`:

1. **Idle State (Default):** Standard textarea, attachment chips, model selector, toggles, mic button, and send button.
2. **Listening State (Mic Clicked):**
   - Transform the composer input area into the live audio waveform visualizer with a subtle elapsed recording timer (e.g., `0:04`).
   - **Cancel / Discard button (`x-lg`):** Aborts recording, discards audio, and restores the normal text input while preserving any `basePromptText` typed before clicking the mic.
   - **Active Mic / Check button:** Stops recording, transcribes the audio, and inserts the transcript into the textarea for review/editing before sending.
   - **Send button (or `Enter` key):** Immediately stops recording, transitions to **Transcribing**, transcribes the audio, and automatically submits `promptEvent` (including any attached files).
3. **Transcribing State:**
   - Disable Send/Mic controls and show a `"Transcribing..."` indicator with `<sl-spinner>` while `POST /api/transcribe` runs.
   - Merge the returned punctuated transcript with any pre-existing `basePromptText`, emit `promptEvent` if triggered via Send, and reset the composer back to the idle state.

- Match existing Shoelace button sizing (`40px` circular buttons, `1.2rem` icons) using `<sl-icon-button>`, `<sl-tooltip>`, and `<sl-spinner>`, and clean up `requestAnimationFrame` loops, `MediaRecorder`, and `MediaStream` tracks in `disconnectedCallback()`.
