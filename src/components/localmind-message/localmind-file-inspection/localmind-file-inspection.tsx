import { Component, h, Prop } from '@stencil/core';
import type { Message } from '../../../types/interfaces';
import { formatBytes } from '../../../utils/utils';

interface InspectRow {
  label: string;
  value: string;
  code?: boolean;
}

interface InspectListItem {
  primary: string;
  secondary?: string;
  indent?: number;
}

interface InspectListSection {
  title: string;
  items: InspectListItem[];
  truncated?: boolean;
}

interface InspectPreview {
  title: string;
  text: string;
}

interface ParsedInspectionPayload {
  status?: string;
  kind?: string;
  fileName?: string;
  originalName?: string;
  extension?: string;
  sizeBytes?: number;
  summary?: string;
  details?: Record<string, unknown>;
  message?: string;
  error?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

function formatBitrate(bps: number): string {
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2).replace(/\.?0+$/, '')} Mbps`;
  if (bps >= 1_000) return `${Math.round(bps / 1_000)} kbps`;
  return `${bps} bps`;
}

function formatSampleRate(hz: number): string {
  if (hz >= 1000) return `${(hz / 1000).toFixed(1).replace(/\.0$/, '')} kHz`;
  return `${hz} Hz`;
}

function formatDurationSeconds(seconds: number): string {
  const safe = Math.max(0, seconds);
  const totalSec = Math.floor(safe);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = safe - hrs * 3600 - mins * 60;
  const secsStr = secs.toFixed(1).padStart(4, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${secsStr}`;
  }
  return `${String(mins).padStart(2, '0')}:${secsStr}`;
}

function formatDelimiter(delim: string): string {
  if (delim === '\t') return 'TAB';
  if (delim === ',') return 'Comma (,)';
  if (delim === ';') return 'Semicolon (;)';
  if (delim === '|') return 'Pipe (|)';
  return JSON.stringify(delim);
}

function formatCamelLabel(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function formatScalarValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? formatNumber(value) : undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    const scalars = value.map(item => formatScalarValue(item)).filter((v): v is string => Boolean(v));
    return scalars.length > 0 ? scalars.join(', ') : undefined;
  }
  return undefined;
}

function parseInspectionPayload(message?: Message): ParsedInspectionPayload | null {
  if (!message || message.role !== 'tool' || typeof message.content !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(message.content);
    return parsed && typeof parsed === 'object' ? (parsed as ParsedInspectionPayload) : null;
  } catch {
    return null;
  }
}

function formatVideoStream(stream: Record<string, unknown>): string {
  const parts: string[] = [];
  const width = asFiniteNumber(stream.width);
  const height = asFiniteNumber(stream.height);
  if (width && height) parts.push(`${width} × ${height}`);
  const fps = asFiniteNumber(stream.fps);
  if (fps) parts.push(`${fps} fps`);
  const codec = asNonEmptyString(stream.codec);
  if (codec) parts.push(codec);
  const pixFmt = asNonEmptyString(stream.pixelFormat);
  if (pixFmt) parts.push(pixFmt);
  const frames = asFiniteNumber(stream.frameCount);
  if (frames) parts.push(`${formatNumber(frames)} frames`);
  return parts.join(' · ') || 'Video stream';
}

function formatAudioStream(stream: Record<string, unknown>): string {
  const parts: string[] = [];
  const codec = asNonEmptyString(stream.codec);
  if (codec) parts.push(codec);
  const sampleRate = asFiniteNumber(stream.sampleRate);
  if (sampleRate) parts.push(formatSampleRate(sampleRate));
  const layout = asNonEmptyString(stream.layout);
  const channels = asFiniteNumber(stream.channels);
  if (layout && channels) {
    parts.push(`${layout} (${channels} ch)`);
  } else if (layout) {
    parts.push(layout);
  } else if (channels) {
    parts.push(`${channels} ch`);
  }
  const bitrate = asFiniteNumber(stream.bitrate);
  if (bitrate) parts.push(formatBitrate(bitrate));
  const lang = asNonEmptyString(stream.language);
  if (lang) parts.push(lang);
  const title = asNonEmptyString(stream.title);
  if (title) parts.push(title);
  return parts.join(' · ') || 'Audio stream';
}

function formatSubtitleStream(stream: Record<string, unknown>): string {
  const parts: string[] = [];
  const lang = asNonEmptyString(stream.language);
  if (lang) parts.push(lang);
  const title = asNonEmptyString(stream.title);
  if (title) parts.push(title);
  const codec = asNonEmptyString(stream.codec);
  if (codec) parts.push(codec);
  if (stream.isTextSubtitle === true) parts.push('text');
  return parts.join(' · ') || 'Subtitle track';
}

