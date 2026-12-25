import { Conversation, Message, Project } from '../types/interfaces';
import { dbService } from './database.service';

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

export interface SearchConversationResult {
  conversationId: string;
  title: string;
  titleSegments: HighlightSegment[];
  projectId: string | null;
  projectName: string | null;
  projectSegments: HighlightSegment[];
  updatedAt: number;
  messageId: string | null;
  displayMessageId: string | null;
  snippetRole: 'user' | 'assistant' | null;
  snippetSegments: HighlightSegment[];
  isCodeMatch: boolean;
  score: number;
}

export interface SearchConversationsResponse {
  results: SearchConversationResult[];
  totalMatches: number;
  totalConversations: number;
  isRecentList: boolean;
}

export interface SearchConversationSelection {
  conversationId: string;
  projectId: string | null;
  messageId: string | null;
  displayMessageId: string | null;
  query: string;
}

interface SearchCorpus {
  conversations: Conversation[];
  projects: Project[];
  messages: Message[];
}

interface IndexedMessage {
  id: string;
  displayMessageId: string;
  role: 'user' | 'assistant';
  timestamp: number;
  displayText: string;
  normText: string;
  codeRanges: Array<[number, number]>;
}

interface IndexedConversation {
  id: string;
  title: string;
  normTitle: string;
  projectId: string | null;
  projectName: string | null;
  normProject: string;
  updatedAt: number;
  titleLength: number;
  projectLength: number;
  bodyLength: number;
  messages: IndexedMessage[];
  latestMessage: IndexedMessage | null;
}

interface Posting {
  docIdx: number;
  titleTf: number;
  projectTf: number;
  bodyTf: number;
}

interface ParsedQuery {
  phrases: string[];
  terms: string[];
  symbolTerms: string[];
  rawPhrase: string;
  isEmpty: boolean;
}

interface MatchedTokenExpansion {
  token: string;
  quality: number;
  postings: Posting[];
}

interface Span {
  start: number;
  end: number;
}

const DEFAULT_MAX_RESULTS = 50;
const DEFAULT_RECENT_LIMIT = 20;
const SNIPPET_WINDOW_CHARS = 155;
const MAX_PREFIX_EXPANSIONS = 64;
const MAX_FUZZY_EXPANSIONS = 16;

const WEIGHT_TITLE = 4.0;
const WEIGHT_PROJECT = 2.5;
const WEIGHT_BODY = 1.0;

const BM25_K1 = 1.2;
const BM25_B_TITLE = 0.4;
const BM25_B_PROJECT = 0.3;
const BM25_B_BODY = 0.75;

const TOKEN_REGEX = /[\p{L}\p{N}_]+/gu;
const COMBINING_MARKS_REGEX = /\p{M}+/gu;
const CAMEL_BOUNDARY_1 = /([\p{Ll}\p{N}])([\p{Lu}])/gu;
const CAMEL_BOUNDARY_2 = /([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu;

export function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(COMBINING_MARKS_REGEX, '').toLowerCase();
}

function normalizeWithIndexMap(text: string): { normalized: string; starts: number[]; ends: number[] } {
  let normalized = '';
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i)!;
    const charLen = codePoint > 0xffff ? 2 : 1;
    const rawChar = text.slice(i, i + charLen);
    const normChar = normalizeSearchText(rawChar);

    if (normChar.length > 0) {
      for (let j = 0; j < normChar.length; j++) {
        normalized += normChar[j];
        starts.push(i);
        ends.push(i + charLen);
      }
    }

    i += charLen;
  }

  return { normalized, starts, ends };
}

function addTokenCount(target: Map<string, number>, token: string): void {
  if (!token) return;
  target.set(token, (target.get(token) ?? 0) + 1);
}

function splitIdentifierSubtokens(rawToken: string): string[] {
  const parts: string[] = [];
  const underscoreParts = rawToken.split('_').filter(Boolean);
  for (const piece of underscoreParts) {
    const camelSplit = piece.replace(CAMEL_BOUNDARY_1, '$1 $2').replace(CAMEL_BOUNDARY_2, '$1 $2').split(' ');
    for (const sub of camelSplit) {
      if (sub) parts.push(sub);
    }
  }
  return parts;
}

function tokenizeField(text: string): { counts: Map<string, number>; primaryLength: number } {
  const counts = new Map<string, number>();
  let primaryLength = 0;
  TOKEN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_REGEX.exec(text)) !== null) {
    const raw = match[0];
    const normFull = normalizeSearchText(raw);
    if (!normFull) continue;

    primaryLength++;
    addTokenCount(counts, normFull);

    const subtokens = splitIdentifierSubtokens(raw);
    if (subtokens.length > 1) {
      for (const sub of subtokens) {
        const normSub = normalizeSearchText(sub);
        if (normSub && normSub !== normFull) {
          addTokenCount(counts, normSub);
        }
      }
    }
  }

  return { counts, primaryLength };
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function extractRawMessageText(message: Message): string {
  if (message.role === 'assistant' && message.parts) {
    return message.parts
      .filter((part): part is { type: 'text'; content: string } => part.type === 'text')
      .map(part => part.content)
      .filter(Boolean)
      .join('\n\n');
  }
  return message.content ?? '';
}

function isMessageDisplayable(message: Message): boolean {
  return Boolean(
    message.content?.trim() ||
      message.thinking ||
      message.parts?.length ||
      message.attachment ||
      (message.attachments && message.attachments.length > 0) ||
      (message.tool_calls && message.tool_calls.length > 0) ||
      (message.attachedFiles && message.attachedFiles.length > 0) ||
      (message.images && message.images.length > 0),
  );
}

