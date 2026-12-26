import { describe, expect, it } from '@jest/globals';
import { computeDiffModel, computeInlineDiffSegments, formatUnifiedDiff, splitDiffLines } from './diff';

describe('diff utility', () => {
  it('handles identical and empty texts cleanly', () => {
    const identical = computeDiffModel('alpha\nbeta\n', 'alpha\r\nbeta\r\n');
    expect(identical.isIdentical).toBe(true);
    expect(identical.additions).toBe(0);
    expect(identical.deletions).toBe(0);
    expect(identical.hunkCount).toBe(0);
    expect(identical.unchanged).toBe(2);

    const empty = computeDiffModel('', '');
    expect(empty.isIdentical).toBe(true);
    expect(splitDiffLines('')).toEqual([]);
  });

  it('computes additions, deletions, split pairing, and inline highlights', () => {
    const before = ['const host = "localhost";', 'const port = 3000;', 'console.log(port);'].join('\n');
    const after = ['const host = "127.0.0.1";', 'const port = 5000;', 'const secure = true;', 'console.log(port);'].join('\n');

    const model = computeDiffModel(before, after);
    expect(model.isIdentical).toBe(false);
    expect(model.deletions).toBe(2);
    expect(model.additions).toBe(3);
    expect(model.hunkCount).toBe(1);

    const splitChanged = model.splitRows[0];
    expect(splitChanged.leftType).toBe('remove');
    expect(splitChanged.rightType).toBe('add');
    expect(splitChanged.leftSegments.some(seg => seg.changed && seg.text.includes('localhost'))).toBe(true);
    expect(splitChanged.rightSegments.some(seg => seg.changed && seg.text.includes('127'))).toBe(true);
  });

  it('groups distant edits into separate hunks with skipped unchanged ranges', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const afterLines = [...lines];
    afterLines[1] = 'line 2 edited';
    afterLines[18] = 'line 19 edited';

    const model = computeDiffModel(lines.join('\n'), afterLines.join('\n'), { contextLines: 2 });
    expect(model.hunkCount).toBe(2);
    expect(model.hunks[0].skippedBeforeCount).toBe(0);
    expect(model.hunks[1].skippedBeforeCount).toBeGreaterThan(0);
    expect(model.trailingUnchangedCount).toBe(0);
  });

  it('computes inline token diff segments accurately', () => {
    const inline = computeInlineDiffSegments('return foo + bar;', 'return foo * baz;');
    expect(inline.left.filter(seg => seg.changed).map(seg => seg.text).join('')).toContain('+');
    expect(inline.left.filter(seg => seg.changed).map(seg => seg.text).join('')).toContain('bar');
    expect(inline.right.filter(seg => seg.changed).map(seg => seg.text).join('')).toContain('*');
    expect(inline.right.filter(seg => seg.changed).map(seg => seg.text).join('')).toContain('baz');
  });

  it('formats a valid unified patch', () => {
    const patch = formatUnifiedDiff('one\ntwo\nthree\n', 'one\nTWO\nthree\n', {
      beforeLabel: 'a.txt',
      afterLabel: 'b.txt',
    });
    expect(patch).toContain('--- a.txt\n+++ b.txt\n');
    expect(patch).toContain('@@ -1,3 +1,3 @@');
    expect(patch).toContain('-two\n+TWO\n');
  });
});
