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

describe('AudioRecorderService transcription settings', () => {
  const fetchMock = jest.fn<typeof fetch>();
  const originalFetch = globalThis.fetch;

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
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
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
});
