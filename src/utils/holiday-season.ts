import type { SnowfallMode } from '../types/interfaces';

export const SNOWFALL_MODES: ReadonlyArray<SnowfallMode> = ['seasonal', 'always', 'off'];
export const DEFAULT_SNOWFALL_MODE: SnowfallMode = 'seasonal';
export const DEFAULT_SNOWFALL_DENSITY = 100;
export const MIN_SNOWFALL_DENSITY = 25;
export const MAX_SNOWFALL_DENSITY = 250;
export const SNOWFALL_DENSITY_STEP = 5;

export function normalizeSnowfallMode(value: unknown): SnowfallMode {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'always' || normalized === 'off' || normalized === 'seasonal') {
      return normalized;
    }
  }
  return DEFAULT_SNOWFALL_MODE;
}

export function normalizeSnowfallDensity(value: unknown): number {
  const numeric = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
    return DEFAULT_SNOWFALL_DENSITY;
  }
  return Math.min(MAX_SNOWFALL_DENSITY, Math.max(MIN_SNOWFALL_DENSITY, Math.round(numeric)));
}

/**
 * Returns true during the holiday season: December 1 through January 6 (inclusive), in local time.
 */
export function isHolidaySeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return month === 11 || (month === 0 && day >= 1 && day <= 6);
}

export function isSnowfallActive(mode: SnowfallMode | undefined, date: Date = new Date()): boolean {
  const normalized = normalizeSnowfallMode(mode);
  if (normalized === 'always') return true;
  if (normalized === 'off') return false;
  return isHolidaySeason(date);
}
