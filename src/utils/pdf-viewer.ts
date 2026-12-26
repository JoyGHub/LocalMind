import type { PdfAttachment } from '../types/interfaces';

const BACKEND_BASE_URL = 'http://localhost:5000';

export function resolvePdfFetchUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/')) {
    return `${BACKEND_BASE_URL}${trimmed}`;
  }
  return trimmed;
}

export async function loadPdfJs() {
  const pdfjsLib = await import('pdfjs-dist');
  if (typeof document !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('assets/pdf.worker.min.js', document.baseURI).toString();
  }
  return pdfjsLib;
}

export async function fetchPdfBytes(rawUrl: string, signal?: AbortSignal): Promise<Uint8Array> {
  const url = resolvePdfFetchUrl(rawUrl);
  if (!url) {
    throw new Error('Missing PDF URL.');
  }
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Failed to load PDF (HTTP ${response.status}).`);
  }
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

export async function downloadPdfAttachment(pdf: PdfAttachment): Promise<void> {
  const bytes = await fetchPdfBytes(pdf.url);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = pdf.name || 'document.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }
}

export async function openPdfInNewTab(pdf: PdfAttachment): Promise<void> {
  const bytes = await fetchPdfBytes(pdf.url);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const blobUrl = URL.createObjectURL(blob);
  window.open(blobUrl, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}
