const SPEECH_MIN_FREQ_HZ = 85;
const SPEECH_MAX_FREQ_HZ = 4500;
const NOISE_FLOOR = 0.06;
const HIGH_BAND_TILT = 0.45;
export const DEFAULT_SAMPLE_RATE = 48000;

/**
 * Maps linear FFT magnitude bins onto mirrored logarithmic speech-frequency bands
 * so human voice energy (~85 Hz-4.5 kHz) animates evenly across all visualizer bars.
 */
export function computeSpeechBarLevels(data: Uint8Array, sampleRate: number, numBars: number): number[] {
  if (numBars <= 0) return [];
  if (data.length === 0) return Array.from({ length: numBars }, () => 0);

  const effectiveSampleRate = sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const nyquist = effectiveSampleRate / 2;
  const binHz = nyquist / data.length;
  const minBinIndex = data.length > 1 ? 1 : 0; // skip DC bin when possible
  const maxBinIndex = data.length - 1;
  const maxFreq = Math.min(SPEECH_MAX_FREQ_HZ, nyquist);
  const useLogScale = maxFreq > SPEECH_MIN_FREQ_HZ && binHz > 0;
  const bandCount = Math.ceil(numBars / 2);
  const bandLevels: number[] = new Array(bandCount);

  for (let b = 0; b < bandCount; b++) {
    let lowBin: number;
    let highBin: number;

    if (useLogScale) {
      const fLow = SPEECH_MIN_FREQ_HZ * Math.pow(maxFreq / SPEECH_MIN_FREQ_HZ, b / bandCount);
      const fHigh = SPEECH_MIN_FREQ_HZ * Math.pow(maxFreq / SPEECH_MIN_FREQ_HZ, (b + 1) / bandCount);
      lowBin = Math.min(maxBinIndex, Math.max(minBinIndex, fLow / binHz));
      highBin = Math.min(maxBinIndex, Math.max(lowBin, fHigh / binHz));
    } else {
      lowBin = minBinIndex + (b / bandCount) * (maxBinIndex - minBinIndex);
      highBin = minBinIndex + ((b + 1) / bandCount) * (maxBinIndex - minBinIndex);
    }

    let raw: number;
    if (highBin - lowBin < 1) {
      const centerBin = (lowBin + highBin) / 2;
      const i0 = Math.floor(centerBin);
      const i1 = Math.min(maxBinIndex, i0 + 1);
      const frac = centerBin - i0;
      raw = (data[i0] * (1 - frac) + data[i1] * frac) / 255;
    } else {
      const start = Math.floor(lowBin);
      const end = Math.min(maxBinIndex, Math.max(start, Math.floor(highBin)));
      let sum = 0;
      let peak = 0;
      for (let k = start; k <= end; k++) {
        const value = data[k];
        sum += value;
        if (value > peak) peak = value;
      }
      const avg = sum / (end - start + 1);
      raw = (peak * 0.65 + avg * 0.35) / 255;
    }

    const gated = Math.max(0, (raw - NOISE_FLOOR) / (1 - NOISE_FLOOR));
    const position = bandCount > 1 ? b / (bandCount - 1) : 0;
    const tilt = 1 + position * HIGH_BAND_TILT;
    bandLevels[b] = Math.min(1, gated * tilt);
  }

  const center = (numBars - 1) / 2;
  return Array.from({ length: numBars }, (_, i) => {
    const bandIndex = Math.min(bandCount - 1, Math.floor(Math.abs(i - center)));
    return bandLevels[bandIndex];
  });
}
