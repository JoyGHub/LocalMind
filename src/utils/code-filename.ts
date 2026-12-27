import { FILE_EXTENSIONS_MAP } from '../constants/constants';

export const SAFE_LANG_REGEX = /^[a-z0-9_+-]+$/i;

const MAX_FILENAME_LENGTH = 80;
const WINDOWS_RESERVED_BASENAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const FORBIDDEN_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001F\u007F]/;
const SAFE_FILENAME_CHARS = /^[A-Za-z0-9._+-]+$/;
const URL_SCHEME_REGEX = /^(?:https?|ftp|mailto|file|data|javascript):/i;

const EXTENSIONLESS_FILENAMES = new Map<string, string>([
  ['dockerfile', 'Dockerfile'],
  ['makefile', 'Makefile'],
  ['jenkinsfile', 'Jenkinsfile'],
  ['vagrantfile', 'Vagrantfile'],
  ['procfile', 'Procfile'],
  ['gemfile', 'Gemfile'],
  ['rakefile', 'Rakefile'],
  ['brewfile', 'Brewfile'],
  ['justfile', 'Justfile'],
  ['caddyfile', 'Caddyfile'],
  ['.gitignore', '.gitignore'],
  ['.gitattributes', '.gitattributes'],
  ['.dockerignore', '.dockerignore'],
  ['.editorconfig', '.editorconfig'],
  ['.env', '.env'],
  ['.env.local', '.env.local'],
  ['.env.example', '.env.example'],
  ['.env.development', '.env.development'],
  ['.env.production', '.env.production'],
  ['.prettierrc', '.prettierrc'],
  ['.eslintrc', '.eslintrc'],
  ['.npmrc', '.npmrc'],
  ['.nvmrc', '.nvmrc'],
  ['.bashrc', '.bashrc'],
  ['.zshrc', '.zshrc'],
]);

const KNOWN_TEXT_OR_CODE_EXTENSIONS = new Set<string>([
  ...Object.values(FILE_EXTENSIONS_MAP),
  'jsx',
  'tsx',
  'mjs',
  'cjs',
  'mts',
  'cts',
  'csx',
  'razor',
  'cshtml',
  'vb',
  'vbproj',
  'csproj',
  'sln',
  'props',
  'targets',
  'xaml',
  'config',
  'plist',
  'xsd',
  'xsl',
  'json5',
  'arb',
  'geojson',
  'pyi',
  'pyw',
  'ipynb',
  'hh',
  'hxx',
  'm',
  'mm',
  'gradle',
  'groovy',
  'ejs',
  'hbs',
  'jinja',
  'j2',
  'twig',
  'pug',
  'haml',
  'erb',
  'cfg',
  'properties',
  'lock',
  'csv',
  'tsv',
  'log',
  'dockerfile',
  'mk',
  'cmake',
  'nix',
  'prisma',
  'sol',
  'v',
  'sv',
  'vhd',
  'asm',
  's',
]);