function appendNormalizedSegment(
  state: { text: string; lastWasSpace: boolean },
  segment: string,
): { start: number; end: number } | null {
  const start = state.text.length;
  let wrote = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (/\s/.test(ch)) {
      if (!state.lastWasSpace && state.text.length > 0) {
        state.text += ' ';
        state.lastWasSpace = true;
      }
    } else {
      state.text += ch;
      state.lastWasSpace = false;
      wrote = true;
    }
  }

  const end = state.text.endsWith(' ') ? state.text.length - 1 : state.text.length;
  return wrote && end > start ? { start: state.text[start] === ' ' ? start + 1 : start, end } : null;
}

function stripSimpleMarkdownFormatting(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1');
}

function appendInlineProseWithCodeRanges(
  state: { text: string; lastWasSpace: boolean },
  prose: string,
  codeRanges: Array<[number, number]>,
): void {
  const cleaned = stripSimpleMarkdownFormatting(prose);
  let cursor = 0;

  while (cursor < cleaned.length) {
    const tickStart = cleaned.indexOf('`', cursor);
    if (tickStart === -1) {
      appendNormalizedSegment(state, cleaned.slice(cursor));
      break;
    }

    if (tickStart > cursor) {
      appendNormalizedSegment(state, cleaned.slice(cursor, tickStart));
    }

    const tickEnd = cleaned.indexOf('`', tickStart + 1);
    if (tickEnd === -1) {
      appendNormalizedSegment(state, cleaned.slice(tickStart));
      break;
    }

    const codeContent = cleaned.slice(tickStart + 1, tickEnd);
    const range = appendNormalizedSegment(state, codeContent);
    if (range) {
      codeRanges.push([range.start, range.end]);
    }
    cursor = tickEnd + 1;
  }
}

export function buildMessageDisplayText(rawText: string): {
  displayText: string;
  codeRanges: Array<[number, number]>;
} {
  if (!rawText || !rawText.trim()) {
    return { displayText: '', codeRanges: [] };
  }

  const lines = rawText.split(/\r?\n/);
  const state = { text: '', lastWasSpace: false };
  const codeRanges: Array<[number, number]> = [];
  let activeFence: { char: string; len: number } | null = null;
  let activeCodeBlockStart: number | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);

    if (activeFence) {
      if (fenceMatch && fenceMatch[1][0] === activeFence.char && fenceMatch[1].length >= activeFence.len && trimmed.slice(fenceMatch[1].length).trim() === '') {
        if (activeCodeBlockStart !== null) {
          const end = state.text.endsWith(' ') ? state.text.length - 1 : state.text.length;
          if (end > activeCodeBlockStart) {
            codeRanges.push([activeCodeBlockStart, end]);
          }
        }
        activeFence = null;
        activeCodeBlockStart = null;
        appendNormalizedSegment(state, ' ');
        continue;
      }

      const range = appendNormalizedSegment(state, line);
      if (range && activeCodeBlockStart === null) {
        activeCodeBlockStart = range.start;
      }
      appendNormalizedSegment(state, ' ');
      continue;
    }

    if (fenceMatch) {
      activeFence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
      activeCodeBlockStart = null;
      appendNormalizedSegment(state, ' ');
      continue;
    }

    appendInlineProseWithCodeRanges(state, line, codeRanges);
    appendNormalizedSegment(state, ' ');
  }

  if (activeFence && activeCodeBlockStart !== null) {
    const end = state.text.endsWith(' ') ? state.text.length - 1 : state.text.length;
    if (end > activeCodeBlockStart) {
      codeRanges.push([activeCodeBlockStart, end]);
    }
  }

  const displayText = state.text.trim();
  if (!displayText) {
    return { displayText: '', codeRanges: [] };
  }

  // Since state.text never starts with a space, only right-side trim can occur.
  const maxLen = displayText.length;
  const clampedRanges: Array<[number, number]> = [];
  for (const [start, end] of codeRanges) {
    const clampedEnd = Math.min(end, maxLen);
    if (start < clampedEnd) {
      clampedRanges.push([start, clampedEnd]);
    }
  }

  return { displayText, codeRanges: clampedRanges };
}

function parseQuery(rawQuery: string): ParsedQuery {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { phrases: [], terms: [], symbolTerms: [], rawPhrase: '', isEmpty: true };
  }

  const phrases: string[] = [];
  let remainder = trimmed.replace(/"([^"]+)"/g, (_full, inner: string) => {
    const normalized = collapseSpaces(normalizeSearchText(inner));
    if (normalized) {
      phrases.push(normalized);
    }
    return ' ';
  });

  const termSet = new Set<string>();
  const symbolSet = new Set<string>();

  for (const part of remainder.split(/\s+/)) {
    // Strip leading/trailing prose punctuation so "cooking?" matches "cooking",
    // while keeping code/operator symbols such as "c++", "c#", "=>", "arr[0]".
    const cleaned = part.replace(/^[,.;:!?'"()]+|[,.;:!?'"()]+$/g, '').trim();
    if (!cleaned) continue;

    const normPart = normalizeSearchText(cleaned);
    if (!normPart) continue;

    const hasSymbol = /[^\p{L}\p{N}_]/u.test(normPart);
    if (hasSymbol) {
      symbolSet.add(normPart);
      continue;
    }

    TOKEN_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_REGEX.exec(cleaned)) !== null) {
      const normToken = normalizeSearchText(match[0]);
      if (normToken) {
        termSet.add(normToken);
      }
    }
  }

  // Also include terms from quoted phrases so they highlight and contribute to ranking.
  for (const phrase of phrases) {
    TOKEN_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_REGEX.exec(phrase)) !== null) {
      if (match[0]) {
        termSet.add(match[0]);
      }
    }
  }

  const rawPhrase = collapseSpaces(normalizeSearchText(trimmed.replace(/"/g, ' ')));
  const terms = Array.from(termSet);
  const symbolTerms = Array.from(symbolSet);

  return {
    phrases,
    terms,
    symbolTerms,
    rawPhrase,
    isEmpty: phrases.length === 0 && terms.length === 0 && symbolTerms.length === 0,
  };
}

function findPrefixStart(sortedVocab: string[], prefix: string): number {
  let lo = 0;
  let hi = sortedVocab.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedVocab[mid] < prefix) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function boundedDamerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prevPrev = new Array<number>(lenB + 1);
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lenB; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);

      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prevPrev[j - 2] + 1);
      }

      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB];
}

