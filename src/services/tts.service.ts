import { TtsVoice, TtsVoiceDownloadProgress, TtsVoicesResponse } from '../types/interfaces';
import { Alert } from './alert.service';
import { settingsState } from './settings.service';

export class TtsService {
  static readonly baseUrl = 'http://localhost:8000';
  static readonly apiUrl = `${TtsService.baseUrl}/api/tts`;

  static currentAudio: HTMLAudioElement | null = null;
  static currentUtterance: SpeechSynthesisUtterance | null = null;
  static abortController: AbortController | null = null;
  static animationFrameId: number | null = null;

  static cachedText = '';
  static cachedCacheKey = '';
  static cachedUrl: string | null = null;
  static requestGeneration = 0;

  static onStateChange: (state: { isGenerating: boolean; isPlaying: boolean; currentTime: number; duration: number }) => void = () => { };

  static updateUI(isGenerating = false) {
    let isPlaying = false;
    let currentTime = 0;
    let duration = 0;

    if (this.currentAudio) {
      isPlaying = !this.currentAudio.paused;
      currentTime = this.currentAudio.currentTime || 0;
      duration = this.currentAudio.duration || 0;
    } else if (this.currentUtterance) {
      isPlaying = speechSynthesis.speaking && !speechSynthesis.paused;
    }

    this.onStateChange({ isGenerating, isPlaying, currentTime, duration });
  }

  static startSmoothUIUpdate() {
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);