const COMPATIBLE_EXTENSIONS_BY_CANONICAL: Record<string, Set<string>> = {
  cs: new Set(['cs', 'csx', 'razor', 'cshtml']),
  fs: new Set(['fs', 'fsx', 'fsi']),
  js: new Set(['js', 'mjs', 'cjs', 'jsx']),
  jsx: new Set(['jsx', 'js']),
  ts: new Set(['ts', 'mts', 'cts', 'tsx', 'js']),
  tsx: new Set(['tsx', 'ts', 'jsx']),
  py: new Set(['py', 'pyi', 'pyw']),
  c: new Set(['c', 'h']),
  h: new Set(['h', 'c', 'hpp', 'cpp']),
  cpp: new Set(['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'h', 'c']),
  hpp: new Set(['hpp', 'hh', 'hxx', 'h', 'cpp']),
  java: new Set(['java']),
  kt: new Set(['kt', 'kts']),
  swift: new Set(['swift']),
  go: new Set(['go']),
  rs: new Set(['rs']),
  rb: new Set(['rb', 'erb', 'rake']),
  php: new Set(['php', 'phtml']),
  html: new Set(['html', 'htm', 'razor', 'cshtml', 'ejs', 'hbs', 'jinja', 'j2', 'twig', 'svg', 'xml']),
  css: new Set(['css', 'scss', 'sass', 'less']),
  scss: new Set(['scss', 'sass', 'css']),
  sass: new Set(['sass', 'scss', 'css']),
  less: new Set(['less', 'css']),
  json: new Set(['json', 'jsonc', 'json5', 'arb', 'geojson', 'prettierrc', 'eslintrc']),
  jsonc: new Set(['jsonc', 'json']),
  yml: new Set(['yml', 'yaml']),
  xml: new Set(['xml', 'csproj', 'vbproj', 'fsproj', 'props', 'targets', 'config', 'xaml', 'plist', 'svg', 'xsd', 'html']),
  sql: new Set(['sql', 'ddl', 'dml']),
  sh: new Set(['sh', 'bash', 'zsh', 'env']),
  ps1: new Set(['ps1', 'psm1', 'psd1']),
  bat: new Set(['bat', 'cmd']),
  cmd: new Set(['cmd', 'bat']),
  md: new Set(['md', 'mdx', 'markdown']),
  mdx: new Set(['mdx', 'md']),
  ini: new Set(['ini', 'cfg', 'conf', 'properties', 'toml', 'env']),
  toml: new Set(['toml']),
  env: new Set(['env']),
  txt: new Set(['txt', 'log', 'cfg', 'conf', 'ini', 'env', 'csv', 'tsv']),
  diff: new Set(['diff', 'patch']),
  patch: new Set(['patch', 'diff']),
};

const LANG_ALIASES: Record<string, string> = {
  'c#': 'csharp',
  'f#': 'fsharp',
  'c++': 'cpp',
};

export interface ParsedFenceInfo {
  lang: string;
  explicitFileName: string | null;
}

export interface ResolvedCodeFileName {
  fileName: string;
  isExplicit: boolean;
  extension: string;
}

export function normalizeLanguageTag(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (!trimmed) return '';
  const aliased = LANG_ALIASES[trimmed.toLowerCase()] ?? trimmed;
  return SAFE_LANG_REGEX.test(aliased) ? aliased : '';
}

export function resolveExtensionForLanguage(lang: string): string {
  const lower = lang.trim().toLowerCase();
  if (!lower) return 'txt';
  if (lower === 'dockerfile' || lower === 'makefile') {
    return 'txt';
  }
  const mapped = FILE_EXTENSIONS_MAP[lower];
  if (mapped) return mapped;
  if (/^[a-z0-9]{1,8}$/.test(lower)) {
    return lower;
  }
  return 'txt';
}

export function sanitizeCodeFileName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Strip surrounding markdown / quote wrappers
  candidate = candidate.replace(/^[`"'([{<]+|[`"')\]}>.,;:!?]+$/g, '').trim();
  if (!candidate || URL_SCHEME_REGEX.test(candidate)) return null;

  // Reject trailing slash (directory, not file)
  if (candidate.endsWith('/') || candidate.endsWith('\\')) return null;

  // Extract basename only so path traversal or folders are never preserved
  const segments = candidate.split(/[/\\]+/).filter(Boolean);
  if (segments.length === 0) return null;
  let base = segments[segments.length - 1].trim();
  if (!base || base === '.' || base === '..') return null;

  if (FORBIDDEN_FILENAME_CHARS.test(base) || !SAFE_FILENAME_CHARS.test(base)) {
    return null;
  }

  const lower = base.toLowerCase();
  const special = EXTENSIONLESS_FILENAMES.get(lower);
  if (special) {
    return special;
  }

  // Must have a non-empty stem and valid alphanumeric extension (1-12 chars)
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === base.length - 1) {
    return null;
  }

  const stem = base.slice(0, lastDot);
  const ext = base.slice(lastDot + 1);
  if (!/^[A-Za-z0-9]{1,12}$/.test(ext)) {
    return null;
  }
  // Reject numeric-only "extensions" like v1.2 or 3.14
  if (/^\d+$/.test(ext)) {
    return null;
  }
  // Require at least one letter in the stem so version numbers like 1.2.rc1 don't pass
  if (!/[A-Za-z]/.test(stem)) {
    return null;
  }

  const firstDotInStem = stem.indexOf('.');
  const primaryStem = firstDotInStem >= 0 ? stem.slice(0, firstDotInStem) : stem;
  if (WINDOWS_RESERVED_BASENAMES.test(primaryStem)) {
    return null;
  }

  if (base.length > MAX_FILENAME_LENGTH) {
    const maxStemLen = Math.max(1, MAX_FILENAME_LENGTH - ext.length - 1);
    base = `${stem.slice(0, maxStemLen)}.${ext}`;
  }

  return base;
}

function getFileExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === fileName.length - 1) return '';
  return fileName.slice(lastDot + 1).toLowerCase();
}