function mergeSpans(spans: Span[]): Span[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Span[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      if (curr.end > prev.end) {
        prev.end = curr.end;
      }
    } else {
      merged.push({ ...curr });
    }
  }

  return merged;
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}_]/u.test(ch);
}

function collectSpansInNormalized(
  normText: string,
  matchTokens: Set<string>,
  phrases: string[],
  symbolTerms: string[],
): Span[] {
  if (!normText) return [];
  const spans: Span[] = [];

  for (const phrase of phrases) {
    if (!phrase) continue;
    let idx = normText.indexOf(phrase);
    while (idx !== -1) {
      spans.push({ start: idx, end: idx + phrase.length });
      idx = normText.indexOf(phrase, idx + phrase.length);
    }
  }

  for (const sym of symbolTerms) {
    if (!sym) continue;
    let idx = normText.indexOf(sym);
    while (idx !== -1) {
      spans.push({ start: idx, end: idx + sym.length });
      idx = normText.indexOf(sym, idx + sym.length);
    }
  }

  if (matchTokens.size > 0) {
    TOKEN_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_REGEX.exec(normText)) !== null) {
      const token = match[0];
      if (matchTokens.has(token)) {
        spans.push({ start: match.index, end: match.index + token.length });
        continue;
      }

      // Check prefix/subtoken matches inside identifiers or longer words.
      for (const candidate of matchTokens) {
        if (candidate.length < 2) continue;
        if (token.startsWith(candidate)) {
          spans.push({ start: match.index, end: match.index + candidate.length });
          break;
        }
        const subIdx = token.indexOf(candidate);
        if (subIdx > 0 && candidate.length >= 3) {
          spans.push({ start: match.index + subIdx, end: match.index + subIdx + candidate.length });
          break;
        }
      }
    }
  }

  return mergeSpans(spans);
}

function mapNormalizedSpansToOriginal(text: string, matchTokens: Set<string>, phrases: string[], symbolTerms: string[]): Span[] {
  if (!text) return [];
  const { normalized, starts, ends } = normalizeWithIndexMap(text);
  const normSpans = collectSpansInNormalized(normalized, matchTokens, phrases, symbolTerms);
  const origSpans: Span[] = [];

  for (const span of normSpans) {
    if (span.start < starts.length && span.end > 0 && span.end <= ends.length) {
      origSpans.push({
        start: starts[span.start],
        end: ends[span.end - 1],
      });
    }
  }

  return mergeSpans(origSpans);
}

function buildSegmentsFromSpans(text: string, spans: Span[], windowStart = 0, windowEnd = text.length): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  let cursor = windowStart;

  for (const span of spans) {
    if (span.end <= windowStart) continue;
    if (span.start >= windowEnd) break;

    const clampedStart = Math.max(span.start, windowStart);
    const clampedEnd = Math.min(span.end, windowEnd);

    if (clampedStart > cursor) {
      segments.push({ text: text.slice(cursor, clampedStart), highlight: false });
    }
    if (clampedEnd > clampedStart) {
      segments.push({ text: text.slice(clampedStart, clampedEnd), highlight: true });
    }
    cursor = clampedEnd;
  }

  if (cursor < windowEnd) {
    segments.push({ text: text.slice(cursor, windowEnd), highlight: false });
  }

  return segments;
}

function pickSnippetWindow(text: string, spans: Span[], maxChars = SNIPPET_WINDOW_CHARS): { start: number; end: number } {
  if (text.length <= maxChars) {
    return { start: 0, end: text.length };
  }

  if (spans.length === 0) {
    let end = maxChars;
    while (end > Math.floor(maxChars * 0.65) && isWordChar(text[end]) && isWordChar(text[end - 1])) {
      end--;
    }
    return { start: 0, end };
  }

  // Pick the densest cluster of match spans within maxChars.
  let bestStartSpan = spans[0];
  let bestEndSpan = spans[0];
  let bestCount = -1;
  let bestCenter = Math.floor((spans[0].start + spans[0].end) / 2);

  let right = 0;
  for (let left = 0; left < spans.length; left++) {
    while (right < spans.length && spans[right].end - spans[left].start <= maxChars * 0.85) {
      right++;
    }
    const count = right - left;
    if (count > bestCount) {
      bestCount = count;
      bestStartSpan = spans[left];
      bestEndSpan = spans[right - 1];
      bestCenter = Math.floor((bestStartSpan.start + bestEndSpan.end) / 2);
    }
  }

  // Place first match nicely ~30% into the window when there's only one span,
  // or center on the densest cluster when multiple matches fit.
  let start = bestCount <= 1 ? bestStartSpan.start - Math.floor(maxChars * 0.28) : bestCenter - Math.floor(maxChars / 2);
  if (start < 0) start = 0;
  let end = start + maxChars;
  if (end > text.length) {
    end = text.length;
    start = Math.max(0, end - maxChars);
  }

  // Snap start forward to a word boundary (without cutting off the first matched span).
  if (start > 0) {
    const snapLimit = Math.min(bestStartSpan.start, start + 24);
    let snapped = start;
    while (snapped < snapLimit && isWordChar(text[snapped - 1]) && isWordChar(text[snapped])) {
      snapped++;
    }
    start = snapped;
  }

  // Snap end backward to a word boundary (without cutting off the last matched span inside).
  if (end < text.length) {
    let snapped = end;
    const snapLimit = Math.max(bestEndSpan.end, end - 24);
    while (snapped > snapLimit && isWordChar(text[snapped - 1]) && isWordChar(text[snapped])) {
      snapped--;
    }
    end = snapped;
  }

  return { start, end };
}

