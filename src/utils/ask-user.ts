import type { Message } from '../types/interfaces';

export const isAskUserCall = (message: Message): boolean =>
  Boolean(message.tool_calls?.some(call => call.function.name === 'ask_user'));

export const getAskUserAnswerMessage = (messages: Message[], assistantMessage: Message): Message | undefined => {
  const assistantIndex = messages.findIndex(message => message.id === assistantMessage.id);
  if (assistantIndex < 0) return undefined;

  return messages.slice(assistantIndex + 1).find(
    message =>
      message.role === 'tool' &&
      message.name === 'ask_user' &&
      (!assistantMessage.workflowId || !message.workflowId || message.workflowId === assistantMessage.workflowId),
  );
};

export const getPendingAskUserMessage = (messages: Message[]): Message | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user') return undefined;
    if (message.role === 'assistant' && isAskUserCall(message) && !getAskUserAnswerMessage(messages, message)) {
      return message;
    }
  }
  return undefined;
};
