import { describe, expect, it } from '@jest/globals';
import { isHolidaySeason, isSnowfallActive, normalizeSnowfallDensity, normalizeSnowfallMode } from './holiday-season';

describe('holiday-season', () => {
  it('detects Dec 1 through Jan 6 inclusive as the holiday season', () => {
    expect(isHolidaySeason(new Date(2026, 10, 30, 23, 59))).toBe(false); // Nov 30
    expect(isHolidaySeason(new Date(2026, 11, 1, 0, 0))).toBe(true); // Dec 1
    expect(isHolidaySeason(new Date(2026, 11, 25, 12, 0))).toBe(true); // Dec 25
    expect(isHolidaySeason(new Date(2026, 11, 31, 23, 59))).toBe(true); // Dec 31
    expect(isHolidaySeason(new Date(2027, 0, 1, 0, 0))).toBe(true); // Jan 1
    expect(isHolidaySeason(new Date(2027, 0, 6, 23, 59))).toBe(true); // Jan 6
    expect(isHolidaySeason(new Date(2027, 0, 7, 0, 0))).toBe(false); // Jan 7
    expect(isHolidaySeason(new Date(2026, 6, 15, 12, 0))).toBe(false); // Jul 15
  });

  it('normalizes unknown snowfall modes to seasonal', () => {
    expect(normalizeSnowfallMode('seasonal')).toBe('seasonal');
    expect(normalizeSnowfallMode('ALWAYS')).toBe('always');
    expect(normalizeSnowfallMode(' off ')).toBe('off');
    expect(normalizeSnowfallMode('invalid')).toBe('seasonal');
    expect(normalizeSnowfallMode(undefined)).toBe('seasonal');
  });

  it('normalizes snowfall density within bounds', () => {
    expect(normalizeSnowfallDensity(100)).toBe(100);
    expect(normalizeSnowfallDensity('135')).toBe(135);
    expect(normalizeSnowfallDensity(10)).toBe(25);
    expect(normalizeSnowfallDensity(400)).toBe(250);
    expect(normalizeSnowfallDensity(112.6)).toBe(113);
    expect(normalizeSnowfallDensity('bad')).toBe(100);
    expect(normalizeSnowfallDensity(undefined)).toBe(100);
  });

  it('evaluates active state according to mode and date', () => {
    const inSeason = new Date(2026, 11, 25);
    const outOfSeason = new Date(2026, 6, 15);

    expect(isSnowfallActive('seasonal', inSeason)).toBe(true);
    expect(isSnowfallActive('seasonal', outOfSeason)).toBe(false);
    expect(isSnowfallActive('always', inSeason)).toBe(true);
    expect(isSnowfallActive('always', outOfSeason)).toBe(true);
    expect(isSnowfallActive('off', inSeason)).toBe(false);
    expect(isSnowfallActive('off', outOfSeason)).toBe(false);
  });
});
