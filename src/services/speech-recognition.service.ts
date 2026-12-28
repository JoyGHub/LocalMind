import { Alert } from './alert.service';
import { settingsState } from './settings.service';
import { WhisperDownloadProgress, WhisperModelInfo, WhisperStatus } from '../types/interfaces';
import { readSseStream } from '../utils/sse-client';

const TRANSCRIBE_BASE_URL = 'http://localhost:8000/api/transcribe';

export class AudioRecorderService {
  mediaRecorder!: MediaRecorder | null;
  audioContext!: AudioContext | null;
  analyserNode!: AnalyserNode | null;
  mediaStream!: MediaStream | null;
  chunks!: Blob[];
  isRecording: boolean = false;
  startTime: number = 0;
  private browserRecognition: SpeechRecognition | null = null;
  private browserRecognitionCompletion: Promise<string> | null = null;
  private resolveBrowserRecognition?: (transcript: string) => void;
  private browserRecognitionError: Error | null = null;

  isBrowserSpeechRecognitionAvailable(): boolean {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  startBrowserSpeechRecognition(): void {
    const SpeechRecognitionConstructor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionConstructor) {
      throw new Error('Browser speech recognition is not supported.');
    }

    const recognition = new SpeechRecognitionConstructor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = settingsState.transcriptionLanguage === 'auto' ? navigator.language || 'en-US' : settingsState.transcriptionLanguage;
    this.browserRecognition = recognition;
    this.browserRecognitionError = null;
    this.browserTranscript = '';
    this.browserRecognitionCompletion = new Promise<string>(resolve => {
      this.resolveBrowserRecognition = resolve;
    });

    recognition.onresult = event => {
      const finalResults: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results.item(i);
        if (result.isFinal) {
          finalResults.push(result.item(0).transcript);
        }
      }
      this.browserTranscript = finalResults.join('');
    };
    recognition.onerror = event => {
      this.browserRecognitionError = new Error(`Browser speech recognition failed: ${event.error}`);
      this.isRecording = false;
    };
    recognition.onend = () => {
      this.isRecording = false;
      this.browserRecognition = null;
      this.resolveBrowserRecognition?.(this.browserTranscript);
    };

