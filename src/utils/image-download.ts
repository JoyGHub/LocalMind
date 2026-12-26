export type ImageDownloadFormat = 'png' | 'jpg' | 'webp' | 'bmp' | 'gif' | 'ico';

function getBaseFileName(name: string | undefined, fallback = 'generated-image'): string {
  if (!name) return fallback;
  const trimmed = name.trim();
  if (!trimmed) return fallback;
  const dotIndex = trimmed.lastIndexOf('.');
  return dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed;
}

function getMimeType(format: ImageDownloadFormat): string {
  switch (format) {
    case 'jpg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'gif':
      return 'image/gif';
    case 'ico':
      return 'image/x-icon';
    case 'png':
    default:
      return 'image/png';
  }
}

async function convertImageToBlob(url: string, format: ImageDownloadFormat): Promise<Blob | null> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch image (${response.status})`);
  }
  const blob = await response.blob();
  const mimeType = getMimeType(format);

  if (format === 'png' && blob.type === 'image/png') {
    return blob;
  }

  const objectUrl = URL.createObjectURL(blob);

  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image for conversion'));
      img.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (format === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    ctx.drawImage(img, 0, 0);

    const quality = format === 'png' ? undefined : 0.92;
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, quality));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function downloadOriginalImage(url: string, fileName?: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch image (${response.status})`);
  }
  const blob = await response.blob();
  const downloadUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = fileName?.trim() || 'compressed-image';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(downloadUrl);
  }
}

export async function downloadImageAsFormat(url: string, format: ImageDownloadFormat, fileName?: string): Promise<void> {
  const convertedBlob = await convertImageToBlob(url, format);
  if (!convertedBlob) return;

  const downloadUrl = URL.createObjectURL(convertedBlob);
  try {
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `${getBaseFileName(fileName)}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(downloadUrl);
  }
}

export async function copyImageToClipboard(url: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Image copy is not supported in this browser');
  }

  const pngBlob = await convertImageToBlob(url, 'png');
  if (!pngBlob) {
    throw new Error('Failed to prepare image for clipboard');
  }

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
}
