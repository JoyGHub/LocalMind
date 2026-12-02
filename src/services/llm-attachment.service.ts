import { convertBlobUrlToBase64 } from '../utils/utils';
import { MessageAttachment } from '../types/interfaces';

export class LlmAttachmentService {
  async processGeneratedAttachment(attachment: MessageAttachment | null | undefined): Promise<MessageAttachment | null> {
    if (!attachment) return null;

    let processedAttachment = { ...attachment };

    if (processedAttachment.type === 'generated-image' &&
        (processedAttachment.url?.startsWith('http://') || processedAttachment.url?.startsWith('https://'))) {
      return processedAttachment;
    }

    // Convert volatile blob URLs to permanent Base64 strings
    if ('url' in processedAttachment && processedAttachment.url.startsWith('blob:')) {
      processedAttachment.url = await convertBlobUrlToBase64(processedAttachment.url);
    }

    // Future expansion: handle CSVs, images, data mapping, etc.
    // if (processedAttachment.type === 'csv') { ... }

    return processedAttachment;
  }
}

export const llmAttachmentService = new LlmAttachmentService();