export function isFileNameCompatibleWithLanguage(fileName: string, lang: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerLang = lang.trim().toLowerCase();

  if (lowerLang === 'dockerfile') {
    return lowerName === 'dockerfile' || lowerName.endsWith('.dockerfile') || lowerName.startsWith('dockerfile.');
  }
  if (lowerLang === 'makefile') {
    return lowerName === 'makefile' || lowerName.endsWith('.mk');
  }

  const ext = getFileExtension(fileName);
  if (!lowerLang) {
    if (EXTENSIONLESS_FILENAMES.has(lowerName)) return true;
    return ext !== '' && KNOWN_TEXT_OR_CODE_EXTENSIONS.has(ext);
  }

  if (!ext) {
    if (lowerName === 'dockerfile') return lowerLang === 'dockerfile';
    if (lowerName === 'makefile') return lowerLang === 'makefile';
    if (lowerName.startsWith('.env')) return lowerLang === 'env' || lowerLang === 'dotenv' || lowerLang === 'sh' || lowerLang === 'bash' || lowerLang === 'ini';
    if (lowerName === '.prettierrc' || lowerName === '.eslintrc') return lowerLang === 'json' || lowerLang === 'jsonc';
    if (lowerName === '.gitignore' || lowerName === '.dockerignore' || lowerName === '.editorconfig') {
      return lowerLang === 'txt' || lowerLang === 'text' || lowerLang === 'plaintext' || lowerLang === 'ini';
    }
    return false;
  }

  const canonical = resolveExtensionForLanguage(lowerLang);
  const compatible = COMPATIBLE_EXTENSIONS_BY_CANONICAL[canonical];
  if (compatible) {
    return compatible.has(ext);
  }
  return ext === canonical || ext === lowerLang;
}

export function parseCodeFenceInfo(rawInfo?: string): ParsedFenceInfo {
  if (typeof rawInfo !== 'string') {
    return { lang: '', explicitFileName: null };
  }
  const trimmed = rawInfo.trim();
  if (!trimmed) {
    return { lang: '', explicitFileName: null };
  }

  // Reject obvious HTML/attribute injection attempts in fence metadata early
  if (/[<>]/.test(trimmed)) {
    const firstToken = trimmed.split(/\s+/)[0] || '';
    return { lang: normalizeLanguageTag(firstToken), explicitFileName: null };
  }

  const tokens = trimmed.split(/\s+/);
  const firstToken = tokens[0] || '';
  const rest = trimmed.slice(firstToken.length).trim();

  // Case 1: Bare special filename as the fence info (e.g. ```Dockerfile or ```Makefile)
  const specialFirst = EXTENSIONLESS_FILENAMES.get(firstToken.toLowerCase());
  if (specialFirst && tokens.length === 1) {
    const inferredLang =
      specialFirst === 'Dockerfile' ? 'dockerfile' : specialFirst === 'Makefile' ? 'makefile' : '';
    return { lang: inferredLang, explicitFileName: specialFirst };
  }

  // Case 2: Colon syntax like ```cs:Program.cs or ```ts:src/utils/date.ts
  const colonIdx = firstToken.indexOf(':');
  if (colonIdx > 0) {
    const langPart = normalizeLanguageTag(firstToken.slice(0, colonIdx));
    const filePart = sanitizeCodeFileName(firstToken.slice(colonIdx + 1));
    if (langPart && filePart) {
      return { lang: langPart, explicitFileName: filePart };
    }
  }

  const lang = normalizeLanguageTag(firstToken);
  if (!rest) {
    return { lang, explicitFileName: null };
  }

  // Case 3: Key-value attributes like title="UserService.cs", filename=app.py, file='a.ts', path="src/a.cs"
  const kvMatch = rest.match(/(?:^|\s)(?:title|filename|file|path)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
  if (kvMatch) {
    const rawValue = kvMatch[1] ?? kvMatch[2] ?? kvMatch[3] ?? '';
    const sanitized = sanitizeCodeFileName(rawValue);
    if (sanitized) {
      return { lang, explicitFileName: sanitized };
    }
  }

  // Case 4: Bare filename token after language (e.g. ```cs Program.cs or ```python src/scraper.py)
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.includes('=')) continue;
    const sanitized = sanitizeCodeFileName(token);
    if (sanitized) {
      return { lang, explicitFileName: sanitized };
    }
  }

  return { lang, explicitFileName: null };
}