    try {
      recognition.start();
      this.isRecording = true;
      this.startTime = Date.now();
    } catch (error) {
      this.browserRecognition = null;
      this.browserRecognitionCompletion = null;
      this.resolveBrowserRecognition = undefined;
      throw error;
    }
  }

  private browserTranscript: string = '';

  async stopBrowserSpeechRecognition(): Promise<string> {
    const completion = this.browserRecognitionCompletion;
    if (!completion) {
      throw new Error('No active browser speech recognition session.');
    }

    if (this.browserRecognition && this.isRecording) {
      this.browserRecognition.stop();
    }

    try {
      const transcript = await completion;
      if (this.browserRecognitionError) {
        throw this.browserRecognitionError;
      }
      return transcript;
    } finally {
      if (this.browserRecognitionCompletion === completion) {
        this.browserRecognitionCompletion = null;
        this.resolveBrowserRecognition = undefined;
        this.browserRecognitionError = null;
        this.browserTranscript = '';
      }
    }
  }

  async startRecording(): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaStream = stream;

      this.audioContext = new AudioContext();
      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 1024;
      this.analyserNode.smoothingTimeConstant = 0.75;

      const source = this.audioContext.createMediaStreamSource(stream);
      source.connect(this.analyserNode);

      let mimeType = '';
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        mimeType = 'audio/webm;codecs=opus';
      } else if (MediaRecorder.isTypeSupported('audio/webm')) {
        mimeType = 'audio/webm';
      }

      this.mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      this.mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) {
          this.chunks.push(event.data);
        }
      };

      this.isRecording = true;
      this.startTime = Date.now();
      this.chunks = [];

      this.mediaRecorder.start(250);
    } catch (err: any) {
      const message = err?.message || 'Could not access microphone';
      Alert.error(`Recording error: ${message}`);
      this.cleanup();
    }
  }

  stopRecording(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
        reject(new Error('No active recording'));
        return;
      }

      this.mediaRecorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: this.mediaRecorder?.mimeType || 'audio/webm' });
        this.cleanup();
        this.isRecording = false;
        resolve(blob);
      };

      this.mediaRecorder.stop();
    });
  }

  cancelRecording(): void {
    if (this.browserRecognition) {
      const recognition = this.browserRecognition;
      this.browserRecognition = null;
      recognition.onend = null;
      recognition.onerror = null;
      recognition.abort();
      this.resolveBrowserRecognition?.('');
      this.browserRecognitionCompletion = null;
      this.resolveBrowserRecognition = undefined;
      this.browserRecognitionError = null;
      this.browserTranscript = '';
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }
    this.cleanup();
    this.isRecording = false;
    this.chunks = [];
  }

  cleanup(): void {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close();
    }
    this.mediaRecorder = null;
    this.audioContext = null;
    this.analyserNode = null;
    this.mediaStream = null;
  }

  getAnalyserNode(): AnalyserNode | null {
    return this.analyserNode;
  }

  getElapsedTime(): number {
    if (!this.isRecording) {
      return 0;
    }
    return Date.now() - this.startTime;
  }

  async transcribeAudio(audioBlob: Blob): Promise<string> {
    const formData = new FormData();
    formData.append('file', audioBlob, 'recording.webm');
    formData.append('model', settingsState.transcriptionModel || 'small');
    formData.append('language', settingsState.transcriptionLanguage || 'auto');
    formData.append('device', settingsState.transcriptionDevice || 'auto');
    formData.append('compute_type', settingsState.transcriptionComputeType || 'auto');

    try {
      const response = await fetch(TRANSCRIBE_BASE_URL, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ detail: 'Transcription failed' }));
        throw new Error(errorData.detail || 'Transcription failed');
      }

      const data = await response.json();
      return data.text;
    } finally {
      if (!settingsState.keepWhisperLoaded) {
        await this.unloadModel();
      }
    }
  }

  async getStatus(): Promise<WhisperStatus> {
    try {
      const response = await fetch(`${TRANSCRIBE_BASE_URL}/status`);
      if (!response.ok) {
        throw new Error('Failed to fetch Whisper status');
      }
      return await response.json();
    } catch {
      return {
        backendOnline: false,
        activeModel: settingsState.transcriptionModel || 'small',
        actualDevice: 'cpu',
        gpuName: null,
        computeType: null,
        fallbackReason: null,
        isLoaded: false,
      };
    }
  }

  async getModels(): Promise<WhisperModelInfo[]> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/models`);
    if (!response.ok) {
      throw new Error('Failed to fetch Whisper models');
    }
    const data = await response.json();
    return data.models || [];
  }

  async downloadModel(modelId: string): Promise<WhisperStatus> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/models/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId }),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ detail: 'Download failed' }));
      throw new Error(errorData.detail || 'Download failed');
    }
    return await response.json();
  }

  async attachModelDownloadStream(
    modelId: string,
    onProgress?: (progress: WhisperDownloadProgress) => void,
  ): Promise<boolean> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/models/${encodeURIComponent(modelId)}/download/stream`, {
      method: 'GET',
    });
    if (response.status === 204 || response.status === 404) {
      return false;
    }
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ detail: 'Stream attach failed' }));
      throw new Error(errorData.detail || 'Stream attach failed');
    }

    let lastProgress = null as WhisperDownloadProgress | null;
    await readSseStream<WhisperDownloadProgress>(response, progress => {
      if (progress && typeof progress === 'object') {
        lastProgress = progress;
        onProgress?.(progress);
      }
    });

    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || `Failed to download "${modelId}".`);
    }
    return true;
  }

  async deleteModel(modelId: string): Promise<void> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ detail: 'Delete failed' }));
      throw new Error(errorData.detail || 'Delete failed');
    }
  }

  async preloadModel(model?: string): Promise<WhisperStatus> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/preload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || settingsState.transcriptionModel || 'small',
        device: settingsState.transcriptionDevice || 'auto',
        computeType: settingsState.transcriptionComputeType || 'auto',
      }),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ detail: 'Preload failed' }));
      throw new Error(errorData.detail || 'Preload failed');
    }
    return await response.json();
  }

  async unloadModel(): Promise<WhisperStatus> {
    const response = await fetch(`${TRANSCRIBE_BASE_URL}/unload`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ detail: 'Unload failed' }));
      throw new Error(errorData.detail || 'Unload failed');
    }
    return await response.json();
  }
}

export const audioRecorderService = new AudioRecorderService();
