import { Component, Element, Prop, State, Watch, h } from '@stencil/core';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../services/theme.service';
import { DEFAULT_SNOWFALL_DENSITY, normalizeSnowfallDensity } from '../../utils/holiday-season';
import { computeTargetFlakeCount, createFlake, createFlakeField, renderFlakes, SnowfallSpriteAtlas, stepFlakes, type SnowFlake } from './snowfall-engine';

const FADE_OUT_MS = 680;
const MAX_FRAME_DELTA_SECONDS = 0.05;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

@Component({
  tag: 'localmind-snowfall',
  styleUrl: 'localmind-snowfall.css',
  shadow: true,
})
export class LocalMindSnowfall {
  @Element() el!: HTMLElement;

  @Prop() active: boolean = false;
  @Prop() density: number = DEFAULT_SNOWFALL_DENSITY;

  @State() shouldMountCanvas: boolean = false;
  @State() visible: boolean = false;

  private canvasEl?: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null = null;
  private atlas: SnowfallSpriteAtlas | null = null;
  private flakes: SnowFlake[] = [];
  private viewportWidth = 0;
  private viewportHeight = 0;
  private dpr = 1;
  private animationFrameId: number | null = null;
  private fadeInFrameId: number | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTimestamp = 0;
  private elapsedSeconds = 0;
  private prefersReducedMotion = false;
  private isDisconnected = false;

  private unsubscribeTheme?: () => void;
  private resizeObserver?: ResizeObserver;
  private reducedMotionMql?: MediaQueryList;

  private handleVisibilityChange = () => {
    if (this.isDisconnected || !this.active) return;
    if (typeof document !== 'undefined' && document.hidden) {
      this.stopAnimationLoop();
    } else if (!this.prefersReducedMotion) {
      this.lastTimestamp = 0;
      this.startAnimationLoop();
    }
  };

  private handleWindowResize = () => {
    this.syncCanvasSize();
  };

  private handleReducedMotionChange = (event: MediaQueryListEvent | MediaQueryList) => {
    this.prefersReducedMotion = Boolean(event.matches);
    if (!this.active || !this.shouldMountCanvas) return;
    if (this.prefersReducedMotion) {
      this.stopAnimationLoop();
      this.drawSingleFrame(false);
    } else if (typeof document === 'undefined' || !document.hidden) {
      this.lastTimestamp = 0;
      this.startAnimationLoop();
    }
  };

  private handleThemeChange = (effectiveTheme: EffectiveTheme) => {
    if (this.atlas) {
      this.atlas.rebuild(effectiveTheme);
      if (this.shouldMountCanvas && this.prefersReducedMotion) {
        this.drawSingleFrame(false);
      }
    }
  };

  componentWillLoad() {
    this.readReducedMotionPreference();
    if (this.active) {
      this.shouldMountCanvas = true;
    }
  }

  componentDidLoad() {
    this.unsubscribeTheme = themeService.subscribe(this.handleThemeChange);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.attachResizeListeners();

    if (this.active) {
      this.activateEffect();
    }
  }

  componentDidRender() {
    if (this.active && this.shouldMountCanvas && this.canvasEl && !this.ctx) {
      this.activateEffect();
    }
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.clearTimersAndLoops();
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.detachResizeListeners();
    this.detachReducedMotionListener();
    this.ctx = null;
    this.atlas = null;
    this.flakes = [];
  }

  @Watch('active')
  handleActiveChange(isActive: boolean) {
    if (this.isDisconnected) return;
    if (isActive) {
      this.clearStopTimer();
      this.shouldMountCanvas = true;
      // Wait for canvas ref if it was not mounted yet; componentDidRender will start it
      if (this.canvasEl) {
        this.activateEffect();
      }
    } else {
      this.deactivateEffect();
    }
  }

  @Watch('density')
  handleDensityChange() {
    if (this.isDisconnected || !this.shouldMountCanvas || this.viewportWidth <= 0 || this.viewportHeight <= 0) return;
    this.reconcileFlakeCount(this.viewportWidth, this.viewportHeight);
    if (this.prefersReducedMotion) {
      this.drawSingleFrame(false);
    }
  }