    const loop = () => {
      if (this.currentAudio && !this.currentAudio.paused) {
        this.updateUI();
      }
      this.animationFrameId = requestAnimationFrame(loop);
    };
    this.animationFrameId = requestAnimationFrame(loop);
  }

  static stopSmoothUIUpdate() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  static async speak(text: string) {
    const formattedText = this.formatText(text);

    if (!formattedText) {
      Alert.error('There is no text to speak.');
      this.updateUI(false);
      return;
    }

    this.stop();
    const generation = ++this.requestGeneration;
    this.updateUI(true);

    const activeVoice = settingsState.defaultTtsVoice || '';
    const cacheKey = `${activeVoice || 'default'}:${formattedText}`;

    if (cacheKey === this.cachedCacheKey && this.cachedUrl) {
      this.playAudioUrl(this.cachedUrl);
      return;
    }

    if (await this.isPiperAvailable()) {
      if (generation !== this.requestGeneration) return;
      await this.generateAndPlayPiperAudio(formattedText, activeVoice, cacheKey, generation);
      return;
    }

    if (generation !== this.requestGeneration) return;

    if ('speechSynthesis' in window) {
      this.playNative(formattedText);
      return;
    }

    this.updateUI(false);
    Alert.error('No TTS options available.');
  }

  static async previewVoice(voiceId: string, sampleText = 'Hello! This is a short voice preview in English.') {
    const formattedText = this.formatText(sampleText);
    if (!formattedText) {
      return;
    }

    this.stop();
    const generation = ++this.requestGeneration;
    this.updateUI(true);

    const cacheKey = `${voiceId}:${formattedText}`;
    if (cacheKey === this.cachedCacheKey && this.cachedUrl) {
      this.playAudioUrl(this.cachedUrl);
      return;
    }

    if (await this.isPiperAvailable()) {
      if (generation !== this.requestGeneration) return;
      await this.generateAndPlayPiperAudio(formattedText, voiceId, cacheKey, generation);
      return;
    }

    if (generation !== this.requestGeneration) return;
    this.updateUI(false);
    Alert.error('TTS backend is unavailable.');
  }

  static async isPiperAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`);
      return response.ok;
    } catch {
      return false;
    }
  }

  static async getVoices(): Promise<{
    voices: TtsVoice[];
    builtInVoiceId: string;
    voicesDir: string;
    activeDownloads?: Record<string, TtsVoiceDownloadProgress>;
  }> {
    const response = await fetch(`${this.apiUrl}/voices`);
    if (!response.ok) {
      const body = await response.text();
      throw new Error(body || `Failed to load TTS voices (${response.status}).`);
    }
    const data = (await response.json()) as TtsVoicesResponse;
    return {
      voices: Array.isArray(data.voices) ? data.voices : [],
      builtInVoiceId: data.builtInVoiceId || 'en_US-hfc_female-medium',
      voicesDir: data.voicesDir || 'models/tts',
      activeDownloads: data.activeDownloads && typeof data.activeDownloads === 'object' ? data.activeDownloads : {},
    };
  }

  static invalidateCacheForVoice(voiceId: string) {
    if (voiceId && this.cachedCacheKey.startsWith(`${voiceId}:`)) {
      if (this.cachedUrl) {
        URL.revokeObjectURL(this.cachedUrl);
        this.cachedUrl = null;
      }
      this.cachedCacheKey = '';
      this.cachedText = '';
    }
  }

  private static async consumeVoiceDownloadSse(
    response: Response,
    onProgress?: (progress: TtsVoiceDownloadProgress) => void,
  ): Promise<TtsVoiceDownloadProgress | null> {
    let lastProgress: TtsVoiceDownloadProgress | null = null;
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const processEvent = (eventText: string) => {
        const dataLines = eventText
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trim())
          .filter(Boolean);
        if (!dataLines.length) return;
        try {
          const progress = JSON.parse(dataLines.join('\n')) as TtsVoiceDownloadProgress;
          lastProgress = progress;
          onProgress?.(progress);
        } catch {
          // Ignore malformed SSE frames and keep the stream alive.
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          processEvent(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
        }
      }
      if (buffer.trim()) processEvent(buffer);
    }
    return lastProgress;
  }

  static async downloadVoice(voiceId: string, onProgress?: (progress: TtsVoiceDownloadProgress) => void): Promise<void> {
    const response = await fetch(`${this.apiUrl}/voices/${encodeURIComponent(voiceId)}/download`, {
      method: 'POST',
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(body || `Voice download failed (${response.status}).`);
    }

    const lastProgress = await this.consumeVoiceDownloadSse(response, onProgress);
    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Voice download failed.');
    }
  }

  static async attachVoiceDownloadStream(
    voiceId: string,
    onProgress?: (progress: TtsVoiceDownloadProgress) => void,
  ): Promise<boolean> {
    const response = await fetch(`${this.apiUrl}/voices/${encodeURIComponent(voiceId)}/download/stream`, {
      method: 'GET',
    });
    if (response.status === 204 || response.status === 404) {
      return false;
    }
    if (!response.ok) {
      const body = await response.text();
      throw new Error(body || `Voice download stream attach failed (${response.status}).`);
    }

    const lastProgress = await this.consumeVoiceDownloadSse(response, onProgress);
    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Voice download failed.');
    }
    return true;
  }

  static async deleteVoice(voiceId: string): Promise<void> {
    const response = await fetch(`${this.apiUrl}/voices/${encodeURIComponent(voiceId)}`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        detail = payload?.detail || '';
      } catch {
        detail = await response.text();
      }
      throw new Error(detail || `Failed to delete voice (${response.status}).`);
    }
  }

  static async generateAndPlayPiperAudio(text: string, voice?: string, cacheKey?: string, generation = this.requestGeneration) {
    try {
      this.abortController = new AbortController();
      const activeVoice = voice ?? settingsState.defaultTtsVoice ?? '';
      const params = new URLSearchParams({ text });
      if (activeVoice) {
        params.set('voice', activeVoice);
      }
      const response = await fetch(`${this.baseUrl}/tts?${params.toString()}`, {
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const payload = await response.json();
          detail = payload?.detail || detail;
        } catch {
          const textBody = await response.text().catch(() => '');
          if (textBody) detail = textBody;
        }
        if (generation === this.requestGeneration) {
          Alert.error('TTS Error: ' + detail);
          this.updateUI(false);
        }
        return;
      }

      const blob = await response.blob();
      if (generation !== this.requestGeneration) return;

      const url = URL.createObjectURL(blob);

      if (this.cachedUrl) {
        URL.revokeObjectURL(this.cachedUrl);
      }

      this.cachedText = text;
      this.cachedCacheKey = cacheKey ?? `${activeVoice || 'default'}:${text}`;
      this.cachedUrl = url;
      this.playAudioUrl(url);
    } catch (error: any) {
      if (error.name !== 'AbortError' && generation === this.requestGeneration) {
        Alert.error('Network or playback error.');
        this.updateUI(false);
      }
    }
  }

  static playAudioUrl(url: string) {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
    }

    this.currentAudio = new Audio(url);

    this.currentAudio.onloadedmetadata = () => {
      this.updateUI(false);
    };

    this.currentAudio.onplay = () => {
      this.startSmoothUIUpdate();
      this.updateUI();
    };

    this.currentAudio.onpause = () => {
      this.stopSmoothUIUpdate();
      this.updateUI();
    };
    this.currentAudio.ontimeupdate = () => {
      this.updateUI();
    };
    this.currentAudio.onended = () => {
      this.stopSmoothUIUpdate();
      this.currentAudio?.pause();
      this.currentAudio = null;
      this.updateUI(false);
    };

    this.currentAudio.play().catch(error => {
      console.error('Playback failed', error);
      this.updateUI(false);
    });
  }

  static playNative(text: string) {
    speechSynthesis.cancel();

    this.currentUtterance = new SpeechSynthesisUtterance(text);
    this.currentUtterance.rate = 1;
    this.currentUtterance.pitch = 1;
    this.currentUtterance.volume = 1;

    this.currentUtterance.onstart = () => this.updateUI();
    this.currentUtterance.onpause = () => this.updateUI();
    this.currentUtterance.onresume = () => this.updateUI();
    this.currentUtterance.onend = () => {
      this.currentUtterance = null;
      this.updateUI(false);
    };

    speechSynthesis.speak(this.currentUtterance);
  }

  static replay() {
    if (this.cachedUrl) {
      this.playAudioUrl(this.cachedUrl);
      return;
    }

    if (this.cachedText) {
      this.speak(this.cachedText);
    }
  }

  static togglePlay() {
    if (this.currentAudio) {
      if (this.currentAudio.paused) {
        if (this.currentAudio.currentTime >= this.currentAudio.duration && this.currentAudio.duration > 0) {
          this.currentAudio.currentTime = 0;
        }
        this.currentAudio.play().catch(() => this.updateUI(false));
      } else {
        this.currentAudio.pause();
      }
    } else if (this.currentUtterance) {
      if (speechSynthesis.speaking) {
        if (speechSynthesis.paused) speechSynthesis.resume();
        else speechSynthesis.pause();
        this.updateUI();
      }
    } else if (this.cachedUrl) {
      this.playAudioUrl(this.cachedUrl);
    }
  }

  static seek(seconds: number) {
    if (this.currentAudio) {
      this.currentAudio.currentTime = seconds;
      this.updateUI();
    }
  }

  static stop() {
    this.requestGeneration++;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      this.currentAudio = null;
    }
    if ('speechSynthesis' in window) {
      speechSynthesis.cancel();
      this.currentUtterance = null;
    }
    this.stopSmoothUIUpdate();
    this.updateUI(false);
  }

  static formatText(text: string): string {
    return text
      .replace(/[*_`]/g, '')
      .replace(/([\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDC00-\uDFFF])/g, '')
      .replace(/https?:\/\/\S+/g, 'link')
      .replace(/&/g, 'and')
      .replace(/%/g, ' percent')
      .trim()
      .replace(/\s+/g, ' ');
  }
}
