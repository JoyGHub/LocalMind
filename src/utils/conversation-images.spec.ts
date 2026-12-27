import { describe, expect, it } from '@jest/globals';
import { Message } from '../types/interfaces';
import {
  collectConversationImages,
  extractServerImagePathsFromMessages,
  formatConversationImagesContext,
  getImageDisplayLabel,
  normalizeLocalServerImagePath,
  resolveConversationImage,
  toImageDataUri,
} from './conversation-images';

describe('conversation-images', () => {
  it('infers MIME types from raw base64 prefixes and preserves existing data URIs', () => {
    expect(toImageDataUri('iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(toImageDataUri('/9j/4AAQSkZJRg==')).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    expect(toImageDataUri('UklGRg==')).toBe('data:image/webp;base64,UklGRg==');
    expect(toImageDataUri('raw', 'image/jpeg')).toBe('data:image/jpeg;base64,raw');
    expect(toImageDataUri('data:image/webp;base64,abc')).toBe('data:image/webp;base64,abc');
  });

  it('indexes uploaded and generated images chronologically and resolves references flexibly', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: 'Edit this photo',
        timestamp: 1,
        images: ['iVBORw0KGgo='],
        attachedFiles: [
          { name: 'notes.txt', size: 100, type: 'text/plain' },
          { name: 'cat.png', size: 2048, type: 'image/png' },
        ],
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Here is the generated version.',
        timestamp: 2,
        attachment: {
          type: 'generated-image',
          name: 'gen-1.png',
          url: 'http://localhost:5000/api/image-gen/images/gen-1.png',
          prompt: 'watercolor cat',
        },
      },
    ];

    const index = collectConversationImages(messages);
    expect(index.entries).toHaveLength(2);
    expect(index.entries[0]).toMatchObject({
      id: 'img_1',
      source: 'upload',
      fileName: 'cat.png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
    });
    expect(index.entries[1]).toMatchObject({
      id: 'img_2',
      source: 'generated',
      fileName: 'gen-1.png',
      imageData: 'http://localhost:5000/api/image-gen/images/gen-1.png',
    });

    expect(resolveConversationImage('`img_1`', index.entries)?.id).toBe('img_1');
    expect(resolveConversationImage('2', index.entries)?.id).toBe('img_2');
    expect(resolveConversationImage('latest', index.entries)?.id).toBe('img_2');
    expect(resolveConversationImage('latest_upload', index.entries)?.id).toBe('img_1');
    expect(resolveConversationImage('cat.png', index.entries)?.id).toBe('img_1');
    expect(resolveConversationImage('gen-1.png', index.entries)?.id).toBe('img_2');
    expect(resolveConversationImage('missing.png', index.entries)).toBeUndefined();

    const summary = formatConversationImagesContext(index.entries);
    expect(summary).toContain('img_1: uploaded image (file: "cat.png")');
    expect(summary).toContain('img_2: generated image (file: "gen-1.png", prompt: "watercolor cat") [most recent]');
    expect(summary).toContain('actual filenames or frame timestamps');
  });

  it('produces readable display labels for extracted video frames and disambiguates multiple videos', () => {
    const singleVideoHistory: Message[] = [
      {
        id: 't-frames-1',
        role: 'tool',
        name: 'extract_video_frames',
        timestamp: 1,
        content: JSON.stringify({
          status: 'success',
          originalName: 'clip1.mp4',
          frames: [
            { imageId: 'f1', fileName: 'f1.jpg', imageUrl: '/api/upscale/uploads/f1.jpg', formattedTime: '00:01.5' },
          ],
        }),
      },
    ];
    const singleIndex = collectConversationImages(singleVideoHistory);
    expect(getImageDisplayLabel(singleIndex.entries[0], singleIndex.entries)).toBe('frame at 00:01.5');

    const multiVideoHistory: Message[] = [
      ...singleVideoHistory,
      {
        id: 't-frames-2',
        role: 'tool',
        name: 'extract_video_frames',
        timestamp: 2,
        content: JSON.stringify({
          status: 'success',
          originalName: 'clip2.mp4',
          frames: [
            { imageId: 'f2', fileName: 'f2.jpg', imageUrl: '/api/upscale/uploads/f2.jpg', formattedTime: '00:04.2' },
          ],
        }),
      },
    ];
    const multiIndex = collectConversationImages(multiVideoHistory);
    expect(getImageDisplayLabel(multiIndex.entries[0], multiIndex.entries)).toBe('frame at 00:01.5 (clip1.mp4)');
    expect(getImageDisplayLabel(multiIndex.entries[1], multiIndex.entries)).toBe('frame at 00:04.2 (clip2.mp4)');
  });

  it('normalizes local server image paths and extracts all deletable refs from messages', () => {
    expect(normalizeLocalServerImagePath('http://localhost:5000/api/image-gen/images/gen-1.png?v=1')).toBe('/api/image-gen/images/gen-1.png');
    expect(normalizeLocalServerImagePath('http://127.0.0.1:5000/api/upscale/uploads/up-1.png')).toBe('/api/upscale/uploads/up-1.png');
    expect(normalizeLocalServerImagePath('/api/upscale/images/out-2.webp')).toBe('/api/upscale/images/out-2.webp');
    expect(normalizeLocalServerImagePath('https://example.com/api/image-gen/images/gen-1.png')).toBeUndefined();
    expect(normalizeLocalServerImagePath('data:image/png;base64,abc')).toBeUndefined();

    const messages: Message[] = [
      {
        id: 'u1',
        role: 'user',
        content: 'Make and upscale',
        timestamp: 1,
        stagedImages: [
          {
            imageId: 'staged-1',
            fileName: 'staged-1.png',
            imageUrl: 'http://localhost:5000/api/upscale/uploads/staged-1.png',
            width: 512,
            height: 512,
          },
        ],
      },
      {
        id: 't1',
        role: 'tool',
        name: 'generate_image',
        content: JSON.stringify({
          status: 'success',
          attachment: {
            type: 'generated-image',
            url: 'http://localhost:5000/api/image-gen/images/intermediate.png',
            name: 'intermediate.png',
          },
        }),
        timestamp: 2,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Done',
        timestamp: 3,
        attachment: {
          type: 'generated-image',
          name: 'upscaled.png',
          url: 'http://localhost:5000/api/upscale/images/upscaled.png',
        },
      },
    ];

    expect(extractServerImagePathsFromMessages(messages)).toEqual([
      '/api/upscale/uploads/staged-1.png',
      '/api/image-gen/images/intermediate.png',
      '/api/upscale/images/upscaled.png',
    ]);
  });

  it('indexes and extracts multiple generated-image attachments on a single message', () => {
    const messages: Message[] = [
      {
        id: 'multi-a1',
        role: 'assistant',
        content: 'Created two images.',
        timestamp: 1,
        attachments: [
          {
            type: 'generated-image',
            name: 'first.png',
            url: 'http://localhost:5000/api/image-gen/images/first.png',
            prompt: 'first',
          },
          {
            type: 'diagram',
            title: 'Flow',
            mermaidCode: 'flowchart LR\nA-->B',
          },
          {
            type: 'generated-image',
            name: 'second.png',
            url: 'http://localhost:5000/api/image-gen/images/second.png',
            prompt: 'second',
          },
        ],
      },
    ];

    const index = collectConversationImages(messages);
    expect(index.entries.map(entry => entry.fileName)).toEqual(['first.png', 'second.png']);
    expect(extractServerImagePathsFromMessages(messages)).toEqual([
      '/api/image-gen/images/first.png',
      '/api/image-gen/images/second.png',
    ]);
  });
});