  private readReducedMotionPreference() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      this.prefersReducedMotion = false;
      return;
    }
    const mql = window.matchMedia(REDUCED_MOTION_QUERY);
    this.prefersReducedMotion = Boolean(mql.matches);
    this.reducedMotionMql = mql;
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', this.handleReducedMotionChange);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(this.handleReducedMotionChange);
    }
  }

  private detachReducedMotionListener() {
    if (!this.reducedMotionMql) return;
    if (typeof this.reducedMotionMql.removeEventListener === 'function') {
      this.reducedMotionMql.removeEventListener('change', this.handleReducedMotionChange);
    } else if (typeof this.reducedMotionMql.removeListener === 'function') {
      this.reducedMotionMql.removeListener(this.handleReducedMotionChange);
    }
    this.reducedMotionMql = undefined;
  }

  private attachResizeListeners() {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.syncCanvasSize());
      this.resizeObserver.observe(this.el);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleWindowResize);
    }
  }

  private detachResizeListeners() {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = undefined;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleWindowResize);
    }
  }

  private clearStopTimer() {
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  private cancelFadeInFrame() {
    if (this.fadeInFrameId !== null) {
      cancelAnimationFrame(this.fadeInFrameId);
      this.fadeInFrameId = null;
    }
  }

  private stopAnimationLoop() {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private clearTimersAndLoops() {
    this.clearStopTimer();
    this.cancelFadeInFrame();
    this.stopAnimationLoop();
  }

  private activateEffect() {
    this.clearStopTimer();
    if (!this.canvasEl) return;

    if (!this.ctx) {
      this.ctx = this.canvasEl.getContext('2d');
    }
    if (!this.ctx) return;

    const currentTheme = getActiveEffectiveTheme();
    if (!this.atlas) {
      this.atlas = new SnowfallSpriteAtlas(currentTheme);
    } else if (this.atlas.theme !== currentTheme) {
      this.atlas.rebuild(currentTheme);
    }

    this.syncCanvasSize();
    if (this.flakes.length === 0 && this.viewportWidth > 0 && this.viewportHeight > 0) {
      this.flakes = createFlakeField(this.viewportWidth, this.viewportHeight, this.density);
    }

    this.drawSingleFrame(!this.prefersReducedMotion);

    // Defer opacity toggle by one frame so CSS fade-in plays reliably on mount
    if (!this.visible) {
      this.cancelFadeInFrame();
      if (typeof requestAnimationFrame === 'function') {
        this.fadeInFrameId = requestAnimationFrame(() => {
          this.fadeInFrameId = null;
          if (!this.isDisconnected && this.active) {
            this.visible = true;
          }
        });
      } else {
        this.visible = true;
      }
    }

    if (!this.prefersReducedMotion && (typeof document === 'undefined' || !document.hidden)) {
      this.lastTimestamp = 0;
      this.startAnimationLoop();
    }
  }

  private deactivateEffect() {
    this.cancelFadeInFrame();
    this.visible = false;
    this.clearStopTimer();
    const fadeDelay = this.prefersReducedMotion ? 220 : FADE_OUT_MS;
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (this.isDisconnected || this.active) return;
      this.stopAnimationLoop();
      if (this.ctx && this.viewportWidth > 0 && this.viewportHeight > 0) {
        this.ctx.clearRect?.(0, 0, this.viewportWidth, this.viewportHeight);
      }
      this.ctx = null;
      this.canvasEl = undefined;
      this.flakes = [];
      this.shouldMountCanvas = false;
    }, fadeDelay);
  }

  private syncCanvasSize() {
    if (!this.canvasEl || !this.ctx || typeof window === 'undefined') return;

    const rect = this.el.getBoundingClientRect();
    const width = Math.max(0, Math.round(rect.width || window.innerWidth || 0));
    const height = Math.max(0, Math.round(rect.height || window.innerHeight || 0));
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const prevWidth = this.viewportWidth;
    const prevHeight = this.viewportHeight;

    this.dpr = dpr;
    this.viewportWidth = width;
    this.viewportHeight = height;

    this.canvasEl.width = Math.round(width * dpr);
    this.canvasEl.height = Math.round(height * dpr);
    this.ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
    if ('imageSmoothingEnabled' in this.ctx) {
      this.ctx.imageSmoothingEnabled = true;
    }
    if ('imageSmoothingQuality' in this.ctx) {
      this.ctx.imageSmoothingQuality = 'high';
    }

    if (this.flakes.length === 0) {
      this.flakes = createFlakeField(width, height, this.density);
    } else if (prevWidth > 0 && prevHeight > 0 && (prevWidth !== width || prevHeight !== height)) {
      const scaleX = width / prevWidth;
      const scaleY = height / prevHeight;
      for (const flake of this.flakes) {
        flake.x *= scaleX;
        flake.y *= scaleY;
      }

      this.reconcileFlakeCount(width, height);
    }

    if (this.prefersReducedMotion && this.shouldMountCanvas) {
      this.drawSingleFrame(false);
    }
  }

  private reconcileFlakeCount(width: number, height: number) {
    const targetCount = computeTargetFlakeCount(width, height, normalizeSnowfallDensity(this.density));
    if (this.flakes.length < targetCount) {
      const missing = targetCount - this.flakes.length;
      for (let i = 0; i < missing; i++) {
        this.flakes.push(createFlake(width, height, true));
      }
      this.flakes.sort((a, b) => a.layer - b.layer);
    } else if (this.flakes.length > targetCount) {
      // Trim proportionally across layers so foreground crystals are preserved
      const ratio = targetCount / this.flakes.length;
      const kept: SnowFlake[] = [];
      let accumulator = 0;
      for (let i = 0; i < this.flakes.length; i++) {
        accumulator += ratio;
        if (Math.floor(accumulator) > kept.length && kept.length < targetCount) {
          kept.push(this.flakes[i]);
        }
      }
      this.flakes = kept;
    }
  }

  private drawSingleFrame(animateTwinkle: boolean) {
    if (!this.ctx || !this.atlas || this.viewportWidth <= 0 || this.viewportHeight <= 0) return;
    renderFlakes(this.ctx, this.viewportWidth, this.viewportHeight, this.flakes, this.atlas, this.elapsedSeconds, animateTwinkle, this.dpr);
  }

  private startAnimationLoop() {
    if (this.animationFrameId !== null || typeof requestAnimationFrame !== 'function') return;
    this.animationFrameId = requestAnimationFrame(this.tick);
  }

  private tick = (timestamp: number) => {
    this.animationFrameId = null;
    if (this.isDisconnected || !this.shouldMountCanvas || this.prefersReducedMotion) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!this.ctx || !this.atlas || this.viewportWidth <= 0 || this.viewportHeight <= 0) return;

    if (this.lastTimestamp === 0) {
      this.lastTimestamp = timestamp;
    }
    const rawDt = (timestamp - this.lastTimestamp) / 1000;
    this.lastTimestamp = timestamp;
    const dt = Math.min(Math.max(rawDt, 0), MAX_FRAME_DELTA_SECONDS);

    this.elapsedSeconds += dt;
    stepFlakes(this.flakes, this.viewportWidth, this.viewportHeight, dt, this.elapsedSeconds);
    renderFlakes(this.ctx, this.viewportWidth, this.viewportHeight, this.flakes, this.atlas, this.elapsedSeconds, true, this.dpr);

    this.animationFrameId = requestAnimationFrame(this.tick);
  };

  render() {
    if (!this.shouldMountCanvas) {
      return null;
    }

    return (
      <canvas
        ref={el => {
          this.canvasEl = el;
        }}
        class={{ 'snowfall-canvas': true, visible: this.visible }}
        aria-hidden="true"
      ></canvas>
    );
  }
}
