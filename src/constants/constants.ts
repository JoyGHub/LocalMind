export const MAX_FILES_LIMIT = 5;
export const MAX_FILE_SIZE_MB = 25;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
export const MAX_DATA_FILE_SIZE_MB = 50;
export const MAX_DATA_FILE_SIZE_BYTES = MAX_DATA_FILE_SIZE_MB * 1024 * 1024;
export const MAX_AUDIO_FILE_SIZE_MB = 100;
export const MAX_AUDIO_FILE_SIZE_BYTES = MAX_AUDIO_FILE_SIZE_MB * 1024 * 1024;
export const MAX_VIDEO_FILE_SIZE_MB = 200;
export const MAX_VIDEO_FILE_SIZE_BYTES = MAX_VIDEO_FILE_SIZE_MB * 1024 * 1024;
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
  'jsonl',
  'ndjson',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'log',
  'env',
  'srt',
  'vtt',
  'ics',
  'vcf',
  'eml',
  'mbox',
  'ipynb',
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
export const DOCUMENT_FILE_EXTENSIONS = ['pdf', 'docx', 'odt', 'rtf'] as const;
export const SPREADSHEET_FILE_EXTENSIONS = ['xlsx', 'xlsm', 'xls', 'xlsb', 'ods', 'parquet', 'sqlite', 'sqlite3', 'db'] as const;
export const PRESENTATION_FILE_EXTENSIONS = ['pptx', 'odp'] as const;
export const EBOOK_FILE_EXTENSIONS = ['epub'] as const;
export const ARCHIVE_FILE_EXTENSIONS = ['zip', 'tar', 'gz', 'tgz'] as const;
export const AUDIO_FILE_EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus', 'wma'] as const;
export const VIDEO_FILE_EXTENSIONS = ['mp4', 'webm', 'mov', 'mkv', 'avi'] as const;

export const IMAGE_FILE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] as const;

// Project sources are currently extracted client-side into IndexedDB text.
export const PROJECT_SOURCE_FILE_EXTENSIONS: string[] = [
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
  ...CODE_FILE_EXTENSIONS,
  ...PDF_FILE_EXTENSIONS,
];

// Keep this list strictly aligned with formats that LocalMind can actually parse right now.
// Legacy binary Office (requires LibreOffice): doc, ppt
export const ACCEPTED_FILE_EXTENSIONS: string[] = [
  ...TEXT_FILE_EXTENSIONS,
  ...CODE_FILE_EXTENSIONS,
  ...DOCUMENT_FILE_EXTENSIONS,
  ...SPREADSHEET_FILE_EXTENSIONS,
  ...PRESENTATION_FILE_EXTENSIONS,
  ...EBOOK_FILE_EXTENSIONS,
  ...ARCHIVE_FILE_EXTENSIONS,
  ...AUDIO_FILE_EXTENSIONS,
  ...VIDEO_FILE_EXTENSIONS,
];

const DATA_EXT_SET = new Set<string>([...SPREADSHEET_FILE_EXTENSIONS, ...ARCHIVE_FILE_EXTENSIONS]);
const AUDIO_EXT_SET = new Set<string>(AUDIO_FILE_EXTENSIONS);
const VIDEO_EXT_SET = new Set<string>(VIDEO_FILE_EXTENSIONS);

export function getMaxFileSizeBytes(fileName: string): number {
  const lastDot = String(fileName || '').lastIndexOf('.');
  const ext = lastDot >= 0 && lastDot < fileName.length - 1 ? fileName.slice(lastDot + 1).toLowerCase() : '';
  if (VIDEO_EXT_SET.has(ext)) return MAX_VIDEO_FILE_SIZE_BYTES;
  if (AUDIO_EXT_SET.has(ext)) return MAX_AUDIO_FILE_SIZE_BYTES;
  return DATA_EXT_SET.has(ext) ? MAX_DATA_FILE_SIZE_BYTES : MAX_FILE_SIZE_BYTES;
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
