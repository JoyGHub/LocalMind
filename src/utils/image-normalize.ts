/**
 * Normalizes a browser `data:image/...` URI to a clean PNG data URI via Canvas
 * so EXIF orientation is baked in and formats like WebP/AVIF/SVG are converted for stable-diffusion.cpp.
 */
export async function normalizeImageDataUriForGeneration(imageSource: string, maxEdge = 2048): Promise<string> {
  const trimmed = imageSource.trim();
  if (!trimmed.startsWith('data:image/') || typeof document === 'undefined') {
    return trimmed;
  }

  try {
    let sourceWidth = 0;
    let sourceHeight = 0;
    let drawable: CanvasImageSource | null = null;
    let bitmap: ImageBitmap | null = null;

    if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
      const response = await fetch(trimmed);
      const blob = await response.blob();
      bitmap = await createImageBitmap(blob);
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
      drawable = bitmap;
    } else if (typeof Image !== 'undefined') {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode image'));
        img.src = trimmed;
      });
      sourceWidth = img.naturalWidth || img.width;
      sourceHeight = img.naturalHeight || img.height;
      drawable = img;
    }

    if (!drawable || sourceWidth <= 0 || sourceHeight <= 0) {
      bitmap?.close();
      return trimmed;
    }

    const scale = Math.max(sourceWidth, sourceHeight) > maxEdge ? maxEdge / Math.max(sourceWidth, sourceHeight) : 1;
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap?.close();
      return trimmed;
    }

    ctx.drawImage(drawable, 0, 0, targetWidth, targetHeight);
    bitmap?.close();
    return canvas.toDataURL('image/png');
  } catch {
    return trimmed;
  }
}
