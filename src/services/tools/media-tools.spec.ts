import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

jest.mock('../settings.service', () => ({
  settingsState: {
    transcriptionModel: 'small',
    transcriptionLanguage: 'auto',
    transcriptionDevice: 'auto',
    transcriptionComputeType: 'auto',
  },
}));

import { collectConversationImages, extractServerImagePathsFromMessages } from '../../utils/conversation-images';
import { extractVideoFramesTool } from './extract-video-frames.tool';
import { transcribeMediaTool } from './transcribe-media.tool';

describe('Step 4 media tools and frame lifecycle', () => {
  const originalFetch = globalThis.fetch;

  const videoFile = {
    id: 'file_1',
    messageId: 'u1',
    role: 'user' as const,
    fileId: 'vid1',
    fileName: 'vid1.mp4',
    originalName: 'demo.mp4',
    fileUrl: 'http://localhost:5000/api/files/vid1.mp4',
    extension: 'mp4',
    mimeType: 'video/mp4',
    category: 'video' as const,
    sizeBytes: 20480,
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('transcribes media forwarding Whisper settings from settingsState', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        source: 'whisper',
        segmentCount: 1,
        content: '[00:00.0 - 00:02.0] Hello world',
      }),
    } as Response));
    globalThis.fetch = fetchMock;

    const result = await transcribeMediaTool.execute(
      { file_id: 'file_1', language: 'en', search: 'Hello' },
      { conversationFiles: [videoFile] },
    );

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      file_id: 'vid1.mp4',
      original_name: 'demo.mp4',
      model: 'small',
      device: 'auto',
      compute_type: 'auto',
      language: 'en',
      search: 'Hello',
    });
    expect(result).toMatchObject({ status: 'success', id: 'file_1', originalName: 'demo.mp4' });
  });

  it('extracts video frames, resolves absolute URLs, and indexes/cleans them via conversation-images', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        mode: 'interval',
        frameCount: 2,
        frames: [
          { imageId: 'fr1', fileName: 'fr1.jpg', imageUrl: '/api/upscale/uploads/fr1.jpg', width: 640, height: 360, timestampSeconds: 1.5, formattedTime: '00:01.5' },
          { imageId: 'fr2', fileName: 'fr2.jpg', imageUrl: '/api/upscale/uploads/fr2.jpg', width: 640, height: 360, timestampSeconds: 4.5, formattedTime: '00:04.5' },
        ],
      }),
    } as Response));
    globalThis.fetch = fetchMock;

    const result = await extractVideoFramesTool.execute(
      { file_id: 'demo.mp4', max_frames: 2 },
      { conversationFiles: [videoFile] },
    );

    expect(result.frames[0].imageUrl).toBe('http://localhost:5000/api/upscale/uploads/fr1.jpg');

    const toolMsg = {
      id: 't1',
      role: 'tool' as const,
      name: 'extract_video_frames',
      content: JSON.stringify(result),
      timestamp: 2,
    };
    const { entries } = collectConversationImages([toolMsg]);
    expect(entries.map(e => e.id)).toEqual(['img_1', 'img_2']);
    expect(entries[0].prompt).toContain('00:01.5');
    expect(entries[0].prompt).toContain('demo.mp4');
    expect(extractServerImagePathsFromMessages([toolMsg])).toEqual([
      '/api/upscale/uploads/fr1.jpg',
      '/api/upscale/uploads/fr2.jpg',
    ]);
  });
});