export function extractFileNameFromMarkdownContext(contextText: string | undefined, lang: string): string | null {
  if (typeof contextText !== 'string') return null;
  const trimmed = contextText.trim();
  if (!trimmed) return null;

  // Focus on the last 2 non-empty lines so long explanatory paragraphs don't pick up an unrelated early mention
  const lines = trimmed
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const relevantText = lines.slice(-2).join(' ');
  if (!relevantText) return null;

  // 1. Prefer inline code spans (`Program.cs`, `src/services/UserService.cs`) — take the last matching one
  const codeSpanMatches = Array.from(relevantText.matchAll(/`([^`\n]{1,160})`/g));
  for (let i = codeSpanMatches.length - 1; i >= 0; i--) {
    const candidate = sanitizeCodeFileName(codeSpanMatches[i][1]);
    if (candidate && isFileNameCompatibleWithLanguage(candidate, lang)) {
      return candidate;
    }
  }

  // 2. Strip markdown emphasis/heading markers and inspect tokens (ignoring URLs)
  const cleanedText = relevantText
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[*_~]+/g, ' ')
    .trim();

  // Check explicit "File: foo.cs" / "Save as foo.cs" / standalone heading/line
  const rawTokens = cleanedText.split(/\s+/);
  for (let i = rawTokens.length - 1; i >= 0; i--) {
    const candidate = sanitizeCodeFileName(rawTokens[i]);
    if (candidate && isFileNameCompatibleWithLanguage(candidate, lang)) {
      return candidate;
    }
  }

  return null;
}

const TOP_COMMENT_PATTERNS: RegExp[] = [
  /^\/\/\/?\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*$/i,
  /^#\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*$/i,
  /^\/\*\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*\*\/$/i,
  /^<!--\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*-->$/i,
  /^--\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*$/i,
  /^;\s*(?:(?:file(?:name)?|path)\s*:\s*)?(.+?)\s*$/i,
];

export function extractFileNameFromTopComment(code: string, lang: string): string | null {
  if (typeof code !== 'string' || !code.trim()) return null;
  const lines = code.split(/\r?\n/);

  let checked = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Skip shebangs, PHP opening tag, or strict-mode directives
    if (line.startsWith('#!') || line === '<?php' || line === "'use strict';" || line === '"use strict";') {
      continue;
    }

    checked++;
    for (const pattern of TOP_COMMENT_PATTERNS) {
      const match = line.match(pattern);
      if (!match) continue;
      const inner = match[1].trim();
      // Only accept comment lines whose body is just a filename/path (no multi-word prose sentences)
      if (/\s/.test(inner)) continue;
      const candidate = sanitizeCodeFileName(inner);
      if (candidate && isFileNameCompatibleWithLanguage(candidate, lang)) {
        return candidate;
      }
    }

    if (checked >= 2) break;
  }

  return null;
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function toKebabSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function inferFileNameFromCodeSymbols(code: string, lang: string): string | null {
  if (typeof code !== 'string' || !code.trim()) return null;
  const lowerLang = lang.trim().toLowerCase();
  if (lowerLang === 'dockerfile') return 'Dockerfile';
  if (lowerLang === 'makefile') return 'Makefile';

  const ext = resolveExtensionForLanguage(lowerLang);

  switch (ext) {
    case 'cs': {
      const publicType = code.match(
        /\b(?:public|internal)\s+(?:(?:static|sealed|abstract|partial|readonly|ref|file)\s+)*(?:class|record(?:\s+struct|\s+class)?|interface|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (publicType) return sanitizeCodeFileName(`${publicType[1]}.cs`);
      const anyType = code.match(
        /(?:^|\n)[ \t]*(?:(?:private|protected|static|sealed|abstract|partial|readonly|file)\s+)*(?:class|record(?:\s+struct|\s+class)?|interface|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (anyType) return sanitizeCodeFileName(`${anyType[1]}.cs`);
      if (/\b(?:Console\.Write|WebApplication\.CreateBuilder|static\s+(?:async\s+Task(?:<int>)?|void|int)\s+Main\s*\()/.test(code)) {
        return 'Program.cs';
      }
      return null;
    }

    case 'java': {
      const publicType = code.match(/\bpublic\s+(?:(?:final|abstract|sealed|non-sealed)\s+)*(?:class|interface|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (publicType) return sanitizeCodeFileName(`${publicType[1]}.java`);
      const anyType = code.match(/(?:^|\n)[ \t]*(?:(?:final|abstract)\s+)*(?:class|interface|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (anyType) return sanitizeCodeFileName(`${anyType[1]}.java`);
      return null;
    }

    case 'kt': {
      const typeMatch = code.match(
        /(?:^|\n)[ \t]*(?:(?:public|internal|private|data|sealed|open|abstract|inner|value)\s+)*(?:class|interface|object|enum\s+class)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (typeMatch) return sanitizeCodeFileName(`${typeMatch[1]}.kt`);
      if (/\bfun\s+main\s*\(/.test(code)) return 'Main.kt';
      return null;
    }

    case 'swift': {
      const typeMatch = code.match(
        /(?:^|\n)[ \t]*(?:(?:public|open|internal|private|fileprivate|final)\s+)*(?:class|struct|enum|protocol|actor)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (typeMatch) return sanitizeCodeFileName(`${typeMatch[1]}.swift`);
      return null;
    }

    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs': {
      const defaultExport = code.match(/\bexport\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (defaultExport) return sanitizeCodeFileName(`${defaultExport[1]}.${ext}`);
      const namedExport = code.match(/\bexport\s+(?:(?:declare|abstract|async)\s+)*(?:class|function|interface|type|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (namedExport) return sanitizeCodeFileName(`${namedExport[1]}.${ext}`);
      const topDecl = code.match(/(?:^|\n)(?:async\s+)?(?:class|function)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (topDecl) return sanitizeCodeFileName(`${topDecl[1]}.${ext}`);
      return null;
    }

    case 'py': {
      const classMatch = code.match(/(?:^|\n)class\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (classMatch) {
        const snake = toSnakeCase(classMatch[1]);
        if (snake) return sanitizeCodeFileName(`${snake}.py`);
      }
      if (/if\s+__name__\s*==\s*['"]__main__['"]/.test(code)) {
        return 'main.py';
      }
      const defMatch = code.match(/(?:^|\n)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (defMatch && !defMatch[1].startsWith('__')) {
        return sanitizeCodeFileName(`${defMatch[1]}.py`);
      }
      return null;
    }

    case 'go': {
      const pkgMatch = code.match(/(?:^|\n)package\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (pkgMatch) {
        return sanitizeCodeFileName(`${pkgMatch[1]}.go`);
      }
      return null;
    }

    case 'rs': {
      if (/\bfn\s+main\s*\(/.test(code)) return 'main.rs';
      const pubItem = code.match(/(?:^|\n)pub\s+(?:async\s+)?(?:struct|enum|trait|fn)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (pubItem) {
        const snake = toSnakeCase(pubItem[1]);
        if (snake) return sanitizeCodeFileName(`${snake}.rs`);
      }
      return null;
    }

    case 'c':
    case 'cpp':
    case 'h':
    case 'hpp': {
      if (/\bint\s+main\s*\(/.test(code)) return `main.${ext}`;
      const typeMatch = code.match(/(?:^|\n)[ \t]*(?:class|struct)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (typeMatch) return sanitizeCodeFileName(`${typeMatch[1]}.${ext}`);
      return null;
    }

    case 'php': {
      const typeMatch = code.match(/(?:^|\n)[ \t]*(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (typeMatch) return sanitizeCodeFileName(`${typeMatch[1]}.php`);
      return null;
    }

    case 'rb': {
      const typeMatch = code.match(/(?:^|\n)[ \t]*(?:class|module)\s+([A-Z][A-Za-z0-9_]*)/);
      if (typeMatch) {
        const snake = toSnakeCase(typeMatch[1]);
        if (snake) return sanitizeCodeFileName(`${snake}.rb`);
      }
      return null;
    }

    case 'sql': {
      const createMatch = code.match(
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[A-Za-z0-9_"`[\]]+\.)?["`[]?([A-Za-z_][A-Za-z0-9_]*)/i,
      );
      if (createMatch) return sanitizeCodeFileName(`${createMatch[1].toLowerCase()}.sql`);
      return 'query.sql';
    }

    case 'json':
    case 'jsonc': {
      if (/"(?:dependencies|devDependencies|scripts)"\s*:/.test(code)) return 'package.json';
      if (/"compilerOptions"\s*:/.test(code)) return 'tsconfig.json';
      return `data.${ext}`;
    }

    case 'html':
      return 'index.html';

    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return `styles.${ext}`;

    case 'sh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return `script.${ext}`;

    case 'yml': {
      if (/(?:^|\n)services:\s*(?:\n|$)/.test(code) && /\b(?:image|build)\s*:/.test(code)) {
        return 'docker-compose.yml';
      }
      if (/(?:^|\n)on:\s*/.test(code) && /(?:^|\n)jobs:\s*/.test(code)) {
        return 'workflow.yml';
      }
      return 'config.yml';
    }

    case 'md':
    case 'mdx': {
      const heading = code.match(/(?:^|\n)#\s+([^\n]+)/);
      if (heading) {
        const slug = toKebabSlug(heading[1]);
        if (slug) return sanitizeCodeFileName(`${slug}.${ext}`);
      }
      return `document.${ext}`;
    }

    default:
      return null;
  }
}

