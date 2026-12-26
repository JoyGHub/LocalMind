import { describe, expect, it } from '@jest/globals';
import { formatWorkDuration } from './duration-format';

describe('formatWorkDuration', () => {
  it('clamps sub-second and zero durations to 1s', () => {
    expect(formatWorkDuration(0)).toBe('1s');
    expect(formatWorkDuration(400)).toBe('1s');
    expect(formatWorkDuration(-500)).toBe('1s');
  });

  it('formats seconds, minutes, and hours cleanly', () => {
    expect(formatWorkDuration(18_200)).toBe('18s');
    expect(formatWorkDuration(59_400)).toBe('59s');
    expect(formatWorkDuration(59_600)).toBe('1m');
    expect(formatWorkDuration(60_000)).toBe('1m');
    expect(formatWorkDuration(80_000)).toBe('1m 20s');
    expect(formatWorkDuration(3_600_000)).toBe('1h');
    expect(formatWorkDuration(4_800_000)).toBe('1h 20m');
  });
});
