import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindGeneratedImageCard } from './localmind-generated-image-card';
import * as imageDownload from '../../../utils/image-download';

describe('localmind-generated-image-card', () => {
  it('renders image preview and all labeled metadata rows', async () => {
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'flux-out.png',
      url: 'http://localhost:5000/api/image-gen/images/flux-out.png',
      prompt: 'mountain lake at sunrise',
      modelName: 'FLUX.1 Schnell',
      width: 1024,
      height: 576,
      seed: -1,
      steps: 4,
    };
    await page.waitForChanges();

    const backdrop = page.root!.shadowRoot!.querySelector('.generated-image-backdrop') as HTMLImageElement;
    expect(backdrop).not.toBeNull();
    expect(backdrop.getAttribute('src')).toBe('http://localhost:5000/api/image-gen/images/flux-out.png');
    expect(backdrop.getAttribute('alt')).toBe('');
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');

    const img = page.root!.shadowRoot!.querySelector('.generated-image-preview') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('http://localhost:5000/api/image-gen/images/flux-out.png');
    expect(img.getAttribute('alt')).toBe('mountain lake at sunrise');

    const rows = Array.from(page.root!.shadowRoot!.querySelectorAll('.generated-image-detail-row')).map(row => ({
      label: row.querySelector('.generated-image-detail-label')?.textContent,
      value: row.querySelector('.generated-image-detail-value')?.textContent,
    }));

    expect(rows).toEqual([
      { label: 'Model:', value: 'FLUX.1 Schnell' },
      { label: 'Resolution:', value: '1024x576' },
      { label: 'Seed:', value: '-1' },
      { label: 'Steps:', value: '4' },
    ]);
  });

  it('shows seed 0 and Image-to-Image badge when present', async () => {
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'edit.png',
      url: 'http://localhost:5000/api/image-gen/images/edit.png',
      modelName: 'SD Turbo',
      width: 512,
      height: 512,
      seed: 0,
      steps: 8,
      mode: 'img2img',
    };
    await page.waitForChanges();

    const modeBadge = page.root!.shadowRoot!.querySelector('.generated-image-mode-badge');
    expect(modeBadge?.textContent).toBe('Image-to-Image');

    const rows = Array.from(page.root!.shadowRoot!.querySelectorAll('.generated-image-detail-row')).map(row => row.textContent);
    expect(rows).toContain('Seed:0');
    expect(rows).toContain('Steps:8');
  });

  it('shows Reference Edit badge and optional Cost row for cloud images', async () => {
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'cloud.png',
      url: 'http://localhost:5000/api/image-gen/images/cloud.png',
      modelName: 'google/gemini-3.1-flash-image',
      provider: 'openrouter',
      width: 1024,
      height: 576,
      mode: 'ref_edit',
      costUsd: 0.039,
    };
    await page.waitForChanges();

    const modeBadge = page.root!.shadowRoot!.querySelector('.generated-image-mode-badge');
    expect(modeBadge?.textContent).toBe('Reference Edit');

    const rows = Array.from(page.root!.shadowRoot!.querySelectorAll('.generated-image-detail-row')).map(row => ({
      label: row.querySelector('.generated-image-detail-label')?.textContent,
      value: row.querySelector('.generated-image-detail-value')?.textContent,
    }));
    expect(rows).toContainEqual({ label: 'Cost:', value: '$0.0390' });
  });

  it('emits imageClick when the media area is clicked and downloads on sl-select', async () => {
    const downloadSpy = jest.spyOn(imageDownload, 'downloadImageAsFormat').mockResolvedValue(undefined);
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    const image = {
      type: 'generated-image' as const,
      name: 'test.png',
      url: 'http://localhost:5000/api/image-gen/images/test.png',
      modelName: 'FLUX.1 Schnell',
    };
    page.rootInstance.image = image;
    await page.waitForChanges();

    const onImageClick = jest.fn();
    page.root!.addEventListener('imageClick', onImageClick);

    const media = page.root!.shadowRoot!.querySelector('.generated-image-media') as HTMLElement;
    media.click();
    expect(onImageClick).toHaveBeenCalledTimes(1);
    expect((onImageClick.mock.calls[0][0] as CustomEvent).detail).toEqual(image);

    const menu = page.root!.shadowRoot!.querySelector('sl-menu') as HTMLElement;
    menu.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'webp' } } }));
    expect(downloadSpy).toHaveBeenCalledWith(image.url, 'webp', image.name);

    downloadSpy.mockRestore();
  });

  it('hides the decorative backdrop on load error and restores it when image url changes', async () => {
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'broken.png',
      url: 'http://localhost:5000/api/image-gen/images/broken.png',
    };
    await page.waitForChanges();

    const backdrop = page.root!.shadowRoot!.querySelector('.generated-image-backdrop') as HTMLImageElement;
    expect(backdrop).not.toBeNull();

    backdrop.dispatchEvent(new Event('error'));
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.generated-image-backdrop')).toBeNull();

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'recovered.png',
      url: 'http://localhost:5000/api/image-gen/images/recovered.png',
    };
    await page.waitForChanges();

    const restoredBackdrop = page.root!.shadowRoot!.querySelector('.generated-image-backdrop') as HTMLImageElement;
    expect(restoredBackdrop).not.toBeNull();
    expect(restoredBackdrop.getAttribute('src')).toBe('http://localhost:5000/api/image-gen/images/recovered.png');
  });

  it('renders compression summary footer and downloads exact original compressed bytes', async () => {
    const downloadOriginalSpy = jest.spyOn(imageDownload, 'downloadOriginalImage').mockResolvedValue(undefined);
    const page = await newSpecPage({
      components: [LocalMindGeneratedImageCard],
      html: '<localmind-generated-image-card></localmind-generated-image-card>',
    });

    page.rootInstance.image = {
      type: 'generated-image',
      name: 'photo-compressed.webp',
      url: 'http://localhost:5000/api/upscale/images/compressed_abc.webp',
      width: 1200,
      height: 800,
      compression: {
        format: 'webp',
        originalFormat: 'png',
        originalBytes: 2_000_000,
        compressedBytes: 200_000,
        savedBytes: 1_800_000,
        savedPercent: 90,
        originalWidth: 2400,
        originalHeight: 1600,
        quality: 80,
        metadataStripped: true,
      },
    };
    await page.waitForChanges();

    const footer = page.root!.shadowRoot!.querySelector('.compression-footer');
    expect(footer).not.toBeNull();
    expect(footer!.textContent).toContain('WEBP');
    expect(footer!.textContent).toContain('-90.0%');
    expect(footer!.textContent).toContain('EXIF stripped');

    const btn = footer!.querySelector('.compression-download-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    expect(downloadOriginalSpy).toHaveBeenCalledWith(
      'http://localhost:5000/api/upscale/images/compressed_abc.webp',
      'photo-compressed.webp',
    );

    downloadOriginalSpy.mockRestore();
  });
});
