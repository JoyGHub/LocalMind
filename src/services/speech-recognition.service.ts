import { Alert } from './alert.service';
import { settingsState } from './settings.service';
import { WhisperModelInfo, WhisperStatus } from '../types/interfaces';

const TRANSCRIBE_BASE_URL = 'http://localhost:8000/api/transcribe';

export class AudioRecorderService {
  mediaRecorder!: MediaRecorder | null;
  audioContext!: AudioContext | null;
  analyserNode!: AnalyserNode | null;
  mediaStream!: MediaStream | null;
  chunks!: Blob[];
  isRecording: boolean = false;
  startTime: number = 0;

  async startRecording(): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaStream = stream;

      this.audioContext = new AudioContext();
      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.8;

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
