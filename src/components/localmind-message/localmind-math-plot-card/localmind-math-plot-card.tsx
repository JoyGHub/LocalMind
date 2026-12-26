import { Component, Element, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import katex from 'katex';
import type { MathColormapName, MathPlotAttachment, MathPlotType } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { computeNiceScale, getSeriesColor } from '../../../utils/chart-stats';
import {
  exportCanvasElementAsPng,
  exportSvgElementAsPng,
  exportSvgElementAsSvg,
} from '../../../utils/chart-svg';
import {
  compileSafeMathExpression,
  computeAutoYRange,
  evaluateReal,
  formatMathCoord,
  numericDerivative,
  sampleExplicit1D,
  sampleImplicit2D,
  sampleParametric2D,
  samplePolar2D,
  sampleVectorField2D,
  type SampledPoint2D,
} from '../../../utils/math-eval';
import {
  buildParametricMesh3D,
  buildSurfaceMesh3D,
  hitTestMesh3D,
  renderMesh3DToCanvas,
  type Camera3D,
  type Mesh3DData,
  type ProjectedQuadHit,
  type Vec3,
} from '../../../utils/math-3d-renderer';

function renderMathMl(tex: string): string {
  try {
    return katex.renderToString(tex, {
      output: 'mathml',
      throwOnError: false,
      trust: false,
      displayMode: false,
    });
  } catch {
    return '';
  }
}

function getPlotTypeLabel(plotType: MathPlotType): string {
  switch (plotType) {
    case '2d_explicit':
      return '2D Function';
    case '2d_parametric':
      return '2D Parametric';
    case '2d_polar':
      return 'Polar Plot';
    case '2d_implicit':
      return 'Implicit Curve';
    case '2d_vector_field':
      return 'Vector Field';
    case '3d_surface':
      return '3D Surface';
    case '3d_parametric':
      return '3D Parametric';
    default:
      return 'Math Plot';
  }
}

const COLORMAPS: MathColormapName[] = ['viridis', 'coolwarm', 'plasma', 'accent'];

const DEFAULT_CAMERA: Camera3D = { azimuth: -0.68, elevation: 0.48, zoom: 1.0 };

@Component({
  tag: 'localmind-math-plot-card',
  styleUrl: 'localmind-math-plot-card.css',
  shadow: true,
})
export class LocalMindMathPlotCard {
  @Element() el!: HTMLElement;
  @Prop() plot!: MathPlotAttachment;
  @Prop() fullscreen: boolean = false;

  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();
  @State() stageWidth: number = 680;
  @State() hiddenExprIds: Set<string> = new Set();
  @State() viewXRange: [number, number] = [-10, 10];
  @State() viewYRange: [number, number] = [-6, 6];
  @State() showDerivatives: boolean = false;
  @State() showKeyPoints: boolean = true;
  @State() showAnalysis: boolean = false;
  @State() paramValues: Record<string, number> = {};

  // 2D hover & pan state
  @State() hover2D: { x: number; y: number; sx: number; sy: number; values: Array<{ label: string; color: string; y: number; dy?: number }> } | null = null;
  @State() isDragging2D: boolean = false;

  // 3D state
  @State() camera: Camera3D = { ...DEFAULT_CAMERA };
  @State() colormap: MathColormapName = 'viridis';
  @State() wireframe: boolean = true;
  @State() showContours: boolean = true;
  @State() autoSpin: boolean = false;
  @State() isDragging3D: boolean = false;
  @State() hover3D: Vec3 | null = null;

  @Event({ bubbles: true, composed: true }) fullscreenMathPlotRequested!: EventEmitter<{ plot: MathPlotAttachment }>;
  @Event() closeFullscreen!: EventEmitter<void>;

  private svgEl?: SVGSVGElement;
  private canvasEl?: HTMLCanvasElement;
  private stageEl?: HTMLDivElement;
  private resizeObserver?: ResizeObserver;
  private unsubscribeTheme?: () => void;
  private isDisconnected = false;

  // Drag tracking
  private drag2DStart?: { clientX: number; clientY: number; xRange: [number, number]; yRange: [number, number] };
  private drag3DStart?: { clientX: number; clientY: number; azimuth: number; elevation: number };
  private spinFrameId: number | null = null;
  private lastSpinTime = 0;

  // Cached 3D mesh & hit regions
  private cachedMeshKey = '';
  private cachedMesh: Mesh3DData | null = null;
  private lastHitRegions: ProjectedQuadHit[] = [];

  componentWillLoad() {
    this.isDisconnected = false;
    this.syncFromPlot();
  }

  componentDidLoad() {
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
      }
    });
    this.observeStageSize();
    if (this.is3D) {
      this.draw3DCanvas();
    }
  }

  componentDidRender() {
    if (this.is3D) {
      this.draw3DCanvas();
    }
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.stopSpinLoop();
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
  }

  @Watch('plot')
  handlePlotChange(next: MathPlotAttachment | undefined, prev: MathPlotAttachment | undefined) {
    if (!next) return;
    if (!prev || next.id !== prev.id) {
      this.stopSpinLoop();
      this.cachedMeshKey = '';
      this.cachedMesh = null;
      this.syncFromPlot();
    }
  }

  private get is3D(): boolean {
    return this.plot?.plotType === '3d_surface' || this.plot?.plotType === '3d_parametric';
  }

  private syncFromPlot() {
    if (!this.plot) return;
    this.hiddenExprIds = new Set();
    this.showDerivatives = Boolean(this.plot.showDerivatives);
    this.showKeyPoints = this.plot.showKeyPoints !== false;
    this.showAnalysis = false;
    this.hover2D = null;
    this.hover3D = null;
    this.autoSpin = false;

    const initialParams: Record<string, number> = {};
    for (const p of this.plot.parameters ?? []) {
      initialParams[p.name] = p.value;
    }
    this.paramValues = initialParams;

    this.colormap = this.plot.colormap ?? 'viridis';
    this.wireframe = this.plot.wireframe !== false;
    this.showContours = this.plot.showContours !== false && this.plot.plotType === '3d_surface';
    this.camera = this.plot.camera ? { ...this.plot.camera } : { ...DEFAULT_CAMERA };

    this.reset2DViewport();
  }

  private reset2DViewport() {
    if (!this.plot) return;
    const xRange: [number, number] = [...this.plot.xRange];
    let yRange: [number, number];

    if (this.plot.yRange) {
      yRange = [...this.plot.yRange];
    } else if (this.plot.plotType === '2d_explicit') {
      const segsList = this.sample2DExplicitForRange(xRange);
      yRange = computeAutoYRange(segsList);
    } else if (this.plot.plotType === '2d_parametric' || this.plot.plotType === '2d_polar') {
      const bounds = this.computeParametricOrPolarBounds();
      this.viewXRange = bounds.xRange;
      this.viewYRange = bounds.yRange;
      return;
    } else {
      yRange = [-5, 5];
    }

    this.viewXRange = xRange;
    this.viewYRange = yRange;
  }

  private computeParametricOrPolarBounds(): { xRange: [number, number]; yRange: [number, number] } {
    const paramNames = Object.keys(this.paramValues);
    const tRange = this.plot.tRange ?? [0, 2 * Math.PI];
    const xs: number[] = [];
    const ys: number[] = [];

    for (const expr of this.plot.expressions) {
      if (this.plot.plotType === '2d_polar' && expr.expr) {
        try {
          const compiled = compileSafeMathExpression(expr.expr, ['theta', 't', ...paramNames]);
          const segs = samplePolar2D(
            t => evaluateReal(compiled.compiled, { ...this.paramValues, theta: t, t }),
            tRange[0],
            tRange[1],
            360,
          );
          segs.forEach(seg => seg.forEach(p => { xs.push(p.x); ys.push(p.y); }));
        } catch {
          // Ignore
        }
      } else if (this.plot.plotType === '2d_parametric' && expr.xExpr && expr.yExpr) {
        try {
          const cx = compileSafeMathExpression(expr.xExpr, ['t', ...paramNames]);
          const cy = compileSafeMathExpression(expr.yExpr, ['t', ...paramNames]);
          const segs = sampleParametric2D(
            t => evaluateReal(cx.compiled, { ...this.paramValues, t }),
            t => evaluateReal(cy.compiled, { ...this.paramValues, t }),
            tRange[0],
            tRange[1],
            360,
          );
          segs.forEach(seg => seg.forEach(p => { xs.push(p.x); ys.push(p.y); }));
        } catch {
          // Ignore
        }
      }
    }

    if (xs.length === 0 || ys.length === 0) {
      return { xRange: [...this.plot.xRange], yRange: this.plot.yRange ? [...this.plot.yRange] : [-5, 5] };
    }

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const padX = Math.max(0.5, (maxX - minX) * 0.14);
    const padY = Math.max(0.5, (maxY - minY) * 0.14);
    return {
      xRange: [minX - padX, maxX + padX],
      yRange: [minY - padY, maxY + padY],
    };
  }

  private sample2DExplicitForRange(xRange: [number, number]): SampledPoint2D[][][] {
    const paramNames = Object.keys(this.paramValues);
    const results: SampledPoint2D[][][] = [];
    for (const expr of this.plot.expressions) {
      if (!expr.expr) continue;
      try {
        const compiled = compileSafeMathExpression(expr.expr, ['x', ...paramNames]);
        const fn = (x: number) => evaluateReal(compiled.compiled, { ...this.paramValues, x });
        results.push(sampleExplicit1D(fn, xRange[0], xRange[1], this.plot.yRange, 400));
      } catch {
        results.push([]);
      }
    }
    return results;
  }

  private observeStageSize() {
    if (!this.stageEl || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver?.disconnect();
    const updateWidth = () => {
      if (!this.stageEl || this.isDisconnected) return;
      const w = Math.round(this.stageEl.clientWidth);
      if (w > 180 && Math.abs(w - this.stageWidth) >= 4) {
        this.stageWidth = w;
      }
    };
    updateWidth();
    this.resizeObserver = new ResizeObserver(updateWidth);
    this.resizeObserver.observe(this.stageEl);
  }

  private getViewportHeight(): number {
    if (this.fullscreen) return 520;
    return this.is3D ? 400 : 350;
  }

  private toggleExprVisibility = (id: string) => {
    const next = new Set(this.hiddenExprIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.hiddenExprIds = next;
    this.cachedMeshKey = '';
  };

  private handleParamInput = (name: string, event: Event) => {
    const input = event.target as HTMLInputElement;
    const val = Number(input.value);
    if (!Number.isFinite(val)) return;
    this.paramValues = { ...this.paramValues, [name]: val };
    this.cachedMeshKey = '';
  };

  private handleResetParams = () => {
    const reset: Record<string, number> = {};
    for (const p of this.plot.parameters ?? []) {
      reset[p.name] = p.value;
    }
    this.paramValues = reset;
    this.cachedMeshKey = '';
  };

  // ---------------------------------------------------------------------------
  // 2D Pan / Zoom / Hover Handlers
  // ---------------------------------------------------------------------------

  private zoom2D(factor: number, centerFracX = 0.5, centerFracY = 0.5) {
    const [x0, x1] = this.viewXRange;
    const [y0, y1] = this.viewYRange;
    const cx = x0 + (x1 - x0) * centerFracX;
    const cy = y0 + (y1 - y0) * (1 - centerFracY);
    const nextW = Math.max(1e-4, Math.min(1e6, (x1 - x0) * factor));
    const nextH = Math.max(1e-4, Math.min(1e6, (y1 - y0) * factor));
    this.viewXRange = [cx - nextW * centerFracX, cx + nextW * (1 - centerFracX)];
    this.viewYRange = [cy - nextH * (1 - centerFracY), cy + nextH * centerFracY];
  }

  private handle2DWheel = (event: WheelEvent) => {
    event.preventDefault();
    const rect = this.svgEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const fracX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const fracY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const factor = event.deltaY < 0 ? 0.85 : 1.18;
    this.zoom2D(factor, fracX, fracY);
  };

  private handle2DPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.isDragging2D = true;
    this.drag2DStart = {
      clientX: event.clientX,
      clientY: event.clientY,
      xRange: [...this.viewXRange],
      yRange: [...this.viewYRange],
    };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };

  private handle2DPointerMove = (event: PointerEvent) => {
    const rect = this.svgEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    if (this.isDragging2D && this.drag2DStart) {
      const dxPx = event.clientX - this.drag2DStart.clientX;
      const dyPx = event.clientY - this.drag2DStart.clientY;
      const xSpan = this.drag2DStart.xRange[1] - this.drag2DStart.xRange[0];
      const ySpan = this.drag2DStart.yRange[1] - this.drag2DStart.yRange[0];
      const dxWorld = -(dxPx / rect.width) * xSpan;
      const dyWorld = (dyPx / rect.height) * ySpan;
      this.viewXRange = [this.drag2DStart.xRange[0] + dxWorld, this.drag2DStart.xRange[1] + dxWorld];
      this.viewYRange = [this.drag2DStart.yRange[0] + dyWorld, this.drag2DStart.yRange[1] + dyWorld];
      this.hover2D = null;
      return;
    }

    // Hover crosshair & curve readout
    const pad = { top: 18, right: 20, bottom: 38, left: 52 };
    const svgW = Math.max(320, this.stageWidth - 24);
    const svgH = this.getViewportHeight();
    const plotW = Math.max(120, svgW - pad.left - pad.right);
    const plotH = Math.max(120, svgH - pad.top - pad.bottom);

    const sx = ((event.clientX - rect.left) / rect.width) * svgW;
    const sy = ((event.clientY - rect.top) / rect.height) * svgH;

    if (sx < pad.left || sx > pad.left + plotW || sy < pad.top || sy > pad.top + plotH) {
      this.hover2D = null;
      return;
    }

    const wx = this.viewXRange[0] + ((sx - pad.left) / plotW) * (this.viewXRange[1] - this.viewXRange[0]);
    const wy = this.viewYRange[1] - ((sy - pad.top) / plotH) * (this.viewYRange[1] - this.viewYRange[0]);

    const values: Array<{ label: string; color: string; y: number; dy?: number }> = [];
    if (this.plot.plotType === '2d_explicit') {
      const paramNames = Object.keys(this.paramValues);
      this.plot.expressions.forEach((expr, idx) => {
        if (this.hiddenExprIds.has(expr.id) || !expr.expr) return;
        try {
          const compiled = compileSafeMathExpression(expr.expr, ['x', ...paramNames]);
          const fn = (x: number) => evaluateReal(compiled.compiled, { ...this.paramValues, x });
          const val = fn(wx);
          if (Number.isFinite(val)) {
            const dy = numericDerivative(fn, wx);
            values.push({
              label: expr.label,
              color: getSeriesColor(idx, this.activeTheme, expr.color),
              y: val,
              ...(Number.isFinite(dy) ? { dy } : {}),
            });
          }
        } catch {
          // Ignore
        }
      });
    }

    this.hover2D = { x: wx, y: wy, sx, sy, values };
  };

  private handle2DPointerUp = () => {
    this.isDragging2D = false;
    this.drag2DStart = undefined;
  };

  // ---------------------------------------------------------------------------
  // 3D Orbit / Zoom / Spin / Canvas Render
  // ---------------------------------------------------------------------------

  private getOrBuild3DMesh(): Mesh3DData | null {
    if (!this.plot || !this.is3D) return null;
    const paramKey = JSON.stringify(this.paramValues);
    const hiddenKey = Array.from(this.hiddenExprIds).sort().join(',');
    const meshKey = `${this.plot.id}:${paramKey}:${hiddenKey}:${this.plot.resolution ?? 36}`;

    if (this.cachedMesh && this.cachedMeshKey === meshKey) {
      return this.cachedMesh;
    }

    const paramNames = Object.keys(this.paramValues);
    const resolution = this.plot.resolution ?? 36;
    const visibleExprs = this.plot.expressions.filter(e => !this.hiddenExprIds.has(e.id));

    if (this.plot.plotType === '3d_surface') {
      const evaluators: Array<(x: number, y: number) => number> = [];
      for (const expr of visibleExprs) {
        if (!expr.expr) continue;
        try {
          const compiled = compileSafeMathExpression(expr.expr, ['x', 'y', ...paramNames]);
          evaluators.push((x, y) => evaluateReal(compiled.compiled, { ...this.paramValues, x, y }));
        } catch {
          // Skip invalid
        }
      }
      const mesh = buildSurfaceMesh3D(
        evaluators,
        this.plot.xRange,
        this.plot.yRange ?? [-5, 5],
        this.plot.zRange,
        resolution,
      );
      this.cachedMesh = mesh;
      this.cachedMeshKey = meshKey;
      return mesh;
    }

    // 3d_parametric (space curves or parametric surfaces)
    const uRange = this.plot.uRange ?? this.plot.tRange ?? [0, 2 * Math.PI];
    const vRange = this.plot.vRange ?? [0, 2 * Math.PI];
    const specs: Array<{
      isSurface: boolean;
      fx: (u: number, v?: number) => number;
      fy: (u: number, v?: number) => number;
      fz: (u: number, v?: number) => number;
      color: string;
      dashed?: boolean;
    }> = [];

    visibleExprs.forEach((expr, idx) => {
      if (!expr.xExpr || !expr.yExpr || !expr.zExpr) return;
      const isSurface =
        Boolean(this.plot.vRange) ||
        /\bv\b/.test(expr.xExpr) ||
        /\bv\b/.test(expr.yExpr) ||
        /\bv\b/.test(expr.zExpr);
      try {
        const vars = ['t', 'u', 'v', ...paramNames];
        const cx = compileSafeMathExpression(expr.xExpr, vars);
        const cy = compileSafeMathExpression(expr.yExpr, vars);
        const cz = compileSafeMathExpression(expr.zExpr, vars);
        specs.push({
          isSurface,
          fx: (u, v = 0) => evaluateReal(cx.compiled, { ...this.paramValues, t: u, u, v }),
          fy: (u, v = 0) => evaluateReal(cy.compiled, { ...this.paramValues, t: u, u, v }),
          fz: (u, v = 0) => evaluateReal(cz.compiled, { ...this.paramValues, t: u, u, v }),
          color: getSeriesColor(idx, this.activeTheme, expr.color),
          dashed: expr.dashed,
        });
      } catch {
        // Ignore
      }
    });

    const mesh = buildParametricMesh3D(specs, uRange, vRange, resolution);
    this.cachedMesh = mesh;
    this.cachedMeshKey = meshKey;
    return mesh;
  }

  private draw3DCanvas() {
    if (!this.canvasEl || !this.is3D) return;
    const mesh = this.getOrBuild3DMesh();
    if (!mesh) return;

    const cssW = Math.max(300, this.stageWidth - 24);
    const cssH = this.getViewportHeight();
    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    this.lastHitRegions = renderMesh3DToCanvas(ctx, mesh, {
      width: cssW,
      height: cssH,
      theme: this.activeTheme,
      colormap: this.colormap,
      wireframe: this.wireframe,
      showContours: this.showContours && this.plot.plotType === '3d_surface',
      xLabel: this.plot.xLabel || 'x',
      yLabel: this.plot.yLabel || 'y',
      zLabel: this.plot.zLabel || 'z',
      camera: this.camera,
    });
    ctx.restore();
  }

  private handle3DPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.stopSpinLoop();
    this.autoSpin = false;
    this.isDragging3D = true;
    this.drag3DStart = {
      clientX: event.clientX,
      clientY: event.clientY,
      azimuth: this.camera.azimuth,
      elevation: this.camera.elevation,
    };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };

  private handle3DPointerMove = (event: PointerEvent) => {
    if (this.isDragging3D && this.drag3DStart) {
      const dx = event.clientX - this.drag3DStart.clientX;
      const dy = event.clientY - this.drag3DStart.clientY;
      const nextAz = this.drag3DStart.azimuth + dx * 0.01;
      const nextEl = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, this.drag3DStart.elevation + dy * 0.01));
      this.camera = { ...this.camera, azimuth: nextAz, elevation: nextEl };
      this.hover3D = null;
      return;
    }

    if (!this.canvasEl || this.lastHitRegions.length === 0) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const hit = hitTestMesh3D(px, py, this.lastHitRegions);
    this.hover3D = hit;
  };

  private handle3DPointerUp = () => {
    this.isDragging3D = false;
    this.drag3DStart = undefined;
  };

  private handle3DWheel = (event: WheelEvent) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.1 : 0.91;
    const nextZoom = Math.max(0.45, Math.min(3.0, this.camera.zoom * factor));
    this.camera = { ...this.camera, zoom: nextZoom };
  };

  private setCameraPreset = (preset: 'iso' | 'top' | 'front' | 'side') => {
    this.stopSpinLoop();
    this.autoSpin = false;
    if (preset === 'iso') this.camera = { ...DEFAULT_CAMERA };
    else if (preset === 'top') this.camera = { azimuth: 0, elevation: Math.PI / 2 - 0.02, zoom: 1.05 };
    else if (preset === 'front') this.camera = { azimuth: 0, elevation: 0.05, zoom: 1.05 };
    else if (preset === 'side') this.camera = { azimuth: Math.PI / 2, elevation: 0.05, zoom: 1.05 };
  };

  private toggleAutoSpin = () => {
    if (this.autoSpin) {
      this.autoSpin = false;
      this.stopSpinLoop();
    } else {
      this.autoSpin = true;
      this.lastSpinTime = performance.now();
      const step = (now: number) => {
        if (!this.autoSpin || this.isDisconnected) return;
        const dt = Math.min(0.1, (now - this.lastSpinTime) / 1000);
        this.lastSpinTime = now;
        this.camera = { ...this.camera, azimuth: this.camera.azimuth + dt * 0.45 };
        this.spinFrameId = requestAnimationFrame(step);
      };
      this.spinFrameId = requestAnimationFrame(step);
    }
  };

  private stopSpinLoop() {
    if (this.spinFrameId !== null) {
      cancelAnimationFrame(this.spinFrameId);
      this.spinFrameId = null;
    }
  }

  private cycleColormap = () => {
    const idx = COLORMAPS.indexOf(this.colormap);
    this.colormap = COLORMAPS[(idx + 1) % COLORMAPS.length];
  };

  // ---------------------------------------------------------------------------
  // Export & Fullscreen
  // ---------------------------------------------------------------------------

  private handleDownloadPng = () => {
    if (!this.plot) return;
    if (this.is3D && this.canvasEl) {
      exportCanvasElementAsPng(this.canvasEl, this.plot.title);
    } else if (this.svgEl) {
      void exportSvgElementAsPng(this.svgEl, this.plot.title, this.activeTheme, 2);
    }
  };

  private handleDownloadSvg = () => {
    if (!this.plot || this.is3D || !this.svgEl) return;
    exportSvgElementAsSvg(this.svgEl, this.plot.title, this.activeTheme);
  };

  private handleOpenFullscreen = () => {
    if (!this.plot) return;
    this.fullscreenMathPlotRequested.emit({ plot: this.plot });
  };

  // ---------------------------------------------------------------------------
  // 2D SVG Rendering
  // ---------------------------------------------------------------------------

  private render2DPlot(width: number, height: number) {
    const pad = { top: 18, right: 20, bottom: 38, left: 52 };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    let [xMin, xMax] = this.viewXRange;
    let [yMin, yMax] = this.viewYRange;

    // Enforce equal aspect ratio when enabled
    if (this.plot.equalAspect && plotW > 0 && plotH > 0) {
      const worldRatio = (xMax - xMin) / Math.max(1e-9, yMax - yMin);
      const pixelRatio = plotW / plotH;
      if (worldRatio < pixelRatio) {
        const cx = (xMin + xMax) * 0.5;
        const halfW = ((yMax - yMin) * pixelRatio) * 0.5;
        xMin = cx - halfW;
        xMax = cx + halfW;
      } else {
        const cy = (yMin + yMax) * 0.5;
        const halfH = ((xMax - xMin) / pixelRatio) * 0.5;
        yMin = cy - halfH;
        yMax = cy + halfH;
      }
    }

    const xOf = (x: number) => pad.left + ((x - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
    const yOf = (y: number) => pad.top + plotH - ((y - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

    const xScale = computeNiceScale(xMin, xMax, { targetTicks: 7 });
    const yScale = computeNiceScale(yMin, yMax, { targetTicks: 6 });

    const paramNames = Object.keys(this.paramValues);
    const clipId = `math-clip-${this.plot.id}-${this.fullscreen ? 'fs' : 'inline'}`;

    const segmentsToPath = (seg: SampledPoint2D[]) =>
      seg
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xOf(p.x).toFixed(1)} ${yOf(p.y).toFixed(1)}`)
        .join(' ');

    const originX = xOf(0);
    const originY = yOf(0);
    const showOriginX = originX >= pad.left && originX <= pad.left + plotW;
    const showOriginY = originY >= pad.top && originY <= pad.top + plotH;

    // Polar concentric grid circles
    const polarRings: number[] = [];
    if (this.plot.plotType === '2d_polar') {
      const maxR = Math.max(Math.abs(xMin), Math.abs(xMax), Math.abs(yMin), Math.abs(yMax));
      const rScale = computeNiceScale(0, maxR, { targetTicks: 4 });
      for (const r of rScale.ticks) {
        if (r > 0) polarRings.push(r);
      }
    }

    // Integral shaded polygon for 2d_explicit
    let integralPath = '';
    if (this.plot.plotType === '2d_explicit' && this.plot.integral) {
      const idx = this.plot.integral.expressionIndex ?? 0;
      const targetExpr = this.plot.expressions[idx];
      if (targetExpr?.expr && !this.hiddenExprIds.has(targetExpr.id)) {
        try {
          const compiled = compileSafeMathExpression(targetExpr.expr, ['x', ...paramNames]);
          const lo = Math.min(this.plot.integral.from, this.plot.integral.to);
          const hi = Math.max(this.plot.integral.from, this.plot.integral.to);
          const steps = 120;
          const pts: Array<{ x: number; y: number }> = [];
          for (let i = 0; i <= steps; i++) {
            const x = lo + (i / steps) * (hi - lo);
            const y = evaluateReal(compiled.compiled, { ...this.paramValues, x });
            if (Number.isFinite(y)) pts.push({ x, y });
          }
          if (pts.length >= 2) {
            const baseY = yOf(0);
            integralPath =
              `M ${xOf(pts[0].x).toFixed(1)} ${baseY.toFixed(1)} ` +
              pts.map(p => `L ${xOf(p.x).toFixed(1)} ${yOf(p.y).toFixed(1)}`).join(' ') +
              ` L ${xOf(pts[pts.length - 1].x).toFixed(1)} ${baseY.toFixed(1)} Z`;
          }
        } catch {
          // Ignore
        }
      }
    }

    return (
      <svg
        ref={el => (this.svgEl = el as SVGSVGElement | undefined)}
        class={{ 'math-svg': true, 'is-dragging': this.isDragging2D }}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={this.plot.title}
        onWheel={this.handle2DWheel}
        onPointerDown={this.handle2DPointerDown}
        onPointerMove={this.handle2DPointerMove}
        onPointerUp={this.handle2DPointerUp}
        onPointerCancel={this.handle2DPointerUp}
        onPointerLeave={() => {
          this.handle2DPointerUp();
          this.hover2D = null;
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.left} y={pad.top} width={plotW} height={plotH} />
          </clipPath>
        </defs>

        {/* Plot backdrop */}
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} rx={6} class="math-plot-bg" />

        {/* Cartesian Gridlines */}
        {this.plot.showGrid !== false &&
          xScale.ticks
            .filter(t => t >= xMin - 1e-9 && t <= xMax + 1e-9)
            .map(t => {
              const x = xOf(t);
              return (
                <g key={`xg-${t}`}>
                  <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} class="math-grid-line" />
                  <text x={x} y={pad.top + plotH + 17} text-anchor="middle" class="math-tick-label">
                    {formatMathCoord(t, 2)}
                  </text>
                </g>
              );
            })}
        {this.plot.showGrid !== false &&
          yScale.ticks
            .filter(t => t >= yMin - 1e-9 && t <= yMax + 1e-9)
            .map(t => {
              const y = yOf(t);
              return (
                <g key={`yg-${t}`}>
                  <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="math-grid-line" />
                  <text x={pad.left - 8} y={y + 3.5} text-anchor="end" class="math-tick-label">
                    {formatMathCoord(t, 2)}
                  </text>
                </g>
              );
            })}

        {/* Clipped Math Geometry */}
        <g clip-path={`url(#${clipId})`}>
          {/* Polar Grid */}
          {this.plot.plotType === '2d_polar' &&
            polarRings.map((r, idx) => (
              <ellipse
                key={`pr-${idx}`}
                cx={originX}
                cy={originY}
                rx={Math.abs(xOf(r) - originX)}
                ry={Math.abs(yOf(r) - originY)}
                fill="none"
                class="math-polar-ring"
              />
            ))}

          {/* Origin Axes */}
          {showOriginX && <line x1={originX} y1={pad.top} x2={originX} y2={pad.top + plotH} class="math-origin-axis" />}
          {showOriginY && <line x1={pad.left} y1={originY} x2={pad.left + plotW} y2={originY} class="math-origin-axis" />}

          {/* Definite Integral Shading */}
          {integralPath && <path d={integralPath} class="math-integral-fill" />}

          {/* Expressions */}
          {this.plot.expressions.map((expr, idx) => {
            if (this.hiddenExprIds.has(expr.id)) return null;
            const color = getSeriesColor(idx, this.activeTheme, expr.color);

            if (this.plot.plotType === '2d_explicit' && expr.expr) {
              try {
                const compiled = compileSafeMathExpression(expr.expr, ['x', ...paramNames]);
                const fn = (x: number) => evaluateReal(compiled.compiled, { ...this.paramValues, x });
                const segments = sampleExplicit1D(fn, xMin, xMax, [yMin, yMax], 720);

                let derivSegments: SampledPoint2D[][] = [];
                if (this.showDerivatives && expr.derivative) {
                  try {
                    const dComp = compileSafeMathExpression(expr.derivative, ['x', ...paramNames]);
                    const dFn = (x: number) => evaluateReal(dComp.compiled, { ...this.paramValues, x });
                    derivSegments = sampleExplicit1D(dFn, xMin, xMax, [yMin, yMax], 480);
                  } catch {
                    derivSegments = [];
                  }
                }

                return (
                  <g key={expr.id}>
                    {segments.map((seg, sIdx) => (
                      <path
                        key={`seg-${sIdx}`}
                        d={segmentsToPath(seg)}
                        fill="none"
                        stroke={color}
                        stroke-width="2.4"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-dasharray={expr.dashed ? '6 4' : undefined}
                      />
                    ))}
                    {derivSegments.map((seg, sIdx) => (
                      <path
                        key={`dseg-${sIdx}`}
                        d={segmentsToPath(seg)}
                        fill="none"
                        stroke={color}
                        stroke-width="1.6"
                        stroke-dasharray="5 4"
                        opacity="0.7"
                      />
                    ))}
                  </g>
                );
              } catch {
                return null;
              }
            }

            if (this.plot.plotType === '2d_parametric' && expr.xExpr && expr.yExpr) {
              try {
                const cx = compileSafeMathExpression(expr.xExpr, ['t', ...paramNames]);
                const cy = compileSafeMathExpression(expr.yExpr, ['t', ...paramNames]);
                const tRange = this.plot.tRange ?? [0, 2 * Math.PI];
                const segments = sampleParametric2D(
                  t => evaluateReal(cx.compiled, { ...this.paramValues, t }),
                  t => evaluateReal(cy.compiled, { ...this.paramValues, t }),
                  tRange[0],
                  tRange[1],
                  720,
                );
                return (
                  <g key={expr.id}>
                    {segments.map((seg, sIdx) => (
                      <path
                        key={`pseg-${sIdx}`}
                        d={segmentsToPath(seg)}
                        fill="none"
                        stroke={color}
                        stroke-width="2.4"
                        stroke-dasharray={expr.dashed ? '6 4' : undefined}
                      />
                    ))}
                  </g>
                );
              } catch {
                return null;
              }
            }

            if (this.plot.plotType === '2d_polar' && expr.expr) {
              try {
                const compiled = compileSafeMathExpression(expr.expr, ['theta', 't', ...paramNames]);
                const tRange = this.plot.tRange ?? [0, 2 * Math.PI];
                const segments = samplePolar2D(
                  t => evaluateReal(compiled.compiled, { ...this.paramValues, theta: t, t }),
                  tRange[0],
                  tRange[1],
                  720,
                );
                return (
                  <g key={expr.id}>
                    {segments.map((seg, sIdx) => (
                      <path
                        key={`pol-${sIdx}`}
                        d={segmentsToPath(seg)}
                        fill="none"
                        stroke={color}
                        stroke-width="2.4"
                        stroke-dasharray={expr.dashed ? '6 4' : undefined}
                      />
                    ))}
                  </g>
                );
              } catch {
                return null;
              }
            }

            if (this.plot.plotType === '2d_implicit' && expr.expr) {
              try {
                const compiled = compileSafeMathExpression(expr.expr, ['x', 'y', ...paramNames], { implicit: true });
                const segs = sampleImplicit2D(
                  (x, y) => evaluateReal(compiled.compiled, { ...this.paramValues, x, y }),
                  xMin,
                  xMax,
                  yMin,
                  yMax,
                  88,
                );
                const d = segs
                  .map(([a, b]) => `M ${xOf(a.x).toFixed(1)} ${yOf(a.y).toFixed(1)} L ${xOf(b.x).toFixed(1)} ${yOf(b.y).toFixed(1)}`)
                  .join(' ');
                return <path key={expr.id} d={d} fill="none" stroke={color} stroke-width="2.2" stroke-linecap="round" />;
              } catch {
                return null;
              }
            }

            if (this.plot.plotType === '2d_vector_field' && expr.dxExpr && expr.dyExpr) {
              try {
                const cdx = compileSafeMathExpression(expr.dxExpr, ['x', 'y', ...paramNames]);
                const cdy = compileSafeMathExpression(expr.dyExpr, ['x', 'y', ...paramNames]);
                const vectors = sampleVectorField2D(
                  (x, y) => evaluateReal(cdx.compiled, { ...this.paramValues, x, y }),
                  (x, y) => evaluateReal(cdy.compiled, { ...this.paramValues, x, y }),
                  xMin,
                  xMax,
                  yMin,
                  yMax,
                  17,
                  12,
                );
                const maxMag = Math.max(1e-6, ...vectors.map(v => v.magnitude));
                const cellPx = Math.min(plotW / 17, plotH / 12) * 0.68;

                return (
                  <g key={expr.id}>
                    {vectors.map((v, vIdx) => {
                      if (v.magnitude < 1e-9) return null;
                      const sx = xOf(v.x);
                      const sy = yOf(v.y);
                      const len = Math.max(6, Math.min(cellPx, cellPx * (0.35 + 0.65 * (v.magnitude / maxMag))));
                      const ux = v.dx / v.magnitude;
                      const uy = -v.dy / v.magnitude; // SVG Y is flipped
                      const x2 = sx + ux * len;
                      const y2 = sy + uy * len;
                      const headLen = Math.min(5, len * 0.35);
                      const hx1 = x2 - ux * headLen - uy * headLen * 0.55;
                      const hy1 = y2 - uy * headLen + ux * headLen * 0.55;
                      const hx2 = x2 - ux * headLen + uy * headLen * 0.55;
                      const hy2 = y2 - uy * headLen - ux * headLen * 0.55;
                      const opacity = 0.45 + 0.55 * (v.magnitude / maxMag);
                      return (
                        <g key={`vec-${vIdx}`} stroke={color} stroke-opacity={opacity} stroke-width="1.5" fill="none">
                          <line x1={sx} y1={sy} x2={x2} y2={y2} />
                          <polyline points={`${hx1.toFixed(1)},${hy1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}`} />
                        </g>
                      );
                    })}
                  </g>
                );
              } catch {
                return null;
              }
            }

            return null;
          })}

          {/* Tangent Line */}
          {this.plot.analysis?.tangent && this.plot.plotType === '2d_explicit' && (() => {
            const tan = this.plot.analysis!.tangent!;
            const yAtMin = tan.y + tan.slope * (xMin - tan.at);
            const yAtMax = tan.y + tan.slope * (xMax - tan.at);
            return (
              <g class="math-tangent-group">
                <line
                  x1={xOf(xMin)}
                  y1={yOf(yAtMin)}
                  x2={xOf(xMax)}
                  y2={yOf(yAtMax)}
                  stroke="var(--lm-status-orange)"
                  stroke-width="1.8"
                  stroke-dasharray="6 3"
                />
                <circle cx={xOf(tan.at)} cy={yOf(tan.y)} r={4.5} fill="var(--lm-status-orange)" stroke="var(--lm-settings-card-bg)" stroke-width="1.6" />
              </g>
            );
          })()}

          {/* Auto Key Points (Roots, Extrema, Intersections) */}
          {this.showKeyPoints && this.plot.analysis && (
            <g>
              {(this.plot.analysis.roots ?? []).map((r, idx) => (
                <circle
                  key={`root-${idx}`}
                  cx={xOf(r.x)}
                  cy={yOf(0)}
                  r={4}
                  fill="var(--lm-status-info)"
                  stroke="var(--lm-settings-card-bg)"
                  stroke-width="1.5"
                >
                  <title>{`Root: (${formatMathCoord(r.x)}, 0)`}</title>
                </circle>
              ))}
              {(this.plot.analysis.extrema ?? []).map((ex, idx) => (
                <circle
                  key={`ext-${idx}`}
                  cx={xOf(ex.x)}
                  cy={yOf(ex.y)}
                  r={4.2}
                  fill={ex.kind === 'max' ? 'var(--lm-status-success)' : 'var(--lm-status-rose)'}
                  stroke="var(--lm-settings-card-bg)"
                  stroke-width="1.5"
                >
                  <title>{ex.label}</title>
                </circle>
              ))}
              {(this.plot.analysis.intersections ?? []).map((inter, idx) => (
                <rect
                  key={`int-${idx}`}
                  x={xOf(inter.x) - 4}
                  y={yOf(inter.y) - 4}
                  width={8}
                  height={8}
                  transform={`rotate(45 ${xOf(inter.x)} ${yOf(inter.y)})`}
                  fill="var(--lm-status-warning)"
                  stroke="var(--lm-settings-card-bg)"
                  stroke-width="1.5"
                >
                  <title>{`Intersection: (${formatMathCoord(inter.x)}, ${formatMathCoord(inter.y)})`}</title>
                </rect>
              ))}
            </g>
          )}

          {/* Custom highlighted points */}
          {(this.plot.points ?? []).map((pt, idx) => (
            <g key={`cpt-${idx}`}>
              <circle
                cx={xOf(pt.x)}
                cy={yOf(pt.y)}
                r={4.5}
                fill={pt.color || 'var(--lm-accent-primary)'}
                stroke="var(--lm-settings-card-bg)"
                stroke-width="1.6"
              />
              {pt.label && (
                <text x={xOf(pt.x) + 8} y={yOf(pt.y) - 6} class="math-point-label">
                  {pt.label}
                </text>
              )}
            </g>
          ))}

          {/* Live Hover Crosshair & Snap Dots */}
          {this.hover2D && (
            <g class="math-hover-layer">
              <line x1={this.hover2D.sx} y1={pad.top} x2={this.hover2D.sx} y2={pad.top + plotH} class="math-crosshair" />
              <line x1={pad.left} y1={this.hover2D.sy} x2={pad.left + plotW} y2={this.hover2D.sy} class="math-crosshair" />
              {this.hover2D.values.map((v, idx) => (
                <circle
                  key={`hv-${idx}`}
                  cx={xOf(this.hover2D!.x)}
                  cy={yOf(v.y)}
                  r={4.5}
                  fill={v.color}
                  stroke="var(--lm-settings-card-bg)"
                  stroke-width="1.8"
                />
              ))}
            </g>
          )}
        </g>

        {/* Plot Frame Border */}
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} rx={6} fill="none" class="math-plot-frame" />

        {/* Axis Labels */}
        <text x={pad.left + plotW * 0.5} y={height - 6} text-anchor="middle" class="math-axis-title">
          {this.plot.xLabel || 'x'}
        </text>
        <text
          x={14}
          y={pad.top + plotH * 0.5}
          text-anchor="middle"
          transform={`rotate(-90 14 ${pad.top + plotH * 0.5})`}
          class="math-axis-title"
        >
          {this.plot.yLabel || 'y'}
        </text>
      </svg>
    );
  }

  private renderAnalysisDrawer() {
    const hasSymbolic = this.plot.expressions.some(
      e => e.simplified || e.derivative || e.secondDerivative || e.partialX || e.partialY,
    );
    const analysis = this.plot.analysis;
    if (!hasSymbolic && !analysis) return null;

    return (
      <div class="math-analysis-drawer">
        {hasSymbolic && (
          <div class="math-analysis-section">
            <div class="math-analysis-heading">Symbolic Calculus</div>
            <div class="math-symbolic-grid">
              {this.plot.expressions.map((expr, idx) => {
                const color = getSeriesColor(idx, this.activeTheme, expr.color);
                return (
                  <div key={`sym-${expr.id}`} class="math-symbolic-item">
                    <div class="math-symbolic-title">
                      <span class="math-swatch" style={{ backgroundColor: color }}></span>
                      <span>{expr.label}</span>
                    </div>
                    {expr.simplifiedLatex && (
                      <div class="math-symbolic-row">
                        <span class="math-sym-tag">Simplified</span>
                        <span class="math-katex" innerHTML={renderMathMl(expr.simplifiedLatex)}></span>
                      </div>
                    )}
                    {expr.derivativeLatex && (
                      <div class="math-symbolic-row">
                        <span class="math-sym-tag">f'(x)</span>
                        <span class="math-katex" innerHTML={renderMathMl(expr.derivativeLatex)}></span>
                      </div>
                    )}
                    {expr.secondDerivativeLatex && (
                      <div class="math-symbolic-row">
                        <span class="math-sym-tag">f''(x)</span>
                        <span class="math-katex" innerHTML={renderMathMl(expr.secondDerivativeLatex)}></span>
                      </div>
                    )}
                    {expr.partialXLatex && (
                      <div class="math-symbolic-row">
                        <span class="math-sym-tag">∂z/∂x</span>
                        <span class="math-katex" innerHTML={renderMathMl(expr.partialXLatex)}></span>
                      </div>
                    )}
                    {expr.partialYLatex && (
                      <div class="math-symbolic-row">
                        <span class="math-sym-tag">∂z/∂y</span>
                        <span class="math-katex" innerHTML={renderMathMl(expr.partialYLatex)}></span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {analysis && (
          <div class="math-analysis-section">
            <div class="math-analysis-heading">Numerical Analysis</div>
            <div class="math-facts-row">
              {analysis.integral && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">
                    ∫[{formatMathCoord(analysis.integral.from, 2)}, {formatMathCoord(analysis.integral.to, 2)}]
                  </span>
                  <span class="math-fact-value">{formatMathCoord(analysis.integral.value, 5)}</span>
                </div>
              )}
              {analysis.tangent && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">Tangent @ x={formatMathCoord(analysis.tangent.at, 2)}</span>
                  <span class="math-fact-value">{analysis.tangent.equation}</span>
                </div>
              )}
              {analysis.zStats && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">z Range</span>
                  <span class="math-fact-value">
                    [{formatMathCoord(analysis.zStats.min, 3)}, {formatMathCoord(analysis.zStats.max, 3)}]
                  </span>
                </div>
              )}
              {analysis.roots && analysis.roots.length > 0 && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">Roots</span>
                  <span class="math-fact-value">
                    {analysis.roots.map(r => formatMathCoord(r.x, 3)).join(', ')}
                  </span>
                </div>
              )}
              {analysis.extrema && analysis.extrema.length > 0 && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">Extrema</span>
                  <span class="math-fact-value">
                    {analysis.extrema
                      .map(ex => `${ex.kind}(${formatMathCoord(ex.x, 2)}, ${formatMathCoord(ex.y, 2)})`)
                      .join(' · ')}
                  </span>
                </div>
              )}
              {analysis.intersections && analysis.intersections.length > 0 && (
                <div class="math-fact-chip">
                  <span class="math-fact-label">Intersections</span>
                  <span class="math-fact-value">
                    {analysis.intersections
                      .map(i => `(${formatMathCoord(i.x, 2)}, ${formatMathCoord(i.y, 2)})`)
                      .join(' · ')}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  render() {
    if (!this.plot) return null;

    const svgW = Math.max(320, this.stageWidth - 24);
    const viewH = this.getViewportHeight();
    const hasDerivatives = this.plot.plotType === '2d_explicit' && this.plot.expressions.some(e => Boolean(e.derivative));
    const hasAnalysis = Boolean(
      this.plot.analysis ||
        this.plot.expressions.some(e => e.simplified || e.derivative || e.partialX || e.partialY),
    );
    const hasKeyPoints = Boolean(
      this.plot.analysis?.roots?.length ||
        this.plot.analysis?.extrema?.length ||
        this.plot.analysis?.intersections?.length,
    );

    return (
      <section class={{ 'math-card': true, 'is-fullscreen': this.fullscreen }} aria-label={this.plot.title}>
        <div class="math-header">
          <div class="math-heading">
            <div class="math-title-row">
              <h3 class="math-title">{this.plot.title}</h3>
              <span class="math-type-badge">{getPlotTypeLabel(this.plot.plotType)}</span>
            </div>
            {this.plot.subtitle && <p class="math-subtitle">{this.plot.subtitle}</p>}
          </div>

          <div class="math-controls">
            {!this.is3D ? (
              [
                hasDerivatives && (
                  <button
                    key="btn-deriv"
                    type="button"
                    class={{ 'math-pill-btn': true, 'is-active': this.showDerivatives }}
                    aria-pressed={String(this.showDerivatives)}
                    onClick={() => (this.showDerivatives = !this.showDerivatives)}
                  >
                    f'(x)
                  </button>
                ),
                hasKeyPoints && (
                  <button
                    key="btn-kp"
                    type="button"
                    class={{ 'math-pill-btn': true, 'is-active': this.showKeyPoints }}
                    aria-pressed={String(this.showKeyPoints)}
                    onClick={() => (this.showKeyPoints = !this.showKeyPoints)}
                  >
                    Key Pts
                  </button>
                ),
                <sl-tooltip key="btn-zi" content="Zoom in" placement="top">
                  <button type="button" class="math-icon-btn" aria-label="Zoom in" onClick={() => this.zoom2D(0.75)}>
                    <sl-icon name="zoom-in"></sl-icon>
                  </button>
                </sl-tooltip>,
                <sl-tooltip key="btn-zo" content="Zoom out" placement="top">
                  <button type="button" class="math-icon-btn" aria-label="Zoom out" onClick={() => this.zoom2D(1.33)}>
                    <sl-icon name="zoom-out"></sl-icon>
                  </button>
                </sl-tooltip>,
                <sl-tooltip key="btn-rst" content="Reset view" placement="top">
                  <button type="button" class="math-icon-btn" aria-label="Reset view" onClick={() => this.reset2DViewport()}>
                    <sl-icon name="arrow-counterclockwise"></sl-icon>
                  </button>
                </sl-tooltip>,
              ]
            ) : (
              [
                <div key="cam-group" class="math-cam-toggle" role="group" aria-label="3D camera preset">
                  <button type="button" class="math-toggle-btn" onClick={() => this.setCameraPreset('iso')}>
                    Iso
                  </button>
                  <button type="button" class="math-toggle-btn" onClick={() => this.setCameraPreset('top')}>
                    Top
                  </button>
                  <button type="button" class="math-toggle-btn" onClick={() => this.setCameraPreset('front')}>
                    Front
                  </button>
                  <button type="button" class="math-toggle-btn" onClick={() => this.setCameraPreset('side')}>
                    Side
                  </button>
                </div>,
                <button
                  key="btn-cmap"
                  type="button"
                  class="math-pill-btn"
                  title="Switch 3D colormap"
                  onClick={this.cycleColormap}
                >
                  {this.colormap.charAt(0).toUpperCase() + this.colormap.slice(1)}
                </button>,
                <button
                  key="btn-wire"
                  type="button"
                  class={{ 'math-pill-btn': true, 'is-active': this.wireframe }}
                  aria-pressed={String(this.wireframe)}
                  onClick={() => (this.wireframe = !this.wireframe)}
                >
                  Mesh
                </button>,
                this.plot.plotType === '3d_surface' && (
                  <button
                    key="btn-cont"
                    type="button"
                    class={{ 'math-pill-btn': true, 'is-active': this.showContours }}
                    aria-pressed={String(this.showContours)}
                    onClick={() => (this.showContours = !this.showContours)}
                  >
                    Contours
                  </button>
                ),
                <button
                  key="btn-spin"
                  type="button"
                  class={{ 'math-pill-btn': true, 'is-active': this.autoSpin }}
                  aria-pressed={String(this.autoSpin)}
                  onClick={this.toggleAutoSpin}
                >
                  Spin
                </button>,
              ]
            )}

            {hasAnalysis && (
              <button
                type="button"
                class={{ 'math-pill-btn': true, 'is-active': this.showAnalysis }}
                aria-pressed={String(this.showAnalysis)}
                onClick={() => (this.showAnalysis = !this.showAnalysis)}
              >
                Analysis
              </button>
            )}

            <sl-tooltip content="Download PNG" placement="top">
              <button type="button" class="math-icon-btn" aria-label="Download plot as PNG" onClick={this.handleDownloadPng}>
                <sl-icon name="image"></sl-icon>
              </button>
            </sl-tooltip>

            {!this.is3D && (
              <sl-tooltip content="Download SVG" placement="top">
                <button type="button" class="math-icon-btn" aria-label="Download plot as SVG" onClick={this.handleDownloadSvg}>
                  <sl-icon name="download"></sl-icon>
                </button>
              </sl-tooltip>
            )}

            {this.fullscreen ? (
              <button
                type="button"
                class="math-close-btn"
                aria-label="Close fullscreen math plot"
                onClick={() => this.closeFullscreen.emit()}
              >
                <sl-icon name="x-lg"></sl-icon>
              </button>
            ) : (
              <sl-tooltip content="Expand fullscreen" placement="top">
                <button
                  type="button"
                  class="math-icon-btn"
                  aria-label="View math plot fullscreen"
                  onClick={this.handleOpenFullscreen}
                >
                  <sl-icon name="arrows-fullscreen"></sl-icon>
                </button>
              </sl-tooltip>
            )}
          </div>
        </div>

        {/* Formula Legend Bar */}
        <div class="math-formula-bar">
          {this.plot.expressions.map((expr, idx) => {
            const color = getSeriesColor(idx, this.activeTheme, expr.color);
            const hidden = this.hiddenExprIds.has(expr.id);
            const mathMl = expr.latex ? renderMathMl(expr.latex) : '';
            return (
              <button
                key={`eq-${expr.id}`}
                type="button"
                class={{ 'math-formula-pill': true, 'is-hidden': hidden }}
                aria-pressed={String(!hidden)}
                onClick={() => this.toggleExprVisibility(expr.id)}
              >
                <span class="math-swatch" style={{ backgroundColor: color }}></span>
                {mathMl ? (
                  <span class="math-katex" innerHTML={mathMl}></span>
                ) : (
                  <span class="math-expr-text">{expr.label}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Main Interactive Stage */}
        <div class="math-stage" ref={el => (this.stageEl = el as HTMLDivElement | undefined)}>
          {this.is3D ? (
            <div class="math-3d-shell">
              <canvas
                ref={el => (this.canvasEl = el as HTMLCanvasElement | undefined)}
                class={{ 'math-canvas': true, 'is-dragging': this.isDragging3D }}
                style={{ width: `${svgW}px`, height: `${viewH}px` }}
                aria-label={`Interactive 3D plot: ${this.plot.title}`}
                onPointerDown={this.handle3DPointerDown}
                onPointerMove={this.handle3DPointerMove}
                onPointerUp={this.handle3DPointerUp}
                onPointerCancel={this.handle3DPointerUp}
                onPointerLeave={() => {
                  this.handle3DPointerUp();
                  this.hover3D = null;
                }}
                onWheel={this.handle3DWheel}
                onDblClick={() => this.setCameraPreset('iso')}
              ></canvas>
              <div class="math-hud-badge is-bottom-left">
                {this.hover3D
                  ? `x = ${formatMathCoord(this.hover3D.x, 2)} · y = ${formatMathCoord(this.hover3D.y, 2)} · z = ${formatMathCoord(this.hover3D.z, 3)}`
                  : 'Drag to orbit · Scroll to zoom · Double-click to reset'}
              </div>
            </div>
          ) : (
            <div class="math-2d-shell">
              {this.render2DPlot(svgW, viewH)}
              {this.hover2D && (
                <div class="math-hud-badge is-top-right">
                  <span class="math-hud-coord">
                    x = {formatMathCoord(this.hover2D.x, 3)}, y = {formatMathCoord(this.hover2D.y, 3)}
                  </span>
                  {this.hover2D.values.slice(0, 3).map((v, i) => (
                    <span key={`hv-txt-${i}`} class="math-hud-series">
                      <span class="math-swatch" style={{ backgroundColor: v.color }}></span>
                      {`f(x) = ${formatMathCoord(v.y, 3)}${v.dy !== undefined ? ` (f' = ${formatMathCoord(v.dy, 2)})` : ''}`}
                    </span>
                  ))}
                </div>
              )}
              {this.plot.analysis?.integral && (
                <div class="math-hud-badge is-bottom-left">
                  {`∫[${formatMathCoord(this.plot.analysis.integral.from, 2)}, ${formatMathCoord(this.plot.analysis.integral.to, 2)}] = ${formatMathCoord(this.plot.analysis.integral.value, 5)}`}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Interactive Parameter Sliders */}
        {this.plot.parameters && this.plot.parameters.length > 0 && (
          <div class="math-params-bar">
            <div class="math-params-header">
              <span class="math-params-title">Parameters</span>
              <button type="button" class="math-params-reset" onClick={this.handleResetParams}>
                Reset
              </button>
            </div>
            <div class="math-params-grid">
              {this.plot.parameters.map(param => {
                const val = this.paramValues[param.name] ?? param.value;
                return (
                  <label key={`param-${param.name}`} class="math-param-row">
                    <span class="math-param-name">{param.label || param.name}</span>
                    <input
                      type="range"
                      class="math-param-slider"
                      min={param.min}
                      max={param.max}
                      step={param.step}
                      value={String(val)}
                      onInput={e => this.handleParamInput(param.name, e)}
                    />
                    <span class="math-param-value">{formatMathCoord(val, 3)}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Symbolic & Numerical Analysis Drawer */}
        {this.showAnalysis && this.renderAnalysisDrawer()}
      </section>
    );
  }
}