function buildHighlightedSnippet(
  text: string,
  matchTokens: Set<string>,
  phrases: string[],
  symbolTerms: string[],
): { segments: HighlightSegment[]; spans: Span[]; hasMatch: boolean } {
  if (!text) {
    return { segments: [], spans: [], hasMatch: false };
  }

  const spans = mapNormalizedSpansToOriginal(text, matchTokens, phrases, symbolTerms);
  const { start, end } = pickSnippetWindow(text, spans);
  const segments = buildSegmentsFromSpans(text, spans, start, end);

  if (start > 0 && segments.length > 0) {
    segments.unshift({ text: '…', highlight: false });
  }
  if (end < text.length && segments.length > 0) {
    segments.push({ text: '…', highlight: false });
  }

  return { segments, spans, hasMatch: spans.length > 0 };
}

function buildTitleSegments(
  text: string,
  matchTokens: Set<string>,
  phrases: string[],
  symbolTerms: string[],
): HighlightSegment[] {
  if (!text) return [];
  const spans = mapNormalizedSpansToOriginal(text, matchTokens, phrases, symbolTerms);
  if (spans.length === 0) {
    return [{ text, highlight: false }];
  }
  return buildSegmentsFromSpans(text, spans);
}

function overlapsAnyCodeRange(spans: Span[], codeRanges: Array<[number, number]>): boolean {
  if (spans.length === 0 || codeRanges.length === 0) return false;
  for (const span of spans) {
    for (const [start, end] of codeRanges) {
      if (span.start < end && span.end > start) {
        return true;
      }
    }
  }
  return false;
}

