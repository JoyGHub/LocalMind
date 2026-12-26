import { Component, Element, Prop, Watch, h } from '@stencil/core';
import { computeSpeechBarLevels, DEFAULT_SAMPLE_RATE } from './audio-visualizer-levels';

@Component({
  tag: 'localmind-audio-visualizer',
  styleUrl: 'localmind-audio-visualizer.css',
  shadow: true,
})
export class LocalmindAudioVisualizer {
  @Element() el!: HTMLElement;

  /** The Web Audio AnalyserNode to read frequency data from. */
  @Prop() analyser!: AnalyserNode | null;

  /** Whether the visualizer is actively animating. */
  @Prop() isActive: boolean = false;

  canvasEl!: HTMLCanvasElement;
  animationFrameId!: number;
  dataArray!: Uint8Array;

  componentDidLoad() {
    if (this.analyser && this.isActive) {
      this.startAnimation();
    }
  }

  disconnectedCallback() {
    this.stopAnimation();
  }

  @Watch('isActive')
  onIsActiveChanged(newVal: boolean) {
    if (newVal && this.analyser) {
      this.startAnimation();
    } else {
      this.stopAnimation();
    }
  }

  @Watch('analyser')
  onAnalyserChanged(newVal: AnalyserNode | null) {
    if (newVal && this.isActive) {
      this.startAnimation();
    } else {
      this.stopAnimation();
    }
  }

  startAnimation() {
    // Cancel any existing loop before starting a new one
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }

    if (!this.analyser) return;

    this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.draw();
  }

  stopAnimation() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = 0;
    }
    this.clearCanvas();
  }

  clearCanvas() {
    if (!this.canvasEl) return;
    const ctx = this.canvasEl.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    }
  }

  draw() {
    if (!this.analyser || !this.canvasEl) return;

    const canvas = this.canvasEl;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Match canvas resolution to its display size using integer pixels
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);

    if (width <= 0 || height <= 0) {
      this.animationFrameId = requestAnimationFrame(() => this.draw());
      return;
    }

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    if (!this.dataArray || this.dataArray.length !== this.analyser.frequencyBinCount) {
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    }

    this.analyser.getByteFrequencyData(this.dataArray);

    ctx.clearRect(0, 0, width, height);

    const numBars = 40;
    const sampleRate = this.analyser.context?.sampleRate || DEFAULT_SAMPLE_RATE;
    const levels = computeSpeechBarLevels(this.dataArray, sampleRate, numBars);
    const isDark = typeof document !== 'undefined' && document.documentElement?.getAttribute('data-theme') === 'dark';
    const barRgb = isDark ? '178, 161, 232' : '140, 97, 255';
    const gap = 2 * dpr;
    const totalGaps = (numBars - 1) * gap;
    const barWidth = (width - totalGaps) / numBars;
    const centerY = height / 2;
    const maxBarHeight = height / 2 - 2 * dpr; // leave a small margin
    const radius = Math.min(barWidth / 2, 3 * dpr);

    for (let i = 0; i < numBars; i++) {
      const amplitude = levels[i];

      // Minimum bar height so bars are visible even when silent
      const barHeight = Math.max(2 * dpr, amplitude * maxBarHeight);

      const x = i * (barWidth + gap);
      const topY = centerY - barHeight;
      const bottomY = centerY + barHeight;
      const fullBarHeight = bottomY - topY;

      // Set color with opacity based on amplitude
      const opacity = 0.3 + amplitude * 0.7;
      ctx.fillStyle = `rgba(${barRgb}, ${opacity})`;

      // Draw a rounded rectangle centered vertically
      if (fullBarHeight < radius * 2) {
        // If the bar is too short for rounding, draw a simple rect
        ctx.beginPath();
        ctx.rect(x, topY, barWidth, fullBarHeight);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(x + radius, topY);
        ctx.lineTo(x + barWidth - radius, topY);
        ctx.arcTo(x + barWidth, topY, x + barWidth, topY + radius, radius);
        ctx.lineTo(x + barWidth, bottomY - radius);
        ctx.arcTo(x + barWidth, bottomY, x + barWidth - radius, bottomY, radius);
        ctx.lineTo(x + radius, bottomY);
        ctx.arcTo(x, bottomY, x, bottomY - radius, radius);
        ctx.lineTo(x, topY + radius);
        ctx.arcTo(x, topY, x + radius, topY, radius);
        ctx.closePath();
        ctx.fill();
      }
    }

    this.animationFrameId = requestAnimationFrame(() => this.draw());
  }

  render() {
    return <canvas ref={el => (this.canvasEl = el as HTMLCanvasElement)} class="visualizer-canvas"></canvas>;
  }
}