function pushMetadataEntries(meta: Record<string, unknown> | null, rows: InspectRow[]) {
  if (!meta) return;
  for (const [key, value] of Object.entries(meta)) {
    const formatted = formatScalarValue(value);
    if (formatted) {
      rows.push({ label: formatCamelLabel(key), value: formatted });
    }
  }
}

function buildInspectionSections(payload: ParsedInspectionPayload): {
  rows: InspectRow[];
  lists: InspectListSection[];
  preview?: InspectPreview;
} {
  const rows: InspectRow[] = [];
  const lists: InspectListSection[] = [];
  let preview: InspectPreview | undefined;

  const kind = (payload.kind || '').toLowerCase();
  const ext = asNonEmptyString(payload.extension);
  const details = asRecord(payload.details) ?? {};

  const typeLabel = ext ? `${ext.toUpperCase()}${kind && kind !== ext.toLowerCase() ? ` (${kind.replace(/_/g, ' ')})` : ''}` : kind;
  if (typeLabel) {
    rows.push({ label: 'Type', value: typeLabel });
  }
  const sizeBytes = asFiniteNumber(payload.sizeBytes);
  if (sizeBytes !== undefined) {
    rows.push({ label: 'Size', value: formatBytes(sizeBytes) });
  }

  if (kind === 'video' || kind === 'audio') {
    const formattedDuration = asNonEmptyString(details.formattedDuration);
    const durationSec = asFiniteNumber(details.durationSeconds);
    if (formattedDuration) {
      rows.push({ label: 'Duration', value: formattedDuration });
    } else if (durationSec !== undefined) {
      rows.push({ label: 'Duration', value: formatDurationSeconds(durationSec) });
    }

    const containerFormat = asNonEmptyString(details.containerFormat);
    if (containerFormat) rows.push({ label: 'Container', value: containerFormat });

    const bitRate = asFiniteNumber(details.bitRate);
    if (bitRate !== undefined && bitRate > 0) rows.push({ label: 'Bitrate', value: formatBitrate(bitRate) });

    const videoStreams = asArray(details.videoStreams).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
    if (videoStreams.length === 1) {
      rows.push({ label: 'Video', value: formatVideoStream(videoStreams[0]) });
    } else if (videoStreams.length > 1) {
      lists.push({
        title: `Video streams (${videoStreams.length})`,
        items: videoStreams.map((stream, i) => ({ primary: `Track ${i + 1}`, secondary: formatVideoStream(stream) })),
      });
    }

    const audioStreams = asArray(details.audioStreams).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
    if (audioStreams.length === 1) {
      rows.push({ label: 'Audio', value: formatAudioStream(audioStreams[0]) });
    } else if (audioStreams.length > 1) {
      lists.push({
        title: `Audio streams (${audioStreams.length})`,
        items: audioStreams.map((stream, i) => ({ primary: `Track ${i + 1}`, secondary: formatAudioStream(stream) })),
      });
    } else if (details.hasAudio === false) {
      rows.push({ label: 'Audio', value: 'None' });
    }

    const subtitleStreams = asArray(details.subtitleStreams).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
    if (subtitleStreams.length === 1) {
      rows.push({ label: 'Subtitles', value: formatSubtitleStream(subtitleStreams[0]) });
    } else if (subtitleStreams.length > 1) {
      lists.push({
        title: `Subtitles (${subtitleStreams.length})`,
        items: subtitleStreams.map((stream, i) => ({ primary: `Track ${i + 1}`, secondary: formatSubtitleStream(stream) })),
      });
    } else if (details.hasEmbeddedSubtitles === false) {
      rows.push({ label: 'Subtitles', value: 'None' });
    }

    const chapters = asArray(details.chapters).map(asRecord).filter((c): c is Record<string, unknown> => Boolean(c));
    if (chapters.length > 0) {
      lists.push({
        title: `Chapters (${chapters.length})`,
        items: chapters.map((ch, i) => {
          const start = asFiniteNumber(ch.startSeconds);
          const end = asFiniteNumber(ch.endSeconds);
          const range = start !== undefined && end !== undefined ? `${formatDurationSeconds(start)} – ${formatDurationSeconds(end)}` : undefined;
          return {
            primary: asNonEmptyString(ch.title) || `Chapter ${i + 1}`,
            secondary: range,
          };
        }),
      });
    }

    const tags = asRecord(details.tags);
    if (tags && Object.keys(tags).length > 0) {
      lists.push({
        title: 'Metadata tags',
        items: Object.entries(tags)
          .map(([k, v]) => ({ primary: k, secondary: formatScalarValue(v) }))
          .filter(item => Boolean(item.secondary)),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'image') {
    const width = asFiniteNumber(details.width);
    const height = asFiniteNumber(details.height);
    const orientedW = asFiniteNumber(details.orientedWidth);
    const orientedH = asFiniteNumber(details.orientedHeight);
    if (width && height) {
      const dimText = orientedW && orientedH ? `${width} × ${height} (oriented ${orientedW} × ${orientedH})` : `${width} × ${height}`;
      rows.push({ label: 'Dimensions', value: dimText });
    }
    const mode = asNonEmptyString(details.mode);
    if (mode) {
      rows.push({ label: 'Color mode', value: details.hasAlpha ? `${mode} (with alpha)` : mode });
    }
    if (details.isAnimated) {
      const frames = asFiniteNumber(details.frameCount);
      rows.push({ label: 'Animation', value: frames ? `${formatNumber(frames)} frames` : 'Animated' });
    }
    const dpi = asArray(details.dpi);
    if (dpi.length === 2 && asFiniteNumber(dpi[0]) && asFiniteNumber(dpi[1])) {
      rows.push({ label: 'DPI', value: `${dpi[0]} × ${dpi[1]}` });
    }
    const gps = asRecord(details.gps);
    if (gps && asFiniteNumber(gps.latitude) !== undefined && asFiniteNumber(gps.longitude) !== undefined) {
      const alt = asFiniteNumber(gps.altitudeMeters);
      rows.push({
        label: 'GPS',
        value: `${gps.latitude}, ${gps.longitude}${alt !== undefined ? ` (${alt} m)` : ''}`,
      });
    }
    const exif = asRecord(details.exif);
    if (exif && Object.keys(exif).length > 0) {
      lists.push({
        title: `EXIF (${Object.keys(exif).length})`,
        items: Object.entries(exif)
          .map(([k, v]) => ({ primary: k, secondary: formatScalarValue(v) }))
          .filter(item => Boolean(item.secondary)),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'pdf') {
    const pageCount = asFiniteNumber(details.pageCount);
    if (pageCount !== undefined) rows.push({ label: 'Pages', value: formatNumber(pageCount) });
    if (details.encrypted) {
      rows.push({ label: 'Encrypted', value: details.needsPassword ? 'Yes (password required)' : 'Yes' });
    }
    if (details.likelyScanned) {
      rows.push({ label: 'Text layer', value: 'Likely scanned / image-based (OCR recommended)' });
    } else {
      const textless = asArray(details.textlessPages);
      const sampled = asFiniteNumber(details.sampledPages);
      if (textless.length > 0 && sampled) {
        rows.push({ label: 'Textless pages', value: `${textless.length} of ${sampled} sampled` });
      }
    }
    const imgs = asFiniteNumber(details.totalImagesInSample);
    if (imgs && imgs > 0) rows.push({ label: 'Embedded images', value: `${formatNumber(imgs)} (in sampled pages)` });
    if (details.hasFormFields) rows.push({ label: 'Form fields', value: 'Yes' });

    const dims = asArray(details.pageDimensions).map(asRecord).filter((d): d is Record<string, unknown> => Boolean(d));
    if (dims.length > 0) {
      const primary = dims[0];
      const w = asFiniteNumber(primary.widthPt);
      const h = asFiniteNumber(primary.heightPt);
      const orient = asNonEmptyString(primary.orientation);
      if (w && h) {
        rows.push({ label: 'Page size', value: `${w} × ${h} pt${orient ? ` (${orient})` : ''}` });
      }
    }

    pushMetadataEntries(asRecord(details.metadata), rows);

    const toc = asArray(details.tableOfContents).map(asRecord).filter((t): t is Record<string, unknown> => Boolean(t));
    if (toc.length > 0) {
      lists.push({
        title: `Outline (${toc.length})`,
        items: toc.map(item => ({
          primary: asNonEmptyString(item.title) || 'Untitled',
          secondary: asFiniteNumber(item.page) !== undefined ? `p. ${item.page}` : undefined,
          indent: Math.max(0, (asFiniteNumber(item.level) ?? 1) - 1),
        })),
      });
    }

    const firstPreview = asNonEmptyString(details.firstPagePreview);
    if (firstPreview) {
      preview = { title: 'First page preview', text: firstPreview };
    }
    return { rows, lists, preview };
  }

  if (kind === 'tabular_text') {
    const rowCount = asFiniteNumber(details.rowCount);
    if (rowCount !== undefined) {
      rows.push({ label: 'Rows', value: `${formatNumber(rowCount)}${details.rowCountIsApproximate ? '+' : ''}` });
    }
    const colCount = asFiniteNumber(details.columnCount);
    if (colCount !== undefined) rows.push({ label: 'Columns', value: formatNumber(colCount) });
    const delim = typeof details.delimiter === 'string' && details.delimiter ? details.delimiter : undefined;
    if (delim) rows.push({ label: 'Delimiter', value: formatDelimiter(delim) });
    if (typeof details.hasHeader === 'boolean') rows.push({ label: 'Header row', value: details.hasHeader ? 'Yes' : 'No' });
    const encoding = asNonEmptyString(details.encoding);
    const lineEndings = asNonEmptyString(details.lineEndings);
    if (encoding) rows.push({ label: 'Encoding', value: lineEndings && lineEndings !== 'none' ? `${encoding} (${lineEndings})` : encoding });

    const columns = asArray(details.columns).map(asRecord).filter((c): c is Record<string, unknown> => Boolean(c));
    if (columns.length > 0) {
      lists.push({
        title: `Columns (${columns.length}${details.columnsTruncated ? '+' : ''})`,
        items: columns.map(col => {
          const metaBits: string[] = [];
          const inferred = asNonEmptyString(col.inferredType);
          if (inferred) metaBits.push(inferred);
          if (col.min !== undefined && col.max !== undefined) metaBits.push(`${col.min}..${col.max}`);
          const nulls = asFiniteNumber(col.nullCount);
          if (nulls && nulls > 0) metaBits.push(`${formatNumber(nulls)} null`);
          return {
            primary: asNonEmptyString(col.name) || 'column',
            secondary: metaBits.join(' · ') || undefined,
          };
        }),
        truncated: Boolean(details.columnsTruncated),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'spreadsheet') {
    const sheetCount = asFiniteNumber(details.sheetCount);
    if (sheetCount !== undefined) rows.push({ label: 'Sheets', value: formatNumber(sheetCount) });
    if (typeof details.hasFormulas === 'boolean') rows.push({ label: 'Formulas', value: details.hasFormulas ? 'Yes' : 'None detected' });
    const sheets = asArray(details.sheets).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
    if (sheets.length > 0) {
      lists.push({
        title: 'Worksheets',
        items: sheets.map(sheet => {
          const r = asFiniteNumber(sheet.rowCount) ?? 0;
          const c = asFiniteNumber(sheet.columnCount) ?? 0;
          const headers = asArray(sheet.headers).map(asNonEmptyString).filter((h): h is string => Boolean(h));
          const headerSummary = headers.length > 0 ? ` · ${headers.slice(0, 6).join(', ')}${headers.length > 6 ? ', …' : ''}` : '';
          return {
            primary: asNonEmptyString(sheet.name) || 'Sheet',
            secondary: `${formatNumber(r)} rows × ${formatNumber(c)} cols${headerSummary}`,
          };
        }),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'parquet') {
    const rowCount = asFiniteNumber(details.rowCount);
    const colCount = asFiniteNumber(details.columnCount);
    if (rowCount !== undefined) rows.push({ label: 'Rows', value: formatNumber(rowCount) });
    if (colCount !== undefined) rows.push({ label: 'Columns', value: formatNumber(colCount) });
    const columns = asArray(details.columns).map(asRecord).filter((c): c is Record<string, unknown> => Boolean(c));
    if (columns.length > 0) {
      lists.push({
        title: `Schema (${columns.length})`,
        items: columns.map(col => ({
          primary: asNonEmptyString(col.name) || 'column',
          secondary: asNonEmptyString(col.type),
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'sqlite') {
    const tableCount = asFiniteNumber(details.tableCount);
    if (tableCount !== undefined) rows.push({ label: 'Tables / views', value: formatNumber(tableCount) });
    const tables = asArray(details.tables).map(asRecord).filter((t): t is Record<string, unknown> => Boolean(t));
    if (tables.length > 0) {
      lists.push({
        title: 'Schema',
        items: tables.map(table => {
          const bits: string[] = [];
          const tblType = asNonEmptyString(table.type);
          if (tblType && tblType !== 'table') bits.push(tblType);
          const count = asFiniteNumber(table.rowCount);
          if (count !== undefined) bits.push(`${formatNumber(count)} rows`);
          const cols = asArray(table.columns).map(asRecord).filter((c): c is Record<string, unknown> => Boolean(c));
          if (cols.length > 0) bits.push(`${cols.length} cols`);
          return {
            primary: asNonEmptyString(table.name) || 'table',
            secondary: bits.join(' · ') || undefined,
          };
        }),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'json' || kind === 'yaml' || kind === 'toml' || kind === 'jsonl') {
    if (details.valid === false) {
      rows.push({ label: 'Status', value: `Invalid (${asNonEmptyString(details.error) || 'parse error'})` });
    }
    const encoding = asNonEmptyString(details.encoding);
    if (encoding) rows.push({ label: 'Encoding', value: encoding });
    const rootType = asNonEmptyString(details.rootType);
    if (rootType) rows.push({ label: 'Root type', value: rootType });
    const recordCount = asFiniteNumber(details.recordCount);
    if (recordCount !== undefined) rows.push({ label: 'Records', value: formatNumber(recordCount) });
    const itemCount = asFiniteNumber(details.itemCount);
    if (itemCount !== undefined) rows.push({ label: 'Items', value: formatNumber(itemCount) });
    const keyCount = asFiniteNumber(details.keyCount);
    if (keyCount !== undefined) rows.push({ label: 'Top-level keys', value: formatNumber(keyCount) });
    const maxDepth = asFiniteNumber(details.maxDepth);
    if (maxDepth !== undefined) rows.push({ label: 'Max depth', value: formatNumber(maxDepth) });

    const keys = asArray(details.keys).map(asRecord).filter((k): k is Record<string, unknown> => Boolean(k));
    if (keys.length > 0) {
      lists.push({
        title: `Keys (${keys.length}${details.keysTruncated ? '+' : ''})`,
        items: keys.map(k => ({ primary: asNonEmptyString(k.key) || '', secondary: asNonEmptyString(k.type) })),
        truncated: Boolean(details.keysTruncated),
      });
    }
    const objSchema = asArray(details.objectSchema).map(asRecord).filter((k): k is Record<string, unknown> => Boolean(k));
    if (objSchema.length > 0) {
      lists.push({
        title: 'Object fields',
        items: objSchema.map(k => ({
          primary: asNonEmptyString(k.key) || '',
          secondary: formatScalarValue(k.types),
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'xml') {
    if (details.valid === false) {
      rows.push({ label: 'Status', value: `Invalid (${asNonEmptyString(details.error) || 'parse error'})` });
    }
    const rootTag = asNonEmptyString(details.rootTag);
    if (rootTag) rows.push({ label: 'Root element', value: `<${rootTag}>`, code: true });
    const elCount = asFiniteNumber(details.elementCount);
    if (elCount !== undefined) rows.push({ label: 'Elements', value: formatNumber(elCount) });
    const maxDepth = asFiniteNumber(details.maxDepth);
    if (maxDepth !== undefined) rows.push({ label: 'Max depth', value: formatNumber(maxDepth) });
    const viewBox = asNonEmptyString(details.viewBox);
    if (viewBox) rows.push({ label: 'viewBox', value: viewBox, code: true });
    const topTags = asRecord(details.topTags);
    if (topTags && Object.keys(topTags).length > 0) {
      lists.push({
        title: 'Top elements',
        items: Object.entries(topTags).map(([tag, count]) => ({
          primary: `<${tag}>`,
          secondary: formatScalarValue(count),
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'html') {
    const title = asNonEmptyString(details.title);
    if (title) rows.push({ label: 'Title', value: title });
    const desc = asNonEmptyString(details.description);
    if (desc) rows.push({ label: 'Description', value: desc });
    const lineCount = asFiniteNumber(details.lineCount);
    if (lineCount !== undefined) rows.push({ label: 'Lines', value: formatNumber(lineCount) });
    const tables = asFiniteNumber(details.tableCount);
    const links = asFiniteNumber(details.linkCount);
    if (tables !== undefined) rows.push({ label: 'Tables', value: formatNumber(tables) });
    if (links !== undefined) rows.push({ label: 'Links', value: formatNumber(links) });
    const headings = asArray(details.headings).map(asRecord).filter((hd): hd is Record<string, unknown> => Boolean(hd));
    if (headings.length > 0) {
      lists.push({
        title: `Headings (${headings.length})`,
        items: headings.map(hd => ({
          primary: asNonEmptyString(hd.title) || '',
          indent: Math.max(0, (asFiniteNumber(hd.level) ?? 1) - 1),
        })),
      });
    }
    const textPreview = asNonEmptyString(details.preview);
    if (textPreview) preview = { title: 'Preview', text: textPreview };
    return { rows, lists, preview };
  }

  if (kind === 'docx' || kind === 'odt' || kind === 'rtf') {
    pushMetadataEntries(asRecord(details.metadata), rows);
    const paragraphs = asFiniteNumber(details.paragraphCount);
    if (paragraphs !== undefined) rows.push({ label: 'Paragraphs', value: formatNumber(paragraphs) });
    const blocks = asFiniteNumber(details.blockCount);
    if (blocks !== undefined) rows.push({ label: 'Blocks', value: formatNumber(blocks) });
    const lines = asFiniteNumber(details.lineCount);
    if (lines !== undefined) rows.push({ label: 'Lines', value: formatNumber(lines) });
    const words = asFiniteNumber(details.wordCount);
    if (words !== undefined) rows.push({ label: 'Words', value: formatNumber(words) });
    const tables = asFiniteNumber(details.tableCount);
    if (tables !== undefined && tables > 0) rows.push({ label: 'Tables', value: formatNumber(tables) });
    const images = asFiniteNumber(details.imageCount);
    if (images !== undefined && images > 0) rows.push({ label: 'Images', value: formatNumber(images) });
    const comments = asFiniteNumber(details.commentCount);
    if (comments !== undefined && comments > 0) rows.push({ label: 'Comments', value: formatNumber(comments) });

    const headings = asArray(details.headings).map(asRecord).filter((hd): hd is Record<string, unknown> => Boolean(hd));
    if (headings.length > 0) {
      lists.push({
        title: `Headings (${headings.length})`,
        items: headings.map(hd => ({
          primary: asNonEmptyString(hd.title) || '',
          indent: Math.max(0, (asFiniteNumber(hd.level) ?? 1) - 1),
        })),
      });
    }
    const textPreview = asNonEmptyString(details.preview);
    if (textPreview) preview = { title: 'Preview', text: textPreview };
    return { rows, lists, preview };
  }

  if (kind === 'pptx' || kind === 'odp') {
    const slides = asFiniteNumber(details.slideCount);
    const notes = asFiniteNumber(details.notesCount);
    if (slides !== undefined) rows.push({ label: 'Slides', value: formatNumber(slides) });
    if (notes !== undefined) rows.push({ label: 'Speaker notes', value: `${formatNumber(notes)} slide(s)` });
    const outline = asArray(details.outline).map(asRecord).filter((o): o is Record<string, unknown> => Boolean(o));
    if (outline.length > 0) {
      lists.push({
        title: 'Slides',
        items: outline.map(item => ({
          primary: `Slide ${item.slide ?? ''}: ${asNonEmptyString(item.title) || '(untitled)'}`,
          secondary: item.hasNotes ? 'notes' : undefined,
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'epub') {
    pushMetadataEntries(asRecord(details.metadata), rows);
    const chapterCount = asFiniteNumber(details.chapterCount);
    const totalWords = asFiniteNumber(details.totalWords);
    if (chapterCount !== undefined) rows.push({ label: 'Chapters', value: formatNumber(chapterCount) });
    if (totalWords !== undefined) rows.push({ label: 'Words', value: `~${formatNumber(totalWords)}` });
    const chapters = asArray(details.chapters).map(asRecord).filter((c): c is Record<string, unknown> => Boolean(c));
    if (chapters.length > 0) {
      lists.push({
        title: 'Chapters',
        items: chapters.map(ch => ({
          primary: asNonEmptyString(ch.title) || `Chapter ${ch.chapter ?? ''}`,
          secondary: asFiniteNumber(ch.wordCount) !== undefined ? `${formatNumber(ch.wordCount as number)} words` : undefined,
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'eml' || kind === 'mbox') {
    const messageCount = asFiniteNumber(details.messageCount);
    if (messageCount !== undefined) rows.push({ label: 'Messages', value: formatNumber(messageCount) });
    const messages = asArray(details.messages).map(asRecord).filter((m): m is Record<string, unknown> => Boolean(m));
    if (messages.length > 0) {
      lists.push({
        title: 'Messages',
        items: messages.map(m => ({
          primary: asNonEmptyString(m.subject) || '(no subject)',
          secondary: [asNonEmptyString(m.from), asNonEmptyString(m.date)].filter(Boolean).join(' · ') || undefined,
        })),
      });
    }
    const textPreview = asNonEmptyString(details.preview);
    if (textPreview) preview = { title: 'Preview', text: textPreview };
    return { rows, lists, preview };
  }

  if (kind === 'ipynb') {
    const cellCount = asFiniteNumber(details.cellCount);
    if (cellCount !== undefined) rows.push({ label: 'Cells', value: formatNumber(cellCount) });
    const cellTypes = asRecord(details.cellTypes);
    if (cellTypes && Object.keys(cellTypes).length > 0) {
      const breakdown = Object.entries(cellTypes)
        .map(([t, c]) => `${t}: ${c}`)
        .join(', ');
      rows.push({ label: 'Cell types', value: breakdown });
    }
    const headings = asArray(details.headings).map(asRecord).filter((hd): hd is Record<string, unknown> => Boolean(hd));
    if (headings.length > 0) {
      lists.push({
        title: `Headings (${headings.length})`,
        items: headings.map(hd => ({
          primary: asNonEmptyString(hd.title) || '',
          secondary: asFiniteNumber(hd.cell) !== undefined ? `cell ${hd.cell}` : undefined,
          indent: Math.max(0, (asFiniteNumber(hd.level) ?? 1) - 1),
        })),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'archive') {
    const entryCount = asFiniteNumber(details.entryCount);
    if (entryCount !== undefined) rows.push({ label: 'Entries', value: formatNumber(entryCount) });
    const totalUncompressed = asFiniteNumber(details.totalUncompressedBytes);
    if (totalUncompressed !== undefined) rows.push({ label: 'Uncompressed', value: formatBytes(totalUncompressed) });
    const decompressed = asFiniteNumber(details.decompressedBytes);
    if (decompressed !== undefined) {
      rows.push({
        label: 'Decompressed',
        value: `${formatBytes(decompressed)}${details.decompressedSizeCapped ? '+' : ''}`,
      });
    }
    if (details.suspiciousCompressionRatio) {
      rows.push({ label: 'Warning', value: 'High compression ratio detected' });
    }
    const entries = asArray(details.entries).map(asRecord).filter((e): e is Record<string, unknown> => Boolean(e));
    if (entries.length > 0) {
      lists.push({
        title: `Contents (${entries.length}${details.entriesTruncated ? '+' : ''})`,
        items: entries.map(entry => ({
          primary: asNonEmptyString(entry.path) || '',
          secondary: entry.isDir ? 'dir' : asFiniteNumber(entry.sizeBytes) !== undefined ? formatBytes(entry.sizeBytes as number) : undefined,
        })),
        truncated: Boolean(details.entriesTruncated),
      });
    }
    return { rows, lists, preview };
  }

  if (kind === 'env' || kind === 'ini' || kind === 'markdown' || kind === 'log' || kind === 'code' || kind === 'text') {
    const lineCount = asFiniteNumber(details.lineCount);
    if (lineCount !== undefined) rows.push({ label: 'Lines', value: formatNumber(lineCount) });
    const wordCount = asFiniteNumber(details.wordCount);
    if (wordCount !== undefined && kind !== 'env' && kind !== 'ini') rows.push({ label: 'Words', value: formatNumber(wordCount) });
    const encoding = asNonEmptyString(details.encoding);
    const lineEndings = asNonEmptyString(details.lineEndings);
    if (encoding) rows.push({ label: 'Encoding', value: lineEndings && lineEndings !== 'none' ? `${encoding} (${lineEndings})` : encoding });

    if (kind === 'env') {
      const varCount = asFiniteNumber(details.variableCount);
      if (varCount !== undefined) rows.push({ label: 'Variables', value: `${formatNumber(varCount)} (values redacted)` });
      const varNames = asArray(details.variableNames).map(asNonEmptyString).filter((v): v is string => Boolean(v));
      if (varNames.length > 0) {
        lists.push({
          title: 'Variable names',
          items: varNames.map(name => ({ primary: name })),
        });
      }
    }

    if (kind === 'ini') {
      rows.push({ label: 'Values', value: 'Redacted' });
      const sections = asArray(details.sections).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
      if (sections.length > 0) {
        lists.push({
          title: 'Sections',
          items: sections.map(sec => ({
            primary: asNonEmptyString(sec.name) || '(root)',
            secondary: asFiniteNumber(sec.keyCount) !== undefined ? `${sec.keyCount} key(s)` : undefined,
          })),
        });
      }
    }

    if (kind === 'log') {
      const severities = asRecord(details.severityCounts);
      if (severities && Object.keys(severities).length > 0) {
        rows.push({
          label: 'Severities',
          value: Object.entries(severities)
            .map(([lvl, count]) => `${lvl}: ${count}`)
            .join(', '),
        });
      }
      const firstTs = asNonEmptyString(details.firstTimestamp);
      const lastTs = asNonEmptyString(details.lastTimestamp);
      if (firstTs && lastTs) {
        rows.push({ label: 'Time range', value: `${firstTs} → ${lastTs}` });
      }
    }

    if (kind === 'code') {
      const symbols = asArray(details.symbols).map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s));
      if (symbols.length > 0) {
        lists.push({
          title: `Symbols (${symbols.length})`,
          items: symbols.map(sym => ({
            primary: `${asNonEmptyString(sym.kind) ? `${sym.kind} ` : ''}${asNonEmptyString(sym.name) || ''}`.trim(),
            secondary: asFiniteNumber(sym.line) !== undefined ? `L${sym.line}` : undefined,
          })),
        });
      }
    }

    if (kind === 'markdown') {
      const codeBlocks = asRecord(details.codeBlocks);
      if (codeBlocks && Object.keys(codeBlocks).length > 0) {
        rows.push({
          label: 'Code blocks',
          value: Object.entries(codeBlocks)
            .map(([lang, count]) => `${lang} (${count})`)
            .join(', '),
        });
      }
      const headings = asArray(details.headings).map(asRecord).filter((hd): hd is Record<string, unknown> => Boolean(hd));
      if (headings.length > 0) {
        lists.push({
          title: `Headings (${headings.length})`,
          items: headings.map(hd => ({
            primary: asNonEmptyString(hd.title) || '',
            indent: Math.max(0, (asFiniteNumber(hd.level) ?? 1) - 1),
          })),
        });
      }
    }

    const textPreview = asNonEmptyString(details.preview);
    if (textPreview) preview = { title: 'Preview', text: textPreview };
    return { rows, lists, preview };
  }

  // Generic fallback for any future/unrecognized file kind
  for (const [key, value] of Object.entries(details)) {
    const formatted = formatScalarValue(value);
    if (formatted) {
      rows.push({ label: formatCamelLabel(key), value: formatted });
    }
  }

  return { rows, lists, preview };
}

@Component({
  tag: 'localmind-file-inspection',
  styleUrl: 'localmind-file-inspection.css',
  shadow: true,
})
export class LocalMindFileInspection {
  @Prop() resultMessage?: Message;

  render() {
    const payload = parseInspectionPayload(this.resultMessage);
    if (!payload) return null;

    if (payload.status === 'error' || payload.error) {
      const errorText = asNonEmptyString(payload.error) || asNonEmptyString(payload.message) || 'Failed to inspect file.';
      return (
        <div class="inspection-card is-error" role="status">
          <p class="inspection-error">{errorText}</p>
        </div>
      );
    }

    const summary = asNonEmptyString(payload.summary);
    const { rows, lists, preview } = buildInspectionSections(payload);

    if (!summary && rows.length === 0 && lists.length === 0 && !preview) {
      return null;
    }

    return (
      <div class="inspection-card">
        {summary && <p class="inspection-summary">{summary}</p>}

        {rows.length > 0 && (
          <dl class="inspection-grid">
            {rows.map((row, idx) => (
              <div class="inspection-row" key={`${row.label}-${idx}`}>
                <dt class="inspection-label">{row.label}</dt>
                <dd class={{ 'inspection-value': true, 'is-code': Boolean(row.code) }}>{row.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {lists.map((section, sectionIdx) => (
          <div class="inspection-section" key={`${section.title}-${sectionIdx}`}>
            <div class="inspection-section-title">{section.title}</div>
            <ul class="inspection-list">
              {section.items.map((item, itemIdx) => (
                <li
                  class="inspection-list-item"
                  key={`${item.primary}-${itemIdx}`}
                  style={item.indent ? { paddingLeft: `${Math.min(item.indent, 4) * 12}px` } : undefined}
                >
                  <span class="inspection-list-primary">{item.primary}</span>
                  {item.secondary && <span class="inspection-list-secondary">{item.secondary}</span>}
                </li>
              ))}
            </ul>
            {section.truncated && <div class="inspection-truncated">Showing first {section.items.length} entries</div>}
          </div>
        ))}

        {preview && (
          <div class="inspection-section">
            <div class="inspection-section-title">{preview.title}</div>
            <pre class="inspection-preview">{preview.text}</pre>
          </div>
        )}
      </div>
    );
  }
}