export function formatSearchRelativeTime(timestamp?: number, now: number = Date.now()): string {
  if (!timestamp) return 'Earlier';

  const diffMs = Math.max(0, now - timestamp);
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return diffMins === 1 ? '1 min ago' : `${diffMins} mins ago`;

  const date = new Date(timestamp);
  const today = new Date(now);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  const diffHours = Math.floor(diffMs / 3600000);
  if (date.toDateString() === today.toDateString() && diffHours < 24) {
    return diffHours === 1 ? '1 hour ago' : `${diffHours} hours ago`;
  }

  if (date.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  }

  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const calendarDaysAgo = Math.round((startOfToday - startOfDate) / 86400000);
  if (calendarDaysAgo >= 2 && calendarDaysAgo < 7) {
    return `${calendarDaysAgo} days ago`;
  }

  if (date.getFullYear() === today.getFullYear()) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export class ConversationSearchService {
  private docs: IndexedConversation[] = [];
  private invertedIndex = new Map<string, Posting[]>();
  private sortedVocab: string[] = [];
  private vocabByLength = new Map<number, string[]>();
  private avgTitleLength = 1;
  private avgProjectLength = 1;
  private avgBodyLength = 1;
  private indexedDataVersion = -1;
  private buildPromise: Promise<void> | null = null;
  private indexGeneration = 0;

  clearIndex(): void {
    this.indexGeneration++;
    this.docs = [];
    this.invertedIndex.clear();
    this.sortedVocab = [];
    this.vocabByLength.clear();
    this.avgTitleLength = 1;
    this.avgProjectLength = 1;
    this.avgBodyLength = 1;
    this.indexedDataVersion = -1;
    this.buildPromise = null;
  }

  buildIndexFromCorpus(corpus: SearchCorpus, dataVersion: number = dbService.getDataVersion()): void {
    const projectNames = new Map<string, string>();
    for (const project of corpus.projects) {
      projectNames.set(project.id, project.name);
    }

    const messagesByConversation = new Map<string, Message[]>();
    for (const message of corpus.messages) {
      if (!message.conversationId || (message.role !== 'user' && message.role !== 'assistant')) continue;
      let list = messagesByConversation.get(message.conversationId);
      if (!list) {
        list = [];
        messagesByConversation.set(message.conversationId, list);
      }
      list.push(message);
    }

    const sortedConversations = [...corpus.conversations]
      .filter(c => c.isTemporary !== true)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const docs: IndexedConversation[] = [];
    const invertedIndex = new Map<string, Posting[]>();
    let totalTitleLen = 0;
    let totalProjectLen = 0;
    let totalBodyLen = 0;

    for (let docIdx = 0; docIdx < sortedConversations.length; docIdx++) {
      const conversation = sortedConversations[docIdx];
      const projectId = conversation.projectId ?? null;
      const projectName = projectId ? (projectNames.get(projectId) ?? null) : null;

      const titleTokens = tokenizeField(conversation.name || '');
      const projectTokens = tokenizeField(projectName || '');
      const bodyCounts = new Map<string, number>();
      let bodyLength = 0;

      const rawMessages = messagesByConversation.get(conversation.id) ?? [];
      rawMessages.sort((a, b) => a.timestamp - b.timestamp);

      const workflowFirstId = new Map<string, string>();
      for (const msg of rawMessages) {
        if (msg.role === 'assistant' && msg.workflowId && !workflowFirstId.has(msg.workflowId) && isMessageDisplayable(msg)) {
          workflowFirstId.set(msg.workflowId, msg.id);
        }
      }

      const indexedMessages: IndexedMessage[] = [];
      let latestMessage: IndexedMessage | null = null;

      for (const msg of rawMessages) {
        const rawText = extractRawMessageText(msg);
        const { displayText, codeRanges } = buildMessageDisplayText(rawText);
        if (!displayText) continue;

        const normText = normalizeSearchText(displayText);
        const displayMessageId = msg.role === 'assistant' && msg.workflowId ? (workflowFirstId.get(msg.workflowId) ?? msg.id) : msg.id;

        const indexedMsg: IndexedMessage = {
          id: msg.id,
          displayMessageId,
          role: msg.role as 'user' | 'assistant',
          timestamp: msg.timestamp,
          displayText,
          normText,
          codeRanges,
        };
        indexedMessages.push(indexedMsg);
        latestMessage = indexedMsg;

        const msgTokens = tokenizeField(displayText);
        bodyLength += msgTokens.primaryLength;
        for (const [token, count] of msgTokens.counts) {
          bodyCounts.set(token, (bodyCounts.get(token) ?? 0) + count);
        }
      }

      const doc: IndexedConversation = {
        id: conversation.id,
        title: conversation.name || 'Untitled chat',
        normTitle: normalizeSearchText(conversation.name || ''),
        projectId,
        projectName,
        normProject: projectName ? normalizeSearchText(projectName) : '',
        updatedAt: conversation.updatedAt,
        titleLength: titleTokens.primaryLength,
        projectLength: projectTokens.primaryLength,
        bodyLength,
        messages: indexedMessages,
        latestMessage,
      };
      docs.push(doc);

      totalTitleLen += titleTokens.primaryLength;
      totalProjectLen += projectTokens.primaryLength;
      totalBodyLen += bodyLength;

      const allTokens = new Set<string>([
        ...titleTokens.counts.keys(),
        ...projectTokens.counts.keys(),
        ...bodyCounts.keys(),
      ]);

      for (const token of allTokens) {
        let postings = invertedIndex.get(token);
        if (!postings) {
          postings = [];
          invertedIndex.set(token, postings);
        }
        postings.push({
          docIdx,
          titleTf: titleTokens.counts.get(token) ?? 0,
          projectTf: projectTokens.counts.get(token) ?? 0,
          bodyTf: bodyCounts.get(token) ?? 0,
        });
      }
    }

    const sortedVocab = Array.from(invertedIndex.keys()).sort();
    const vocabByLength = new Map<number, string[]>();
    for (const token of sortedVocab) {
      let bucket = vocabByLength.get(token.length);
      if (!bucket) {
        bucket = [];
        vocabByLength.set(token.length, bucket);
      }
      bucket.push(token);
    }

    const count = docs.length || 1;
    this.docs = docs;
    this.invertedIndex = invertedIndex;
    this.sortedVocab = sortedVocab;
    this.vocabByLength = vocabByLength;
    this.avgTitleLength = totalTitleLen / count || 1;
    this.avgProjectLength = totalProjectLen / count || 1;
    this.avgBodyLength = totalBodyLen / count || 1;
    this.indexedDataVersion = dataVersion;
  }

  isIndexFresh(): boolean {
    return this.indexedDataVersion === dbService.getDataVersion();
  }

  async ensureIndex(force: boolean = false): Promise<void> {
    const currentVersion = dbService.getDataVersion();
    if (!force && this.indexedDataVersion === currentVersion) {
      return;
    }

    if (this.buildPromise) {
      await this.buildPromise;
      if (!force && this.indexedDataVersion === dbService.getDataVersion()) {
        return;
      }
    }

    const targetVersion = dbService.getDataVersion();
    const generation = ++this.indexGeneration;

    const task = (async () => {
      const corpus = await dbService.getSearchCorpus();
      if (generation !== this.indexGeneration) return;
      this.buildIndexFromCorpus(corpus, targetVersion);
    })();

    this.buildPromise = task;
    try {
      await task;
    } finally {
      if (this.buildPromise === task) {
        this.buildPromise = null;
      }
    }
  }

  private expandQueryTerm(term: string): MatchedTokenExpansion[] {
    const expansions: MatchedTokenExpansion[] = [];
    const seen = new Set<string>();

    const exactPostings = this.invertedIndex.get(term);
    if (exactPostings) {
      seen.add(term);
      expansions.push({ token: term, quality: 1.0, postings: exactPostings });
    }

    // Binary-search prefix expansion (O(log V + matches)).
    if (term.length >= 1) {
      const start = findPrefixStart(this.sortedVocab, term);
      let prefixCount = 0;
      const candidates: Array<{ token: string; postings: Posting[] }> = [];

      for (let i = start; i < this.sortedVocab.length; i++) {
        const candidate = this.sortedVocab[i];
        if (!candidate.startsWith(term)) break;
        if (seen.has(candidate)) continue;
        const postings = this.invertedIndex.get(candidate);
        if (!postings) continue;
        candidates.push({ token: candidate, postings });
        prefixCount++;
        // Stop scanning excessively huge single-letter scans.
        if (prefixCount >= 512) break;
      }

      if (candidates.length > MAX_PREFIX_EXPANSIONS) {
        candidates.sort((a, b) => a.token.length - b.token.length || b.postings.length - a.postings.length);
        candidates.length = MAX_PREFIX_EXPANSIONS;
      }

      for (const candidate of candidates) {
        seen.add(candidate.token);
        const suffixRatio = (candidate.token.length - term.length) / Math.max(candidate.token.length, 1);
        const quality = Math.max(0.68, 0.88 - 0.2 * suffixRatio);
        expansions.push({ token: candidate.token, quality, postings: candidate.postings });
      }
    }

    // Bounded typo-tolerant Damerau-Levenshtein fallback when exact/prefix hits are scarce.
    if (term.length >= 4 && expansions.length < 3) {
      const maxDist = term.length >= 7 ? 2 : 1;
      const fuzzyHits: Array<{ token: string; dist: number; postings: Posting[] }> = [];

      for (let len = Math.max(2, term.length - maxDist); len <= term.length + maxDist; len++) {
        const bucket = this.vocabByLength.get(len);
        if (!bucket) continue;

        for (const candidate of bucket) {
          if (seen.has(candidate)) continue;
          const dist = boundedDamerauLevenshtein(term, candidate, maxDist);
          if (dist <= maxDist) {
            const postings = this.invertedIndex.get(candidate);
            if (postings) {
              fuzzyHits.push({ token: candidate, dist, postings });
            }
          }
        }
      }

      fuzzyHits.sort((a, b) => a.dist - b.dist || b.postings.length - a.postings.length);
      for (const hit of fuzzyHits.slice(0, MAX_FUZZY_EXPANSIONS)) {
        seen.add(hit.token);
        expansions.push({
          token: hit.token,
          quality: hit.dist === 1 ? 0.55 : 0.35,
          postings: hit.postings,
        });
      }
    }

    return expansions;
  }

  private getRecentConversations(limit: number): SearchConversationsResponse {
    const slice = this.docs.slice(0, limit);
    const results: SearchConversationResult[] = slice.map(doc => {
      const latest = doc.latestMessage;
      const preview = latest ? buildHighlightedSnippet(latest.displayText, new Set(), [], []) : null;

      return {
        conversationId: doc.id,
        title: doc.title,
        titleSegments: [{ text: doc.title, highlight: false }],
        projectId: doc.projectId,
        projectName: doc.projectName,
        projectSegments: doc.projectName ? [{ text: doc.projectName, highlight: false }] : [],
        updatedAt: doc.updatedAt,
        messageId: null,
        displayMessageId: null,
        snippetRole: latest?.role ?? null,
        snippetSegments: preview?.segments ?? [],
        isCodeMatch: false,
        score: doc.updatedAt,
      };
    });

    return {
      results,
      totalMatches: this.docs.length,
      totalConversations: this.docs.length,
      isRecentList: true,
    };
  }

  searchSync(rawQuery: string, maxResults: number = DEFAULT_MAX_RESULTS, now: number = Date.now()): SearchConversationsResponse {
    const parsed = parseQuery(rawQuery);
    if (parsed.isEmpty) {
      return this.getRecentConversations(Math.min(DEFAULT_RECENT_LIMIT, maxResults));
    }

    const numDocs = this.docs.length;
    if (numDocs === 0) {
      return {
        results: [],
        totalMatches: 0,
        totalConversations: 0,
        isRecentList: false,
      };
    }

    interface DocAccum {
      bm25Score: number;
      matchedTermIndices: Set<number>;
      exactTermCount: number;
      matchedTokens: Set<string>;
      hasDirectTermHit: boolean;
    }

    const docAccums = new Map<number, DocAccum>();
    const allMatchedTokens = new Set<string>();
    const zeroHitTerms: string[] = [];

    const getOrCreateAccum = (docIdx: number): DocAccum => {
      let acc = docAccums.get(docIdx);
      if (!acc) {
        acc = {
          bm25Score: 0,
          matchedTermIndices: new Set<number>(),
          exactTermCount: 0,
          matchedTokens: new Set<string>(),
          hasDirectTermHit: false,
        };
        docAccums.set(docIdx, acc);
      }
      return acc;
    };

    const totalQueryUnits = parsed.terms.length + parsed.symbolTerms.length;

    // Step 1: Inverted-index BM25F scoring per query term (with prefix + bounded fuzzy expansion).
    for (let termIdx = 0; termIdx < parsed.terms.length; termIdx++) {
      const term = parsed.terms[termIdx];
      const expansions = this.expandQueryTerm(term);
      if (expansions.length === 0) {
        if (term.length >= 3) {
          zeroHitTerms.push(term);
        }
        continue;
      }

      const termDocs = new Set<number>();
      for (const exp of expansions) {
        for (const p of exp.postings) {
          termDocs.add(p.docIdx);
        }
      }

      const df = termDocs.size;
      const idf = Math.log(1 + (numDocs - df + 0.5) / (df + 0.5));

      const bestPerDoc = new Map<number, { weightedTf: number; quality: number; isExact: boolean; tokens: string[] }>();

      for (const exp of expansions) {
        allMatchedTokens.add(exp.token);
        const isExact = exp.token === term;
        for (const posting of exp.postings) {
          const doc = this.docs[posting.docIdx];
          const normTitleDenom = 1 - BM25_B_TITLE + BM25_B_TITLE * (doc.titleLength / this.avgTitleLength);
          const normProjDenom = 1 - BM25_B_PROJECT + BM25_B_PROJECT * (doc.projectLength / this.avgProjectLength);
          const normBodyDenom = 1 - BM25_B_BODY + BM25_B_BODY * (doc.bodyLength / this.avgBodyLength);

          const contribTf =
            WEIGHT_TITLE * (posting.titleTf / Math.max(normTitleDenom, 0.25)) +
            WEIGHT_PROJECT * (posting.projectTf / Math.max(normProjDenom, 0.25)) +
            WEIGHT_BODY * (posting.bodyTf / Math.max(normBodyDenom, 0.25));

          const weighted = contribTf * exp.quality;
          const prev = bestPerDoc.get(posting.docIdx);
          if (!prev) {
            bestPerDoc.set(posting.docIdx, {
              weightedTf: weighted,
              quality: exp.quality,
              isExact,
              tokens: [exp.token],
            });
          } else {
            // Keep the strongest expansion dominant while gently crediting additional forms.
            prev.weightedTf = Math.max(prev.weightedTf, weighted) + 0.1 * Math.min(prev.weightedTf, weighted);
            prev.quality = Math.max(prev.quality, exp.quality);
            prev.isExact = prev.isExact || isExact;
            prev.tokens.push(exp.token);
          }
        }
      }

      for (const [docIdx, info] of bestPerDoc) {
        const acc = getOrCreateAccum(docIdx);
        const saturated = (info.weightedTf * (BM25_K1 + 1)) / (info.weightedTf + BM25_K1);
        acc.bm25Score += idf * saturated;
        acc.matchedTermIndices.add(termIdx);
        acc.hasDirectTermHit = true;
        if (info.isExact) acc.exactTermCount++;
        for (const tok of info.tokens) {
          acc.matchedTokens.add(tok);
        }
      }
    }

    // Step 2: Substring fallback for symbol-containing terms (e.g. "c++", "=>", "arr[0]")
    // or terms with zero inverted-index hits (e.g. mid-word matches like "pasta" in "mypasta").
    const fallbackSubstrings = new Set<string>([...parsed.symbolTerms, ...zeroHitTerms]);

    if (fallbackSubstrings.size > 0) {
      const subList = Array.from(fallbackSubstrings);
      for (let docIdx = 0; docIdx < numDocs; docIdx++) {
        const doc = this.docs[docIdx];
        for (let sIdx = 0; sIdx < subList.length; sIdx++) {
          const needle = subList[sIdx];
          let matched = false;
          let bonus = 0;
          if (doc.normTitle.includes(needle)) {
            matched = true;
            bonus += 5.0;
          }
          if (doc.normProject.includes(needle)) {
            matched = true;
            bonus += 3.0;
          }
          if (!matched && doc.messages.some(m => m.normText.includes(needle))) {
            matched = true;
            bonus += 2.2;
          }
          if (matched) {
            const acc = getOrCreateAccum(docIdx);
            acc.bm25Score += bonus;
            acc.matchedTermIndices.add(parsed.terms.length + sIdx);
            acc.matchedTokens.add(needle);
            allMatchedTokens.add(needle);
          }
        }
      }
    }

    // Step 3: Explicit quoted phrase enforcement + unquoted multi-word phrase boosts.
    if (parsed.phrases.length > 0 && docAccums.size === 0) {
      for (let docIdx = 0; docIdx < numDocs; docIdx++) {
        const doc = this.docs[docIdx];
        if (
          parsed.phrases.every(
            p => doc.normTitle.includes(p) || doc.normProject.includes(p) || doc.messages.some(m => m.normText.includes(p)),
          )
        ) {
          getOrCreateAccum(docIdx).bm25Score += 4.0;
        }
      }
    }

    const scoredCandidates: Array<{ docIdx: number; score: number; matchedTokens: Set<string> }> = [];
    const activeTokenSet = parsed.terms.length > 0 ? allMatchedTokens : new Set<string>();

    for (const [docIdx, acc] of docAccums) {
      const doc = this.docs[docIdx];

      // Quoted phrases are mandatory filters.
      let phraseBonus = 0;
      if (parsed.phrases.length > 0) {
        let allPhrasesMatched = true;
        for (const phrase of parsed.phrases) {
          const inTitle = doc.normTitle.includes(phrase);
          const inProject = doc.normProject.includes(phrase);
          const inBody = doc.messages.some(m => m.normText.includes(phrase));
          if (!inTitle && !inProject && !inBody) {
            allPhrasesMatched = false;
            break;
          }
          if (inTitle) phraseBonus += 8.0;
          if (inProject) phraseBonus += 5.0;
          if (inBody) phraseBonus += 4.0;
        }
        if (!allPhrasesMatched) continue;
      }

      // Bonus when the full multi-word query appears contiguously.
      if (parsed.terms.length >= 2 && parsed.rawPhrase) {
        if (doc.normTitle.includes(parsed.rawPhrase)) phraseBonus += 6.0;
        else if (doc.normProject.includes(parsed.rawPhrase)) phraseBonus += 3.0;
        else if (doc.messages.some(m => m.normText.includes(parsed.rawPhrase))) phraseBonus += 3.0;
      }

      const coverage = totalQueryUnits > 0 ? Math.min(1, acc.matchedTermIndices.size / totalQueryUnits) : 1;
      const coverageMultiplier = totalQueryUnits > 1 ? 0.4 + 0.6 * coverage : 1.0;
      const fullMatchBonus = totalQueryUnits > 1 && coverage === 1 ? 3.0 + acc.exactTermCount * 0.5 : 0;

      const ageDays = Math.max(0, (now - doc.updatedAt) / 86400000);
      const recencyBoost = 0.15 * Math.exp(-ageDays / 30);

      const finalScore = (acc.bm25Score + phraseBonus) * coverageMultiplier + fullMatchBonus + recencyBoost;
      scoredCandidates.push({
        docIdx,
        score: finalScore,
        matchedTokens: acc.matchedTokens.size > 0 ? acc.matchedTokens : activeTokenSet,
      });
    }

    scoredCandidates.sort((a, b) => b.score - a.score || this.docs[b.docIdx].updatedAt - this.docs[a.docIdx].updatedAt);

    const topCandidates = scoredCandidates.slice(0, maxResults);
    const results: SearchConversationResult[] = topCandidates.map(({ docIdx, score, matchedTokens }) => {
      const doc = this.docs[docIdx];
      const highlightTokens = new Set<string>([...matchedTokens, ...parsed.terms]);
      const extraSubstrings = [...parsed.symbolTerms];
      for (const term of parsed.terms) {
        if (term.length >= 3 && !this.invertedIndex.has(term)) {
          extraSubstrings.push(term);
        }
      }

      const titleSegments = buildTitleSegments(doc.title, highlightTokens, parsed.phrases, extraSubstrings);
      const projectSegments = doc.projectName
        ? buildTitleSegments(doc.projectName, highlightTokens, parsed.phrases, extraSubstrings)
        : [];

      const bestMsgResult = this.pickBestMessageAndSnippet(doc, highlightTokens, parsed.phrases, extraSubstrings, parsed.terms);

      return {
        conversationId: doc.id,
        title: doc.title,
        titleSegments,
        projectId: doc.projectId,
        projectName: doc.projectName,
        projectSegments,
        updatedAt: doc.updatedAt,
        messageId: bestMsgResult.matched ? (bestMsgResult.message?.id ?? null) : null,
        displayMessageId: bestMsgResult.matched ? (bestMsgResult.message?.displayMessageId ?? null) : null,
        snippetRole: bestMsgResult.message?.role ?? null,
        snippetSegments: bestMsgResult.segments,
        isCodeMatch: bestMsgResult.isCodeMatch,
        score,
      };
    });

    return {
      results,
      totalMatches: scoredCandidates.length,
      totalConversations: numDocs,
      isRecentList: false,
    };
  }

  private pickBestMessageAndSnippet(
    doc: IndexedConversation,
    matchedTokens: Set<string>,
    phrases: string[],
    symbolTerms: string[],
    originalTerms: string[],
  ): {
    message: IndexedMessage | null;
    segments: HighlightSegment[];
    isCodeMatch: boolean;
    matched: boolean;
  } {
    if (doc.messages.length === 0) {
      return { message: null, segments: [], isCodeMatch: false, matched: false };
    }

    let bestMsg: IndexedMessage | null = null;
    let bestMsgScore = 0;

    const searchTokenList = Array.from(matchedTokens);
    const originalTermSet = new Set(originalTerms);

    for (const msg of doc.messages) {
      let score = 0;
      let distinctHits = 0;

      for (const phrase of phrases) {
        if (phrase && msg.normText.includes(phrase)) {
          score += 12;
          distinctHits++;
        }
      }

      for (const sym of symbolTerms) {
        if (sym && msg.normText.includes(sym)) {
          score += 8;
          distinctHits++;
        }
      }

      for (const tok of searchTokenList) {
        if (!tok) continue;
        const firstIdx = msg.normText.indexOf(tok);
        if (firstIdx !== -1) {
          distinctHits++;
          score += originalTermSet.has(tok) ? 10 : 7;

          // Count up to 5 additional occurrences for density preference.
          let count = 0;
          let nextIdx = msg.normText.indexOf(tok, firstIdx + tok.length);
          while (nextIdx !== -1 && count < 5) {
            count++;
            nextIdx = msg.normText.indexOf(tok, nextIdx + tok.length);
          }
          score += count * 0.6;
        }
      }

      if (distinctHits > 0) {
        score += distinctHits * 2;
      }

      if (score > bestMsgScore || (score > 0 && score === bestMsgScore && msg.timestamp > (bestMsg?.timestamp ?? 0))) {
        bestMsgScore = score;
        bestMsg = msg;
      }
    }

    // If the match came only from title/project, fall back to latest message as preview without claiming a message match.
    const chosen = bestMsg ?? doc.latestMessage;
    if (!chosen) {
      return { message: null, segments: [], isCodeMatch: false, matched: false };
    }

    const snippet = bestMsg
      ? buildHighlightedSnippet(chosen.displayText, matchedTokens, phrases, symbolTerms)
      : buildHighlightedSnippet(chosen.displayText, new Set(), [], []);

    const isCodeMatch = bestMsg ? overlapsAnyCodeRange(snippet.spans, chosen.codeRanges) : false;

    return {
      message: chosen,
      segments: snippet.segments,
      isCodeMatch,
      matched: Boolean(bestMsg),
    };
  }

  async search(rawQuery: string, maxResults: number = DEFAULT_MAX_RESULTS): Promise<SearchConversationsResponse> {
    await this.ensureIndex();
    return this.searchSync(rawQuery, maxResults);
  }
}

export const conversationSearchService = new ConversationSearchService();
