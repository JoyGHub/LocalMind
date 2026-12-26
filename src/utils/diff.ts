export type DiffLineType = 'context' | 'add' | 'remove';

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface UnifiedDiffRow {
  type: DiffLineType;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
  segments: DiffSegment[];
}

export interface SplitDiffRow {
  leftLineNumber: number | null;
  rightLineNumber: number | null;
  leftType: 'context' | 'remove' | 'empty';
  rightType: 'context' | 'add' | 'empty';
  leftText: string;
  rightText: string;
  leftSegments: DiffSegment[];
  rightSegments: DiffSegment[];
}

export interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  unifiedRows: UnifiedDiffRow[];
  splitRows: SplitDiffRow[];
  skippedBeforeCount: number;
  skippedBeforeUnified: UnifiedDiffRow[];
  skippedBeforeSplit: SplitDiffRow[];
}

export interface DiffModel {
  additions: number;
  deletions: number;
  unchanged: number;
  hunkCount: number;
  isIdentical: boolean;
  unifiedRows: UnifiedDiffRow[];
  splitRows: SplitDiffRow[];
  hunks: DiffHunk[];
  trailingUnchangedCount: number;
  trailingUnchangedUnified: UnifiedDiffRow[];
  trailingUnchangedSplit: SplitDiffRow[];
}