export function resolveCodeFileName(options: {
  rawLang?: string;
  lang: string;
  code: string;
  precedingContext?: string;
}): ResolvedCodeFileName {
  const { rawLang, lang, code, precedingContext } = options;
  const fallbackExt = resolveExtensionForLanguage(lang);

  // 1. Explicit filename on the code fence info string
  const parsedFence = parseCodeFenceInfo(rawLang);
  if (parsedFence.explicitFileName) {
    return {
      fileName: parsedFence.explicitFileName,
      isExplicit: true,
      extension: getFileExtension(parsedFence.explicitFileName) || fallbackExt,
    };
  }

  // 2. Explicit filename in the immediately preceding markdown heading/paragraph
  const contextFileName = extractFileNameFromMarkdownContext(precedingContext, lang);
  if (contextFileName) {
    return {
      fileName: contextFileName,
      isExplicit: true,
      extension: getFileExtension(contextFileName) || fallbackExt,
    };
  }

  // 3. Explicit filename in a top-of-file comment
  const commentFileName = extractFileNameFromTopComment(code, lang);
  if (commentFileName) {
    return {
      fileName: commentFileName,
      isExplicit: true,
      extension: getFileExtension(commentFileName) || fallbackExt,
    };
  }

  // 4. Inferred from code symbols / structure (download-only, not shown in header)
  const symbolFileName = inferFileNameFromCodeSymbols(code, lang);
  if (symbolFileName) {
    return {
      fileName: symbolFileName,
      isExplicit: false,
      extension: getFileExtension(symbolFileName) || fallbackExt,
    };
  }

  // 5. Clean fallback (download-only)
  return {
    fileName: `snippet.${fallbackExt}`,
    isExplicit: false,
    extension: fallbackExt,
  };
}

