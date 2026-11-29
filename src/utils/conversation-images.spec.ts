import { describe, expect, it } from '@jest/globals';
import { Message } from '../types/interfaces';
import {
  collectConversationImages,
  formatConversationImagesContext,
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
  });
});