interface RawEditOp {
  type: DiffLineType;
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

const MAX_MYERS_EDIT_DISTANCE = 1500;
const MAX_INLINE_TOKENS = 320;
const INLINE_TOKEN_RE = /\s+|[A-Za-z0-9_]+|[^A-Za-z0-9_\s]/g;

export function normalizeDiffText(value: string): string {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function splitDiffLines(value: string): string[] {
  const normalized = normalizeDiffText(value);
  if (normalized === '') return [];
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function myersDiffMiddle(a: string[], b: string[]): Array<{ type: DiffLineType; text: string }> {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map(text => ({ type: 'add', text }));
  if (m === 0) return a.map(text => ({ type: 'remove', text }));

  const maxD = Math.min(n + m, MAX_MYERS_EDIT_DISTANCE);
  const offset = maxD;
  let v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;

      if (x >= n && y >= m) {
        const ops: Array<{ type: DiffLineType; text: string }> = [];
        let curX = n;
        let curY = m;

        for (let step = d; step > 0; step--) {
          const prevV = trace[step];
          const curK = curX - curY;
          let prevK: number;
          if (curK === -step || (curK !== step && prevV[offset + curK - 1] < prevV[offset + curK + 1])) {
            prevK = curK + 1;
          } else {
            prevK = curK - 1;
          }
          const prevX = prevV[offset + prevK];
          const prevY = prevX - prevK;

          while (curX > prevX && curY > prevY) {
            curX--;
            curY--;
            ops.push({ type: 'context', text: a[curX] });
          }

          if (curX === prevX) {
            curY--;
            ops.push({ type: 'add', text: b[curY] });
          } else {
            curX--;
            ops.push({ type: 'remove', text: a[curX] });
          }
        }

        while (curX > 0 && curY > 0) {
          curX--;
          curY--;
          ops.push({ type: 'context', text: a[curX] });
        }

        ops.reverse();
        return ops;
      }
    }
  }

  // Fallback for huge completely-divergent sections so UI remains instant.
  return [
    ...a.map(text => ({ type: 'remove' as const, text })),
    ...b.map(text => ({ type: 'add' as const, text })),
  ];
}

function diffLineArrays(beforeLines: string[], afterLines: string[]): RawEditOp[] {
  let prefixLen = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefixLen < minLen && beforeLines[prefixLen] === afterLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < beforeLines.length - prefixLen &&
    suffixLen < afterLines.length - prefixLen &&
    beforeLines[beforeLines.length - 1 - suffixLen] === afterLines[afterLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const middleA = beforeLines.slice(prefixLen, beforeLines.length - suffixLen);
  const middleB = afterLines.slice(prefixLen, afterLines.length - suffixLen);
  const middleOps = myersDiffMiddle(middleA, middleB);

  const ops: RawEditOp[] = [];
  let oldLine = 1;
  let newLine = 1;

  for (let i = 0; i < prefixLen; i++) {
    ops.push({
      type: 'context',
      text: beforeLines[i],
      oldLineNumber: oldLine++,
      newLineNumber: newLine++,
    });
  }

  for (const op of middleOps) {
    if (op.type === 'context') {
      ops.push({ type: 'context', text: op.text, oldLineNumber: oldLine++, newLineNumber: newLine++ });
    } else if (op.type === 'remove') {
      ops.push({ type: 'remove', text: op.text, oldLineNumber: oldLine++, newLineNumber: null });
    } else {
      ops.push({ type: 'add', text: op.text, oldLineNumber: null, newLineNumber: newLine++ });
    }
  }

  for (let i = beforeLines.length - suffixLen; i < beforeLines.length; i++) {
    ops.push({
      type: 'context',
      text: beforeLines[i],
      oldLineNumber: oldLine++,
      newLineNumber: newLine++,
    });
  }

  return ops;
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export function computeInlineDiffSegments(
  beforeLine: string,
  afterLine: string,
): { left: DiffSegment[]; right: DiffSegment[] } {
  if (beforeLine === afterLine) {
    return {
      left: beforeLine ? [{ text: beforeLine, changed: false }] : [],
      right: afterLine ? [{ text: afterLine, changed: false }] : [],
    };
  }

  const leftTokens = beforeLine.match(INLINE_TOKEN_RE) ?? [];
  const rightTokens = afterLine.match(INLINE_TOKEN_RE) ?? [];
  if (leftTokens.length === 0 || rightTokens.length === 0 || leftTokens.length > MAX_INLINE_TOKENS || rightTokens.length > MAX_INLINE_TOKENS) {
    return {
      left: beforeLine ? [{ text: beforeLine, changed: true }] : [],
      right: afterLine ? [{ text: afterLine, changed: true }] : [],
    };
  }

  const n = leftTokens.length;
  const m = rightTokens.length;
  const cols = m + 1;
  const dp = new Uint16Array((n + 1) * cols);

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (leftTokens[i] === rightTokens[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * cols + j];
        const right = dp[i * cols + (j + 1)];
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  const leftOut: DiffSegment[] = [];
  const rightOut: DiffSegment[] = [];
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (leftTokens[i] === rightTokens[j]) {
      leftOut.push({ text: leftTokens[i], changed: false });
      rightOut.push({ text: rightTokens[j], changed: false });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      leftOut.push({ text: leftTokens[i], changed: true });
      i++;
    } else {
      rightOut.push({ text: rightTokens[j], changed: true });
      j++;
    }
  }
  while (i < n) {
    leftOut.push({ text: leftTokens[i++], changed: true });
  }
  while (j < m) {
    rightOut.push({ text: rightTokens[j++], changed: true });
  }

  return {
    left: mergeSegments(leftOut),
    right: mergeSegments(rightOut),
  };
}

function buildRowsFromOps(ops: RawEditOp[]): { unifiedRows: UnifiedDiffRow[]; splitRows: SplitDiffRow[] } {
  const unifiedRows: UnifiedDiffRow[] = [];
  const splitRows: SplitDiffRow[] = [];

  let idx = 0;
  while (idx < ops.length) {
    const op = ops[idx];
    if (op.type === 'context') {
      const segments: DiffSegment[] = op.text ? [{ text: op.text, changed: false }] : [];
      unifiedRows.push({
        type: 'context',
        oldLineNumber: op.oldLineNumber,
        newLineNumber: op.newLineNumber,
        text: op.text,
        segments,
      });
      splitRows.push({
        leftLineNumber: op.oldLineNumber,
        rightLineNumber: op.newLineNumber,
        leftType: 'context',
        rightType: 'context',
        leftText: op.text,
        rightText: op.text,
        leftSegments: segments,
        rightSegments: segments,
      });
      idx++;
      continue;
    }

    const removes: RawEditOp[] = [];
    const adds: RawEditOp[] = [];
    while (idx < ops.length && ops[idx].type !== 'context') {
      if (ops[idx].type === 'remove') removes.push(ops[idx]);
      else adds.push(ops[idx]);
      idx++;
    }

    const pairCount = Math.min(removes.length, adds.length);
    const removeSegments: DiffSegment[][] = removes.map(item => (item.text ? [{ text: item.text, changed: false }] : []));
    const addSegments: DiffSegment[][] = adds.map(item => (item.text ? [{ text: item.text, changed: false }] : []));

    for (let p = 0; p < pairCount; p++) {
      const inline = computeInlineDiffSegments(removes[p].text, adds[p].text);
      removeSegments[p] = inline.left;
      addSegments[p] = inline.right;
    }

    for (let r = 0; r < removes.length; r++) {
      unifiedRows.push({
        type: 'remove',
        oldLineNumber: removes[r].oldLineNumber,
        newLineNumber: null,
        text: removes[r].text,
        segments: removeSegments[r],
      });
    }
    for (let a = 0; a < adds.length; a++) {
      unifiedRows.push({
        type: 'add',
        oldLineNumber: null,
        newLineNumber: adds[a].newLineNumber,
        text: adds[a].text,
        segments: addSegments[a],
      });
    }

    const maxRows = Math.max(removes.length, adds.length);
    for (let rowIdx = 0; rowIdx < maxRows; rowIdx++) {
      const rem = removes[rowIdx];
      const add = adds[rowIdx];
      splitRows.push({
        leftLineNumber: rem ? rem.oldLineNumber : null,
        rightLineNumber: add ? add.newLineNumber : null,
        leftType: rem ? 'remove' : 'empty',
        rightType: add ? 'add' : 'empty',
        leftText: rem ? rem.text : '',
        rightText: add ? add.text : '',
        leftSegments: rem ? removeSegments[rowIdx] : [],
        rightSegments: add ? addSegments[rowIdx] : [],
      });
    }
  }

  return { unifiedRows, splitRows };
}

function computeHunkRange(ops: RawEditOp[]): { oldStart: number; oldCount: number; newStart: number; newCount: number } {
  const oldLines = ops.filter(op => op.oldLineNumber !== null);
  const newLines = ops.filter(op => op.newLineNumber !== null);
  const oldCount = oldLines.length;
  const newCount = newLines.length;
  const oldStart = oldCount > 0 ? oldLines[0].oldLineNumber! : 0;
  const newStart = newCount > 0 ? newLines[0].newLineNumber! : 0;
  return { oldStart, oldCount, newStart, newCount };
}

export function computeDiffModel(
  before: string,
  after: string,
  options?: { contextLines?: number },
): DiffModel {
  const contextLines = Math.max(0, Math.floor(options?.contextLines ?? 3));
  const beforeLines = splitDiffLines(before);
  const afterLines = splitDiffLines(after);
  const ops = diffLineArrays(beforeLines, afterLines);

  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  for (const op of ops) {
    if (op.type === 'add') additions++;
    else if (op.type === 'remove') deletions++;
    else unchanged++;
  }

  const isIdentical = additions === 0 && deletions === 0;
  const { unifiedRows, splitRows } = buildRowsFromOps(ops);

  const changeIndices: number[] = [];
  ops.forEach((op, index) => {
    if (op.type !== 'context') changeIndices.push(index);
  });

  if (changeIndices.length === 0) {
    return {
      additions: 0,
      deletions: 0,
      unchanged,
      hunkCount: 0,
      isIdentical: true,
      unifiedRows,
      splitRows,
      hunks: [],
      trailingUnchangedCount: 0,
      trailingUnchangedUnified: [],
      trailingUnchangedSplit: [],
    };
  }

  // Group changed indices into hunk spans [start, end] (inclusive) with contextLines padding.
  const spans: Array<{ start: number; end: number }> = [];
  for (const changeIdx of changeIndices) {
    const start = Math.max(0, changeIdx - contextLines);
    const end = Math.min(ops.length - 1, changeIdx + contextLines);
    const lastSpan = spans[spans.length - 1];
    if (lastSpan && start <= lastSpan.end + 1) {
      lastSpan.end = Math.max(lastSpan.end, end);
    } else {
      spans.push({ start, end });
    }
  }

  const hunks: DiffHunk[] = [];
  let cursor = 0;
  spans.forEach((span, hunkIndex) => {
    const skippedOps = ops.slice(cursor, span.start);
    const skippedRows = buildRowsFromOps(skippedOps);
    const hunkOps = ops.slice(span.start, span.end + 1);
    const hunkRows = buildRowsFromOps(hunkOps);
    const { oldStart, oldCount, newStart, newCount } = computeHunkRange(hunkOps);
    const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;

    hunks.push({
      id: `hunk-${hunkIndex}`,
      header,
      oldStart,
      oldCount,
      newStart,
      newCount,
      unifiedRows: hunkRows.unifiedRows,
      splitRows: hunkRows.splitRows,
      skippedBeforeCount: skippedOps.length,
      skippedBeforeUnified: skippedRows.unifiedRows,
      skippedBeforeSplit: skippedRows.splitRows,
    });
    cursor = span.end + 1;
  });

  const trailingOps = ops.slice(cursor);
  const trailingRows = buildRowsFromOps(trailingOps);

  return {
    additions,
    deletions,
    unchanged,
    hunkCount: hunks.length,
    isIdentical,
    unifiedRows,
    splitRows,
    hunks,
    trailingUnchangedCount: trailingOps.length,
    trailingUnchangedUnified: trailingRows.unifiedRows,
    trailingUnchangedSplit: trailingRows.splitRows,
  };
}

export function formatUnifiedDiff(
  before: string,
  after: string,
  options?: { beforeLabel?: string; afterLabel?: string; contextLines?: number },
): string {
  const beforeLabel = options?.beforeLabel?.trim() || 'Original';
  const afterLabel = options?.afterLabel?.trim() || 'Modified';
  const model = computeDiffModel(before, after, { contextLines: options?.contextLines ?? 3 });

  const lines: string[] = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  for (const hunk of model.hunks) {
    lines.push(hunk.header);
    for (const row of hunk.unifiedRows) {
      const prefix = row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' ';
      lines.push(`${prefix}${row.text}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