interface MarkedLikeToken {
  type?: string;
  text?: string;
  raw?: string;
  tokens?: MarkedLikeToken[];
  items?: Array<{ tokens?: MarkedLikeToken[] }>;
}

/**
 * Walks a marked token tree and maps each `code` token object to the text of the
 * immediately preceding `heading` or `paragraph` token (skipping `space` tokens).
 */
export function collectPrecedingCodeContext(tokens: readonly unknown[]): WeakMap<object, string> {
  const contextMap = new WeakMap<object, string>();

  const walkList = (list: readonly MarkedLikeToken[]) => {
    let lastContextText: string | undefined;

    for (const token of list) {
      if (!token || typeof token !== 'object') continue;
      if (token.type === 'space') continue;

      if (token.type === 'code') {
        if (lastContextText) {
          contextMap.set(token, lastContextText);
        }
        lastContextText = undefined;
        continue;
      }

      if (token.type === 'heading' || token.type === 'paragraph' || token.type === 'text') {
        lastContextText = typeof token.text === 'string' ? token.text : typeof token.raw === 'string' ? token.raw : undefined;
        continue;
      }

      // Recurse into blockquotes and list items
      if (Array.isArray(token.tokens)) {
        walkList(token.tokens);
      }
      if (Array.isArray(token.items)) {
        for (const item of token.items) {
          if (item && Array.isArray(item.tokens)) {
            walkList(item.tokens);
          }
        }
      }

      lastContextText = undefined;
    }
  };

  walkList(tokens as readonly MarkedLikeToken[]);
  return contextMap;
}
