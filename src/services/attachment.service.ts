import {
  ACCEPTED_FILE_EXTENSIONS,
  CODE_FILE_EXTENSIONS,
  IMAGE_FILE_EXTENSIONS,
  INLINE_TEXT_MAX_BYTES,
  MODEL_3D_FILE_EXTENSIONS,
  PDF_FILE_EXTENSIONS,
  TEXT_FILE_EXTENSIONS,
} from '../constants/constants';

const TEXT_EXT_SET = new Set<string>(TEXT_FILE_EXTENSIONS);
const CODE_EXT_SET = new Set<string>(CODE_FILE_EXTENSIONS);
const PDF_EXT_SET = new Set<string>(PDF_FILE_EXTENSIONS);
const IMAGE_EXT_SET = new Set<string>(IMAGE_FILE_EXTENSIONS);
const MODEL_3D_EXT_SET = new Set<string>(MODEL_3D_FILE_EXTENSIONS);
const ACCEPTED_EXT_SET = new Set<string>(ACCEPTED_FILE_EXTENSIONS);

export class AttachmentService {
  getFileExtension(fileName: string): string {
    const cleaned = String(fileName || '').trim();
    const lastDot = cleaned.lastIndexOf('.');
    if (lastDot < 0 || lastDot === cleaned.length - 1) return '';
    return cleaned.slice(lastDot + 1).toLowerCase();
  }

  isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
    if (file.type?.startsWith('image/')) return true;
    return IMAGE_EXT_SET.has(this.getFileExtension(file.name));
  }

  isModel3dFile(file: Pick<File, 'name'>): boolean {
    return MODEL_3D_EXT_SET.has(this.getFileExtension(file.name));
  }

  isAcceptedFile(file: Pick<File, 'name' | 'type'>, options: { allowImages?: boolean; allow3dModels?: boolean } = {}): boolean {
    if (this.isImageFile(file)) {
      return Boolean(options.allowImages);
    }
    const ext = this.getFileExtension(file.name);
    if (ext && MODEL_3D_EXT_SET.has(ext)) {
      return Boolean(options.allow3dModels);
    }
    return Boolean(ext && ACCEPTED_EXT_SET.has(ext));
  }

  isSmallInlineTextFile(file: Pick<File, 'name' | 'size'>): boolean {
    const ext = this.getFileExtension(file.name);
    if (ext === 'env' || ext === 'ini') return false;
    return (TEXT_EXT_SET.has(ext) || CODE_EXT_SET.has(ext)) && file.size <= INLINE_TEXT_MAX_BYTES;
  }

  async processAttachments(files: File[]): Promise<{ images: string[]; textContext: string }> {
    const images: string[] = [];
    let textContext = '';

    for (const file of files) {
      try {
        if (this.isImageFile(file)) {
          const base64 = await this.fileToBase64(file);
          const base64Clean = base64.split(',')[1];
          if (!base64Clean) {
            throw new Error('The image could not be encoded.');
          }
          images.push(base64Clean);
        } else {
          const text = await this.extractTextFromFile(file);
          if (!text.trim()) {
            throw new Error('No readable text was found in the file.');
          }
          textContext += `\n--- START OF FILE: ${file.name} ---\n${text}\n--- END OF FILE: ${file.name} ---\n`;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to process "${file.name}": ${reason}`);
      }
    }

    return { images, textContext };
  }

  async extractTextFromFile(file: File): Promise<string> {
    const extension = this.getFileExtension(file.name);

    if (PDF_EXT_SET.has(extension)) {
      return this.extractPdfText(file);
    }
    if (!TEXT_EXT_SET.has(extension) && !CODE_EXT_SET.has(extension)) {
      throw new Error('Unsupported file format for text extraction.');
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('The file did not produce readable text.'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
      reader.readAsText(file);
    });
  }

  async getPdfPageCount(file: File): Promise<number | undefined> {
    if (!PDF_EXT_SET.has(this.getFileExtension(file.name))) return undefined;
    try {
      const pdfjsLib = await import('pdfjs-dist');
      if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('assets/pdf.worker.min.js', document.baseURI).toString();
      }
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      return pdf.numPages;
    } catch {
      return undefined;
    }
  }

  async extractPdfText(file: File): Promise<string> {
    const pdfjsLib = await import('pdfjs-dist');

    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('assets/pdf.worker.min.js', document.baseURI).toString();
    }

    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    let fullText = '';

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map(item => ('str' in item ? item.str : '')).join(' ');
      fullText += pageText + '\n';
    }

    return fullText;
  }

  fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
}

export const attachmentService = new AttachmentService();
