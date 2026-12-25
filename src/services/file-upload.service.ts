import type { StagedFileInfo } from '../types/interfaces';
import { parseApiErrorResponse } from '../utils/sse-client';

class FileUploadService {
  readonly baseUrl = 'http://localhost:5000';
  private proxyUrl = `${this.baseUrl}/api/files`;

  private resolveUrl(url: string): string {
    if (!url) return url;
    return url.startsWith('http') ? url : `${this.baseUrl}${url}`;
  }

  async uploadFile(file: File, signal?: AbortSignal): Promise<StagedFileInfo> {
    const formData = new FormData();
    formData.append('file', file);

    const response = await fetch(`${this.proxyUrl}/upload`, {
      method: 'POST',
      body: formData,
      ...(signal ? { signal } : {}),
    });

    if (!response.ok) {
      throw await parseApiErrorResponse(response, `File upload failed (${response.status}).`);
    }

    const payload = (await response.json()) as StagedFileInfo;
    return {
      ...payload,
      fileUrl: this.resolveUrl(payload.fileUrl),
    };
  }
}

export const fileUploadService = new FileUploadService();
