import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('./settings.service', () => ({
  settingsState: {
    transcriptionModel: 'small',
    transcriptionLanguage: 'auto',
    transcriptionDevice: 'auto',
    transcriptionComputeType: 'auto',
    keepWhisperLoaded: true,
  },
}));

import { settingsState } from './settings.service';
import { audioRecorderService } from './speech-recognition.service';

class MockSpeechRecognition implements SpeechRecognition {
  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  static latest: MockSpeechRecognition | undefined;

  constructor() {
    MockSpeechRecognition.latest = this;
  }

  start() {}

  stop() {
    this.onend?.();
  }

  abort() {
    this.onend?.();
  }
}

describe('AudioRecorderService transcription settings', () => {
  const fetchMock = jest.fn<typeof fetch>();
  const originalFetch = globalThis.fetch;
  const originalSpeechRecognition = window.SpeechRecognition;

  beforeEach(() => {
    Object.assign(settingsState, {
      transcriptionModel: 'medium',
      transcriptionLanguage: 'ro',
      transcriptionDevice: 'cpu',
      transcriptionComputeType: 'int8',
      keepWhisperLoaded: true,
    });
    fetchMock.mockReset();
    globalThis.fetch = fetchMock;
    window.SpeechRecognition = MockSpeechRecognition;
  });

  afterEach(() => {
    audioRecorderService.cancelRecording();
    globalThis.fetch = originalFetch;
    window.SpeechRecognition = originalSpeechRecognition;
  });

  it('passes saved transcription preferences to the backend', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ text: 'Salut' }) } as Response);

    await expect(audioRecorderService.transcribeAudio(new Blob(['audio']))).resolves.toBe('Salut');

    const formData = fetchMock.mock.calls[0][1]?.body as FormData;
    expect(formData.get('model')).toBe('medium');
    expect(formData.get('language')).toBe('ro');
    expect(formData.get('device')).toBe('cpu');
    expect(formData.get('compute_type')).toBe('int8');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('unloads the Whisper model after transcription when keeping it loaded is disabled', async () => {
    settingsState.keepWhisperLoaded = false;
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ text: 'Salut' }) } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          backendOnline: true,
          activeModel: 'medium',
          actualDevice: 'cpu',
          gpuName: null,
          computeType: 'int8',
          fallbackReason: null,
          isLoaded: false,
        }),
      } as Response);

    await expect(audioRecorderService.transcribeAudio(new Blob(['audio']))).resolves.toBe('Salut');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:8000/api/transcribe/unload');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');
  });

  it('uses the browser language preference and returns final browser speech results', async () => {
    audioRecorderService.startBrowserSpeechRecognition();
    const recognition = MockSpeechRecognition.latest;
    if (!recognition) throw new Error('Speech recognition was not initialized.');
    const event = new Event('result') as SpeechRecognitionEvent;
    const result: SpeechRecognitionResult = {
      isFinal: true,
      length: 1,
      item: () => ({ transcript: 'Salut', confidence: 1 }),
    };
    Object.defineProperty(event, 'resultIndex', { value: 0 });
    Object.defineProperty(event, 'results', { value: { length: 1, item: () => result } });
    recognition.onresult?.(event);

    expect(recognition.lang).toBe('ro');
    expect(recognition.continuous).toBe(true);
    await expect(audioRecorderService.stopBrowserSpeechRecognition()).resolves.toBe('Salut');
  });

  it('reports browser speech-recognition errors when stopping', async () => {
    audioRecorderService.startBrowserSpeechRecognition();
    const recognition = MockSpeechRecognition.latest;
    if (!recognition) throw new Error('Speech recognition was not initialized.');
    const event = new Event('error') as SpeechRecognitionErrorEvent;
    Object.defineProperty(event, 'error', { value: 'not-allowed' });
    recognition.onerror?.(event);
    recognition.onend?.();

    await expect(audioRecorderService.stopBrowserSpeechRecognition()).rejects.toThrow('not-allowed');
  });
});
