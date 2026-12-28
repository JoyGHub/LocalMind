import { nanoid } from 'nanoid';
import { Message, MessageAttachment, ToolCall } from '../types/interfaces';
import { toolRegistry } from './tools';
import type { ToolDefinition } from './tools/tool.interface';
import state, { storeService } from '../store/store';
import { llmAttachmentService } from './llm-attachment.service';
import { imageCleanupService } from './image-cleanup.service';
import { fileCleanupService } from './file-cleanup.service';
import { collectConversationFiles } from '../utils/conversation-files';
import { collectConversationImages } from '../utils/conversation-images';

export class ToolService {
  async executeToolCalls(
    toolCalls: ToolCall[],
    conversationId: string | null,
    workflowId?: string,
    signal?: AbortSignal,
    ollamaModelName?: string,
    options?: {
      approved?: boolean;
      isCloudModel?: boolean;
      enabledTools?: ToolDefinition[];
      enabledToolNames?: Set<string>;
      activeToolNames?: Set<string>;
    },
  ): Promise<MessageAttachment[]> {
    const detectedAttachments: MessageAttachment[] = [];
    const targetConversationId = conversationId ?? null;
    const messageConversationId = conversationId ?? undefined;
    const isActiveConversation = () => state.activeConversationId === targetConversationId;

    for (const call of toolCalls) {
      if (signal?.aborted) return detectedAttachments;
      const targetTool = toolRegistry.get(call.function.name);

      if (!targetTool) {
        const unknownToolMessage: Message = {
          id: nanoid(),
          conversationId: messageConversationId,
          role: 'tool',
          name: call.function.name,
          content: JSON.stringify({ error: `Unknown tool "${call.function.name}"` }),
          timestamp: Date.now(),
          workflowId,
        };
        if (isActiveConversation()) {
          storeService.pushMessageToUI(unknownToolMessage);
        }
        await storeService.commitMessageToDB(unknownToolMessage);
        continue;
      }

      if (
        options?.enabledToolNames &&
        call.function.name !== 'expand_tools' &&
        !options.enabledToolNames.has(call.function.name)
      ) {
        const disabledToolMessage: Message = {
          id: nanoid(),
          conversationId: messageConversationId,
          role: 'tool',
          name: call.function.name,
          content: JSON.stringify({
            error: `Tool "${call.function.name}" is currently disabled or unavailable for this model.`,
          }),
          timestamp: Date.now(),
          workflowId,
        };
        if (isActiveConversation()) {
          storeService.pushMessageToUI(disabledToolMessage);
        }
        await storeService.commitMessageToDB(disabledToolMessage);
        continue;
      }

      const callingMessage = isActiveConversation()
        ? [...state.activeMessages].reverse().find(message => message.role === 'assistant' && message.workflowId === workflowId)
        : undefined;
      let toolMessage: Message | undefined;
      const publishProgress = (progress: unknown) => {
        const content = JSON.stringify(progress ?? null);
        if (toolMessage) {
          toolMessage = { ...toolMessage, content };
          if (isActiveConversation()) {
            storeService.updateMessageInUI(toolMessage.id, { content });
          }
          return;
        }

        toolMessage = {
          id: nanoid(),
          conversationId: messageConversationId,
          role: 'tool',
          name: call.function.name,
          content,
          timestamp: Date.now(),
          workflowId,
        };
        if (isActiveConversation()) {
          storeService.pushMessageToUI(toolMessage);
        }
      };
      const persistToolMessage = async (content: string) => {
        if (toolMessage) {
          const timestamp = Date.now();
          toolMessage = { ...toolMessage, content, timestamp };
          if (isActiveConversation()) {
            storeService.updateMessageInUI(toolMessage.id, { content, timestamp });
          }
          const updatedToolMessage = isActiveConversation()
            ? (state.activeMessages.find(message => message.id === toolMessage?.id) ?? toolMessage)
            : toolMessage;
          await storeService.commitMessageToDB(updatedToolMessage);
        } else {
          const completedToolMessage: Message = {
            id: nanoid(),
            conversationId: messageConversationId,
            role: 'tool',
            name: call.function.name,
            content,
            timestamp: Date.now(),
            workflowId,
          };
          if (isActiveConversation()) {
            storeService.pushMessageToUI(completedToolMessage);
          }
          await storeService.commitMessageToDB(completedToolMessage);
        }
      };
      const conversationImages = isActiveConversation() ? collectConversationImages(state.activeMessages).entries : [];
      const latestImage = conversationImages[conversationImages.length - 1];
      const activeImageId = latestImage?.stagedImageId || latestImage?.id;
      const conversationFiles = isActiveConversation() ? collectConversationFiles(state.activeMessages).entries : [];
      const latestFile = conversationFiles[conversationFiles.length - 1];
      const activeFileId = latestFile?.fileId;
      const projectSources =
        isActiveConversation() && !state.isTemporaryChat && state.activeProjectId
          ? state.activeProjectSources
          : [];
      const widgetLoadFailureCount =
        call.function.name === 'render_widget' && workflowId && isActiveConversation()
          ? state.activeMessages.filter(msg => {
              if (msg.role !== 'tool' || msg.name !== 'render_widget' || msg.workflowId !== workflowId) return false;
              try {
                const parsed = JSON.parse(msg.content);
                return Boolean(parsed && typeof parsed === 'object' && parsed.widgetLoadFailed === true);
              } catch {
                return false;
              }
            }).length
          : 0;

      let toolResult: any;
      try {
        toolResult = await targetTool.execute(call.function.arguments, {
          messageId: callingMessage?.id,
          signal,
          ollamaModelName,
          isCloudModel: options?.isCloudModel,
          enabledTools: options?.enabledTools,
          activeToolNames: options?.activeToolNames,
          onProgress: publishProgress,
          conversationImages,
          activeImageId,
          conversationFiles,
          activeFileId,
          projectSources,
          approved: options?.approved,
          widgetLoadFailureCount,
        });
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        await persistToolMessage(JSON.stringify({ error: message, running: false }));
        continue;
      }

      if (call.function.name === 'expand_tools' && options?.activeToolNames && Array.isArray(toolResult?.expanded)) {
        for (const name of toolResult.expanded) {
          if (typeof name === 'string' && name.trim()) {
            options.activeToolNames.add(name.trim());
          }
        }
      }

      if (signal?.aborted) {
        if (toolResult?.attachment?.type === 'generated-image' && toolResult.attachment.url) {
          void imageCleanupService.deleteImageRefs([toolResult.attachment.url]);
        }
        if (
          toolResult?.attachment?.type === 'model-3d' &&
          toolResult.attachment.url &&
          (call.function.name === 'image_to_stl' || call.function.name === 'patch_3mf_settings')
        ) {
          void fileCleanupService.deleteFileRefs([toolResult.attachment.url]);
        }
        if (call.function.name === 'extract_video_frames' && Array.isArray(toolResult?.frames)) {
          const frameUrls = toolResult.frames
            .map((frame: any) => (typeof frame?.imageUrl === 'string' ? frame.imageUrl : ''))
            .filter(Boolean);
          if (frameUrls.length > 0) {
            void imageCleanupService.deleteImageRefs(frameUrls);
          }
        }
        return detectedAttachments;
      }

      if (toolResult?.attachment) {
        const processedAttachment = await llmAttachmentService.processGeneratedAttachment(toolResult.attachment);
        if (signal?.aborted) {
          if (processedAttachment?.type === 'generated-image' && processedAttachment.url) {
            void imageCleanupService.deleteImageRefs([processedAttachment.url]);
          }
          if (
            processedAttachment?.type === 'model-3d' &&
            processedAttachment.url &&
            (call.function.name === 'image_to_stl' || call.function.name === 'patch_3mf_settings')
          ) {
            void fileCleanupService.deleteFileRefs([processedAttachment.url]);
          }
          return detectedAttachments;
        }
        if (processedAttachment) {
          detectedAttachments.push(processedAttachment);
        }
      }

      const omitAttachmentFromToolLog =
        toolResult &&
        typeof toolResult === 'object' &&
        !Array.isArray(toolResult) &&
        (toolResult.attachment?.type === 'widget' ||
          toolResult.attachment?.type === 'diff' ||
          toolResult.attachment?.type === 'chart' ||
          toolResult.attachment?.type === 'math-plot' ||
          toolResult.attachment?.type === 'map' ||
          toolResult.attachment?.type === 'model-3d-search');
      const serializedToolResult = omitAttachmentFromToolLog
        ? (() => {
            const { attachment: _omittedAttachment, ...rest } = toolResult;
            return rest;
          })()
        : toolResult;
      const content = typeof serializedToolResult === 'string' ? serializedToolResult : JSON.stringify(serializedToolResult);
      await persistToolMessage(content);
    }

    return detectedAttachments;
  }
}

export const toolService = new ToolService();
