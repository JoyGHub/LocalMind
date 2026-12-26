import { describe, expect, it } from '@jest/globals';
import { computeSpeechBarLevels } from './audio-visualizer-levels';

describe('computeSpeechBarLevels', () => {
  it('returns zeros when frequency data is empty or silent', () => {
    expect(computeSpeechBarLevels(new Uint8Array(0), 48000, 40)).toEqual(new Array(40).fill(0));
    expect(computeSpeechBarLevels(new Uint8Array(512), 48000, 40)).toEqual(new Array(40).fill(0));
    expect(computeSpeechBarLevels(new Uint8Array(512), 48000, 0)).toEqual([]);
  });

  it('animates bars broadly and symmetrically across speech frequencies (85 Hz - 4.5 kHz)', () => {
    // fftSize = 1024 at 48 kHz -> 512 bins, 46.875 Hz per bin
    const bins = new Uint8Array(512);
    // Populate typical speech range (bins 2..90 ~ 94 Hz .. 4.2 kHz), leaving ultrasonic bins silent
    for (let i = 2; i <= 90; i++) {
      bins[i] = 180;
    }

    const levels = computeSpeechBarLevels(bins, 48000, 40);
    expect(levels).toHaveLength(40);

    // Every bar should be noticeably active, not just the first few on the left
    const activeBars = levels.filter(level => level > 0.5);
    expect(activeBars.length).toBeGreaterThanOrEqual(36);

    // Mirror symmetry across the center
    for (let i = 0; i < 20; i++) {
      expect(levels[i]).toBeCloseTo(levels[39 - i], 6);
    }
  });

  it('interpolates smoothly when given a lower-resolution fftSize=256 analyser', () => {
    const bins = new Uint8Array(128);
    // Populate bins 1..24 (~188 Hz .. 4.5 kHz at 48 kHz)
    for (let i = 1; i <= 24; i++) {
      bins[i] = 160;
    }

    const levels = computeSpeechBarLevels(bins, 48000, 40);
    expect(levels.every(level => level > 0.4)).toBe(true);
    expect(levels[0]).toBeGreaterThan(levels[19]); // gentle high-band tilt compensation
  });
});
