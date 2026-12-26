import { newSpecPage } from '@stencil/core/testing';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { LocalMindAttachedFiles } from './localmind-attached-files';

function makeFile(name: string, size: number, type: string): File {
  return {
    name,
    size,
    type,
    lastModified: 1,
  } as unknown as File;
}

describe('localmind-attached-files', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let createObjectUrlMock: jest.Mock<(obj: Blob | MediaSource) => string>;
  let revokeObjectUrlMock: jest.Mock<(url: string) => void>;

  beforeEach(() => {
    let counter = 0;
    createObjectUrlMock = jest.fn(() => `blob:preview-${++counter}`);
    revokeObjectUrlMock = jest.fn();
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('renders image and file cards with EXT · size metadata and only removes via the dedicated button', async () => {
    const imageFile = makeFile('screenshot.png', 2048, 'image/png');
    const audioFile = makeFile('voice_note.wav', 1580000, 'audio/wav');

    const page = await newSpecPage({
      components: [LocalMindAttachedFiles],
      html: '<localmind-attached-files></localmind-attached-files>',
    });
    const removed = jest.fn<(event: CustomEvent<File>) => void>();
    page.root!.addEventListener('removeFileEvent', removed as unknown as EventListener);
    page.rootInstance.files = [imageFile, audioFile];
    await page.waitForChanges();

    const cards = page.root!.shadowRoot!.querySelectorAll<HTMLElement>('.file-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('img.image-preview')?.getAttribute('src')).toBe('blob:preview-1');
    expect(cards[0].querySelector('.file-name')?.textContent).toBe('screenshot.png');
    expect(cards[0].querySelector('.file-size')?.textContent).toBe('PNG · 2 KB');

    expect(cards[1].querySelector('sl-icon.icon-preview')).not.toBeNull();
    expect(cards[1].querySelector('.file-name')?.textContent).toBe('voice_note.wav');
    expect(cards[1].querySelector('.file-size')?.textContent).toContain('WAV · ');

    // Clicking the card body itself does not remove the file
    cards[0].click();
    await page.waitForChanges();
    expect(removed).not.toHaveBeenCalled();

    // Clicking the dedicated remove button emits removeFileEvent
    const removeBtn = cards[1].querySelector<HTMLButtonElement>('button.remove-action')!;
    expect(removeBtn.getAttribute('aria-label')).toBe('Remove voice_note.wav');
    removeBtn.click();
    await page.waitForChanges();

    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls[0][0].detail).toBe(audioFile);
  });

  it('reuses object URLs across re-renders and revokes them when removed', async () => {
    const imageFile = makeFile('photo.jpg', 4096, 'image/jpeg');

    const page = await newSpecPage({
      components: [LocalMindAttachedFiles],
      html: '<localmind-attached-files></localmind-attached-files>',
    });
    page.rootInstance.files = [imageFile];
    await page.waitForChanges();
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);

    // Re-rendering with the same File instance does not create a duplicate object URL
    page.rootInstance.files = [imageFile];
    await page.waitForChanges();
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);

    // Removing the file revokes its object URL
    page.rootInstance.files = [];
    await page.waitForChanges();
    expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:preview-1');
  });
});
