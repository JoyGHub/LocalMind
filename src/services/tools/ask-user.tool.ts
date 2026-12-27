import {
  ASK_USER_MAX_OPTIONS,
  ASK_USER_MIN_OPTIONS,
  ASK_USER_OPTION_MAX_LENGTH,
  ASK_USER_OPTION_MIN_LENGTH,
  validateAskUserArgs,
} from '../../utils/ask-user';
import type { ToolDefinition } from './tool.interface';

export const askUserTool: ToolDefinition = {
  name: 'ask_user',
  description: [
    'ALWAYS call this tool first whenever a user request is broad, open-ended, or missing essential details (such as brand/place name, text to include, visual style, colors, tech stack, output format, scope, or goal) BEFORE writing a final answer or calling other tools.',
    'Run a multi-step discovery flow: ask ONE focused, single-topic question per turn (2 to 4 turns total) until ALL critical details are gathered.',
    'After receiving a tool response from ask_user, check what key details are still missing (for example: after learning the visual style, ask for the brand/place name; after learning the name, ask for colors or central icon) and call ask_user again for the next missing detail.',
    'Provide 2–4 short, mutually exclusive, directly clickable answers. Use allow_custom: true to let the user type a free-text answer in addition to the options.',
    'Never ask clarifying questions in plain text, never bundle multiple questions into one call, and only proceed to your final answer or other tools once all key details are known (or after 4 clarifying questions).',
  ].join(' '),
  parameters: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description: 'Ask ONE focused, single-topic clarifying question in 1 short sentence. Never combine multiple questions into one.',
      },
      options: {
        type: 'array',
        items: {
          type: 'string',
          minLength: ASK_USER_OPTION_MIN_LENGTH,
          maxLength: ASK_USER_OPTION_MAX_LENGTH,
          description:
            'A concrete, directly selectable answer (1–240 characters, e.g., "Minimalist & modern", "No text / icon only", "Use a placeholder name"). NEVER write meta-instructions like "Provide the name" or "Specify style".',
        },
        description:
          '2–4 short, unique, mutually exclusive, directly clickable answers (1–240 characters each). When asking for open-ended text like a brand name, title, or custom wording, provide 2–3 helpful starter choices (e.g., ["No text / icon only", "Use a placeholder name", "Suggest names for me"]) while keeping allow_custom true.',
        minItems: ASK_USER_MIN_OPTIONS,
        maxItems: ASK_USER_MAX_OPTIONS,
        uniqueItems: true,
      },
      allow_custom: {
        type: 'boolean',
        description: 'Whether to show a custom text input for an alternative or free-text answer (defaults to true).',
        default: true,
      },
    },
    required: ['question', 'options'],
  },
  execute: async args => {
    const validation = validateAskUserArgs(args);
    if (!validation.valid) {
      return { error: validation.error };
    }
    return {
      question: validation.question,
      options: validation.options,
      allow_custom: validation.allow_custom,
    };
  },
};
