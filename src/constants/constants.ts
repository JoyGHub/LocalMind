export const MAX_FILES_LIMIT = 5;
export const MAX_FILE_SIZE_MB = 25;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
export const INLINE_TEXT_MAX_BYTES = 8 * 1024;
export const WELCOME_MESSAGES = [
  'What can I help you with?',
  'How can I assist you today?',
  "What's on your mind?",
  'Ready to help you out.',
  'What would you like to know?',
  "Let's solve something together!",
  'How may I be of service?',
  'What brings you here today?',
  "I'm here to help.",
  'What can I do for you?',
  "Let's get started.",
  'Ask me anything.',
  'What would you like to explore?',
  'How can I make your day easier?',
  'What question can I answer?',
  "Let's tackle this together!",
  "What's your challenge today?",
  'Ready when you are.',
  'What are you curious about?',
  'How can I brighten your day?',
  "What's your next move?",
];
export const TEXT_FILE_EXTENSIONS = [
  'txt',
  'md',
  'mdx',
  'csv',
  'tsv',
  'json',
  'xml',
  'yaml',
  'yml',
  'ini',
  'log',
  'env',
] as const;

export const CODE_FILE_EXTENSIONS = [
  'js',
  'ts',
  'jsx',
  'tsx',
  'py',
  'java',
  'c',
  'cpp',
  'cs',
  'go',
  'rs',
  'php',
  'rb',
  'sh',
  'bat',
  'ps1',
  'sql',
  'swift',
  'kt',
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'svg',
  'vue',
  'svelte',
] as const;

export const PDF_FILE_EXTENSIONS = ['pdf'] as const;

export const IMAGE_FILE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] as const;

// Keep this list strictly aligned with formats that LocalMind can actually parse right now.
// Planned groups to enable alongside backend parsers:
// - Office docs: docx, doc, rtf, odt
// - Spreadsheets: xlsx, xls, ods
// - Presentations: pptx, ppt, odp
// - E-books & archives: epub, zip, tar, gz
// - Audio/Video: mp3, wav, ogg, m4a, flac, mp4, webm, mov, mkv
export const ACCEPTED_FILE_EXTENSIONS: string[] = [
  ...TEXT_FILE_EXTENSIONS,
  ...CODE_FILE_EXTENSIONS,
  ...PDF_FILE_EXTENSIONS,
];

export function getMaxFileSizeBytes(_fileName: string): number {
  return MAX_FILE_SIZE_BYTES;
}
export const FILE_EXTENSIONS_MAP: Record<string, string> = {
  python: 'py',
  javascript: 'js',
  typescript: 'ts',
  csharp: 'cs',
  c: 'c',
  cpp: 'cpp',
  ruby: 'rb',
  rust: 'rs',
  go: 'go',
  java: 'java',
  html: 'html',
  css: 'css',
  json: 'json',
  markdown: 'md',
  bash: 'sh',
  shell: 'sh',
  sql: 'sql',
  yaml: 'yml',
  xml: 'xml',
};
