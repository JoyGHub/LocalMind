import type { MathColormapName } from '../types/interfaces';
import type { EffectiveTheme } from '../services/theme.service';
import { formatMathCoord } from './math-eval';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SurfaceQuad {
  p0: Vec3;
  p1: Vec3;
  p2: Vec3;
  p3: Vec3;
  center: Vec3;
  normal: Vec3;
  zNorm: number;
  surfaceIndex: number;
}

export interface CurvePoint3D {
  pos: Vec3;
  tNorm: number;
}

export interface Mesh3DData {
  quads: SurfaceQuad[];
  curves: Array<{ points: CurvePoint3D[]; color: string; dashed?: boolean }>;
  xRange: [number, number];
  yRange: [number, number];
  zRange: [number, number];
  zMinActual: number;
  zMaxActual: number;
  minAt?: [number, number];
  maxAt?: [number, number];
  contourSegments: Array<{ p0: Vec3; p1: Vec3; levelNorm: number }>;
}

export interface Camera3D {
  azimuth: number; // radians around Z axis
  elevation: number; // radians above XY plane
  zoom: number; // scale multiplier
}

export interface Render3DOptions {
  width: number;
  height: number;
  theme: EffectiveTheme;
  colormap: MathColormapName;
  wireframe: boolean;
  showContours: boolean;
  xLabel: string;
  yLabel: string;
  zLabel: string;
  camera: Camera3D;
}

export interface ProjectedQuadHit {
  poly: Array<[number, number]>;
  world: Vec3;
  depth: number;
}

const COLORMAP_STOPS: Record<MathColormapName, Array<[number, number, number]>> = {
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
  coolwarm: [
    [59, 76, 192],
    [122, 159, 240],
    [221, 221, 221],
    [239, 138, 108],
    [180, 4, 38],
  ],
  plasma: [
    [13, 8, 135],
    [126, 3, 168],
    [204, 71, 120],
    [248, 149, 64],
    [240, 249, 33],
  ],
  accent: [
    [45, 42, 92],
    [99, 60, 255],
    [126, 170, 212],
    [111, 184, 174],
    [217, 174, 104],
  ],
};

export function sampleColormapRgb(colormap: MathColormapName, t: number): [number, number, number] {
  const stops = COLORMAP_STOPS[colormap] || COLORMAP_STOPS.viridis;
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

function computeNormal(p0: Vec3, p1: Vec3, p2: Vec3): Vec3 {
  const ux = p1.x - p0.x;
  const uy = p1.y - p0.y;
  const uz = p1.z - p0.z;
  const vx = p2.x - p0.x;
  const vy = p2.y - p0.y;
  const vz = p2.z - p0.z;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Generates a 3D quad mesh and optional base-plane contour segments for one or more z = f(x, y) surfaces.
 */
export function buildSurfaceMesh3D(
  evaluators: Array<(x: number, y: number) => number>,
  xRange: [number, number],
  yRange: [number, number],
  explicitZRange?: [number, number],
  resolution = 36,
): Mesh3DData {
  const n = Math.max(12, Math.min(64, Math.round(resolution)));
  const [xMin, xMax] = xRange;
  const [yMin, yMax] = yRange;
  const dx = (xMax - xMin) / n;
  const dy = (yMax - yMin) / n;

  const grids: Float64Array[] = [];
  let zMinActual = Infinity;
  let zMaxActual = -Infinity;
  let minAt: [number, number] | undefined;
  let maxAt: [number, number] | undefined;

  for (const fn of evaluators) {
    const grid = new Float64Array((n + 1) * (n + 1));
    for (let j = 0; j <= n; j++) {
      const y = yMin + j * dy;
      for (let i = 0; i <= n; i++) {
        const x = xMin + i * dx;
        const z = fn(x, y);
        const safeZ = Number.isFinite(z) && Math.abs(z) < 1e5 ? z : NaN;
        grid[j * (n + 1) + i] = safeZ;
        if (Number.isFinite(safeZ)) {
          if (safeZ < zMinActual) {
            zMinActual = safeZ;
            minAt = [x, y];
          }
          if (safeZ > zMaxActual) {
            zMaxActual = safeZ;
            maxAt = [x, y];
          }
        }
      }
    }
    grids.push(grid);
  }

  if (!Number.isFinite(zMinActual)) {
    zMinActual = -1;
    zMaxActual = 1;
  } else if (Math.abs(zMaxActual - zMinActual) < 1e-6) {
    zMinActual -= 1;
    zMaxActual += 1;
  }

  const zRange: [number, number] = explicitZRange
    ? [explicitZRange[0], explicitZRange[1]]
    : [zMinActual, zMaxActual];
  const zSpan = Math.max(1e-9, zRange[1] - zRange[0]);

  const quads: SurfaceQuad[] = [];
  const contourSegments: Array<{ p0: Vec3; p1: Vec3; levelNorm: number }> = [];

  for (let sIdx = 0; sIdx < grids.length; sIdx++) {
    const grid = grids[sIdx];
    for (let j = 0; j < n; j++) {
      const y0 = yMin + j * dy;
      const y1 = y0 + dy;
      for (let i = 0; i < n; i++) {
        const x0 = xMin + i * dx;
        const x1 = x0 + dx;

        const z00 = grid[j * (n + 1) + i];
        const z10 = grid[j * (n + 1) + (i + 1)];
        const z11 = grid[(j + 1) * (n + 1) + (i + 1)];
        const z01 = grid[(j + 1) * (n + 1) + i];

        if (!Number.isFinite(z00) || !Number.isFinite(z10) || !Number.isFinite(z11) || !Number.isFinite(z01)) {
          continue;
        }
        // Clip extreme spikes outside explicit zRange
        const clampZ = (z: number) => Math.max(zRange[0], Math.min(zRange[1], z));
        const p0: Vec3 = { x: x0, y: y0, z: clampZ(z00) };
        const p1: Vec3 = { x: x1, y: y0, z: clampZ(z10) };
        const p2: Vec3 = { x: x1, y: y1, z: clampZ(z11) };
        const p3: Vec3 = { x: x0, y: y1, z: clampZ(z01) };

        const avgZ = (p0.z + p1.z + p2.z + p3.z) * 0.25;
        const center: Vec3 = { x: (x0 + x1) * 0.5, y: (y0 + y1) * 0.5, z: avgZ };
        const normal = computeNormal(p0, p1, p2);
        const zNorm = Math.max(0, Math.min(1, (avgZ - zRange[0]) / zSpan));

        quads.push({ p0, p1, p2, p3, center, normal, zNorm, surfaceIndex: sIdx });
      }
    }

    // Extract 7 clean contour levels on the first surface for optional base-plane projection
    if (sIdx === 0) {
      const levels = 7;
      for (let lv = 1; lv <= levels; lv++) {
        const levelNorm = lv / (levels + 1);
        const iso = zRange[0] + levelNorm * zSpan;
        for (let j = 0; j < n; j++) {
          const y0 = yMin + j * dy;
          const y1 = y0 + dy;
          for (let i = 0; i < n; i++) {
            const x0 = xMin + i * dx;
            const x1 = x0 + dx;
            const v0 = grid[j * (n + 1) + i] - iso;
            const v1 = grid[j * (n + 1) + (i + 1)] - iso;
            const v2 = grid[(j + 1) * (n + 1) + (i + 1)] - iso;
            const v3 = grid[(j + 1) * (n + 1) + i] - iso;
            if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) {
              continue;
            }
            const pts: Vec3[] = [];
            const pushEdge = (ax: number, ay: number, bx: number, by: number, va: number, vb: number) => {
              if ((va <= 0 && vb > 0) || (va > 0 && vb <= 0)) {
                const t = -va / (vb - va);
                pts.push({ x: ax + t * (bx - ax), y: ay + t * (by - ay), z: zRange[0] });
              }
            };
            pushEdge(x0, y0, x1, y0, v0, v1);
            pushEdge(x1, y0, x1, y1, v1, v2);
            pushEdge(x1, y1, x0, y1, v2, v3);
            pushEdge(x0, y1, x0, y0, v3, v0);
            if (pts.length >= 2) {
              contourSegments.push({ p0: pts[0], p1: pts[1], levelNorm });
            }
          }
        }
      }
    }
  }

  return {
    quads,
    curves: [],
    xRange,
    yRange,
    zRange,
    zMinActual,
    zMaxActual,
    minAt,
    maxAt,
    contourSegments,
  };
}

/**
 * Generates a 3D parametric surface (x(u,v), y(u,v), z(u,v)) or 3D space curve (x(t), y(t), z(t)).
 */
export function buildParametricMesh3D(
  specs: Array<{
    isSurface: boolean;
    fx: (u: number, v?: number) => number;
    fy: (u: number, v?: number) => number;
    fz: (u: number, v?: number) => number;
    color: string;
    dashed?: boolean;
  }>,
  uRange: [number, number],
  vRange: [number, number],
  resolution = 36,
): Mesh3DData {
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;

  const track = (p: Vec3) => {
    if (p.x < xMin) xMin = p.x;
    if (p.x > xMax) xMax = p.x;
    if (p.y < yMin) yMin = p.y;
    if (p.y > yMax) yMax = p.y;
    if (p.z < zMin) zMin = p.z;
    if (p.z > zMax) zMax = p.z;
  };

  const rawQuads: Array<{ p0: Vec3; p1: Vec3; p2: Vec3; p3: Vec3; surfaceIndex: number }> = [];
  const curves: Array<{ points: CurvePoint3D[]; color: string; dashed?: boolean }> = [];

  specs.forEach((spec, sIdx) => {
    if (spec.isSurface) {
      const nu = Math.max(12, Math.min(56, Math.round(resolution)));
      const nv = nu;
      const grid: Array<Vec3 | null> = new Array((nu + 1) * (nv + 1)).fill(null);

      for (let j = 0; j <= nv; j++) {
        const v = vRange[0] + (j / nv) * (vRange[1] - vRange[0]);
        for (let i = 0; i <= nu; i++) {
          const u = uRange[0] + (i / nu) * (uRange[1] - uRange[0]);
          const x = spec.fx(u, v);
          const y = spec.fy(u, v);
          const z = spec.fz(u, v);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            const p = { x, y, z };
            grid[j * (nu + 1) + i] = p;
            track(p);
          }
        }
      }

      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const p0 = grid[j * (nu + 1) + i];
          const p1 = grid[j * (nu + 1) + (i + 1)];
          const p2 = grid[(j + 1) * (nu + 1) + (i + 1)];
          const p3 = grid[(j + 1) * (nu + 1) + i];
          if (p0 && p1 && p2 && p3) {
            rawQuads.push({ p0, p1, p2, p3, surfaceIndex: sIdx });
          }
        }
      }
    } else {
      const steps = Math.max(120, Math.round(resolution * 10));
      const pts: CurvePoint3D[] = [];
      for (let i = 0; i <= steps; i++) {
        const tNorm = i / steps;
        const t = uRange[0] + tNorm * (uRange[1] - uRange[0]);
        const x = spec.fx(t);
        const y = spec.fy(t);
        const z = spec.fz(t);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          const pos = { x, y, z };
          track(pos);
          pts.push({ pos, tNorm });
        }
      }
      curves.push({ points: pts, color: spec.color, dashed: spec.dashed });
    }
  });

  if (!Number.isFinite(xMin)) {
    xMin = -1;
    xMax = 1;
    yMin = -1;
    yMax = 1;
    zMin = -1;
    zMax = 1;
  }
  if (Math.abs(xMax - xMin) < 1e-6) {
    xMin -= 1;
    xMax += 1;
  }
  if (Math.abs(yMax - yMin) < 1e-6) {
    yMin -= 1;
    yMax += 1;
  }
  if (Math.abs(zMax - zMin) < 1e-6) {
    zMin -= 1;
    zMax += 1;
  }

  const zSpan = Math.max(1e-9, zMax - zMin);
  const quads: SurfaceQuad[] = rawQuads.map(q => {
    const center: Vec3 = {
      x: (q.p0.x + q.p1.x + q.p2.x + q.p3.x) * 0.25,
      y: (q.p0.y + q.p1.y + q.p2.y + q.p3.y) * 0.25,
      z: (q.p0.z + q.p1.z + q.p2.z + q.p3.z) * 0.25,
    };
    return {
      ...q,
      center,
      normal: computeNormal(q.p0, q.p1, q.p2),
      zNorm: Math.max(0, Math.min(1, (center.z - zMin) / zSpan)),
    };
  });

  return {
    quads,
    curves,
    xRange: [xMin, xMax],
    yRange: [yMin, yMax],
    zRange: [zMin, zMax],
    zMinActual: zMin,
    zMaxActual: zMax,
    contourSegments: [],
  };
}

function normalizeToCube(p: Vec3, xRange: [number, number], yRange: [number, number], zRange: [number, number]): Vec3 {
  const nx = ((p.x - xRange[0]) / Math.max(1e-9, xRange[1] - xRange[0])) * 2 - 1;
  const ny = ((p.y - yRange[0]) / Math.max(1e-9, yRange[1] - yRange[0])) * 2 - 1;
  const nz = ((p.z - zRange[0]) / Math.max(1e-9, zRange[1] - zRange[0])) * 1.5 - 0.75;
  return { x: nx, y: ny, z: nz };
}

/**
 * Renders a 3D mesh (surfaces, curves, bounding box, axes, contours, lighting, colorbar) onto a Canvas2D context.
 * Returns projected quad hit regions sorted front-to-back for interactive hover readout.
 */
export function renderMesh3DToCanvas(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3DData,
  options: Render3DOptions,
): ProjectedQuadHit[] {
  const { width, height, theme, colormap, wireframe, showContours, camera } = options;
  const isDark = theme === 'dark';

  ctx.clearRect(0, 0, width, height);

  const bgColor = isDark ? '#2a2826' : '#f6f6f8';
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, width, height);

  const plotRightMargin = mesh.quads.length > 0 ? 82 : 16;
  const cx = (width - plotRightMargin) * 0.5 + 14;
  const cy = height * 0.51;
  const scale = Math.min(width - plotRightMargin, height) * 0.285 * Math.max(0.4, Math.min(3.5, camera.zoom));

  const cosAz = Math.cos(camera.azimuth);
  const sinAz = Math.sin(camera.azimuth);
  const cosEl = Math.cos(camera.elevation);
  const sinEl = Math.sin(camera.elevation);

  const projectNorm = (n: Vec3): { sx: number; sy: number; depth: number } => {
    // Rotate around Z (azimuth)
    const rx = n.x * cosAz - n.y * sinAz;
    const ry = n.x * sinAz + n.y * cosAz;
    const rz = n.z;
    // Tilt by elevation
    const y2 = ry * sinEl - rz * cosEl;
    const depth = ry * cosEl + rz * sinEl;
    // Gentle perspective factor
    const persp = 5.2 / (5.2 - depth * 0.55);
    return {
      sx: cx + rx * scale * persp,
      sy: cy + y2 * scale * persp,
      depth,
    };
  };

  const projectWorld = (p: Vec3) => projectNorm(normalizeToCube(p, mesh.xRange, mesh.yRange, mesh.zRange));

  const gridLineColor = isDark ? 'rgba(212, 208, 202, 0.14)' : 'rgba(26, 26, 26, 0.12)';
  const axisLineColor = isDark ? 'rgba(212, 208, 202, 0.42)' : 'rgba(26, 26, 26, 0.36)';
  const textColor = isDark ? '#a6a19b' : '#4a4a4a';
  const titleAxisColor = isDark ? '#d4d0ca' : '#1a1a1a';

  // Draw base floor grid (z = -0.75 in cube coords)
  const gridSteps = 4;
  ctx.lineWidth = 1;
  ctx.strokeStyle = gridLineColor;
  ctx.beginPath();
  for (let i = 0; i <= gridSteps; i++) {
    const t = -1 + (2 * i) / gridSteps;
    const a = projectNorm({ x: t, y: -1, z: -0.75 });
    const b = projectNorm({ x: t, y: 1, z: -0.75 });
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);

    const c = projectNorm({ x: -1, y: t, z: -0.75 });
    const d = projectNorm({ x: 1, y: t, z: -0.75 });
    ctx.moveTo(c.sx, c.sy);
    ctx.lineTo(d.sx, d.sy);
  }
  ctx.stroke();

  // Draw base-plane contour projection if enabled
  if (showContours && mesh.contourSegments.length > 0) {
    ctx.lineWidth = 1.25;
    for (const seg of mesh.contourSegments) {
      const a = projectWorld(seg.p0);
      const b = projectWorld(seg.p1);
      const [r, g, bl] = sampleColormapRgb(colormap, seg.levelNorm);
      ctx.strokeStyle = `rgba(${r}, ${g}, ${bl}, ${isDark ? 0.65 : 0.75})`;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }
  }

  // Draw bounding box back edges (subtle)
  const boxCorners: Vec3[] = [
    { x: -1, y: -1, z: -0.75 },
    { x: 1, y: -1, z: -0.75 },
    { x: 1, y: 1, z: -0.75 },
    { x: -1, y: 1, z: -0.75 },
    { x: -1, y: -1, z: 0.75 },
    { x: 1, y: -1, z: 0.75 },
    { x: 1, y: 1, z: 0.75 },
    { x: -1, y: 1, z: 0.75 },
  ];
  const projCorners = boxCorners.map(projectNorm);
  const boxEdges: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
  ];

  ctx.strokeStyle = gridLineColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const [ia, ib] of boxEdges) {
    ctx.moveTo(projCorners[ia].sx, projCorners[ia].sy);
    ctx.lineTo(projCorners[ib].sx, projCorners[ib].sy);
  }
  ctx.stroke();

  // Light vector in world space (top-front-left)
  const lightDir = { x: -0.45, y: -0.55, z: 0.7 };
  const lightLen = Math.hypot(lightDir.x, lightDir.y, lightDir.z);
  const lx = lightDir.x / lightLen;
  const ly = lightDir.y / lightLen;
  const lz = lightDir.z / lightLen;

  // Project and depth-sort quads back-to-front (Painter's algorithm)
  const projectedQuads = mesh.quads.map(q => {
    const s0 = projectWorld(q.p0);
    const s1 = projectWorld(q.p1);
    const s2 = projectWorld(q.p2);
    const s3 = projectWorld(q.p3);
    const depth = (s0.depth + s1.depth + s2.depth + s3.depth) * 0.25;
    return { q, s0, s1, s2, s3, depth };
  });

  // Sort far-to-near (lower depth first; higher depth is closer to viewer)
  projectedQuads.sort((a, b) => a.depth - b.depth);

  const wireStroke = isDark ? 'rgba(20, 19, 18, 0.42)' : 'rgba(255, 255, 255, 0.42)';
  const hitRegions: ProjectedQuadHit[] = [];

  for (const item of projectedQuads) {
    const { q, s0, s1, s2, s3 } = item;
    const [baseR, baseG, baseB] = sampleColormapRgb(colormap, q.zNorm);

    // Two-sided diffuse shading for crisp sculptural depth
    const dot = Math.abs(q.normal.x * lx + q.normal.y * ly + q.normal.z * lz);
    const shade = 0.68 + 0.36 * dot;
    const r = Math.min(255, Math.round(baseR * shade));
    const g = Math.min(255, Math.round(baseG * shade));
    const b = Math.min(255, Math.round(baseB * shade));

    ctx.beginPath();
    ctx.moveTo(s0.sx, s0.sy);
    ctx.lineTo(s1.sx, s1.sy);
    ctx.lineTo(s2.sx, s2.sy);
    ctx.lineTo(s3.sx, s3.sy);
    ctx.closePath();

    const alpha = q.surfaceIndex > 0 ? 0.78 : 0.94;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
    ctx.fill();

    if (wireframe) {
      ctx.strokeStyle = wireStroke;
      ctx.lineWidth = 0.65;
      ctx.stroke();
    } else {
      // Hairline matching fill prevents subpixel seam gaps between quads
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }

    hitRegions.push({
      poly: [
        [s0.sx, s0.sy],
        [s1.sx, s1.sy],
        [s2.sx, s2.sy],
        [s3.sx, s3.sy],
      ],
      world: q.center,
      depth: item.depth,
    });
  }

  // Draw 3D parametric space curves
  for (const curve of mesh.curves) {
    if (curve.points.length < 2) continue;
    ctx.save();
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (curve.dashed) ctx.setLineDash([6, 4]);
    for (let i = 1; i < curve.points.length; i++) {
      const prev = projectWorld(curve.points[i - 1].pos);
      const curr = projectWorld(curve.points[i].pos);
      ctx.strokeStyle = curve.color;
      ctx.beginPath();
      ctx.moveTo(prev.sx, prev.sy);
      ctx.lineTo(curr.sx, curr.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  const cleanTickVal = (val: number, span: number) => (Math.abs(val) < span * 1e-3 ? 0 : val);

  // Draw primary axis lines & labels on outermost visible edges so labels never collide with the surface
  const drawAxisTicks = (
    startNorm: Vec3,
    endNorm: Vec3,
    valRange: [number, number],
    axisTitle: string,
    labelOffset: [number, number],
  ) => {
    const a = projectNorm(startNorm);
    const b = projectNorm(endNorm);
    ctx.strokeStyle = axisLineColor;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();

    ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const span = Math.max(1e-9, valRange[1] - valRange[0]);
    const tickPositions = [0, 0.5, 1];
    for (const t of tickPositions) {
      const pt: Vec3 = {
        x: startNorm.x + (endNorm.x - startNorm.x) * t,
        y: startNorm.y + (endNorm.y - startNorm.y) * t,
        z: startNorm.z + (endNorm.z - startNorm.z) * t,
      };
      const proj = projectNorm(pt);
      const val = cleanTickVal(valRange[0] + span * t, span);
      ctx.fillText(formatMathCoord(val, 2), proj.sx + labelOffset[0], proj.sy + labelOffset[1]);
    }

    const mid: Vec3 = {
      x: (startNorm.x + endNorm.x) * 0.5,
      y: (startNorm.y + endNorm.y) * 0.5,
      z: (startNorm.z + endNorm.z) * 0.5,
    };
    const midProj = projectNorm(mid);
    ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = titleAxisColor;
    ctx.fillText(axisTitle, midProj.sx + labelOffset[0] * 2.1, midProj.sy + labelOffset[1] * 2.1);
  };

  // Pick the leftmost vertical edge for Z-axis ticks so it stays completely outside the surface silhouette
  const zCandidates: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  let bestZEdge = zCandidates[0];
  let bestZLeftX = Infinity;
  for (const [ex, ey] of zCandidates) {
    const pMid = projectNorm({ x: ex, y: ey, z: 0 });
    if (pMid.sx < bestZLeftX) {
      bestZLeftX = pMid.sx;
      bestZEdge = [ex, ey];
    }
  }

  // Pick the front-most bottom edges (highest sy) for X and Y axis ticks
  const xEdgeY = projectNorm({ x: 0, y: -1, z: -0.75 }).sy >= projectNorm({ x: 0, y: 1, z: -0.75 }).sy ? -1 : 1;
  const yEdgeX = projectNorm({ x: 1, y: 0, z: -0.75 }).sy >= projectNorm({ x: -1, y: 0, z: -0.75 }).sy ? 1 : -1;

  drawAxisTicks({ x: -1, y: xEdgeY, z: -0.75 }, { x: 1, y: xEdgeY, z: -0.75 }, mesh.xRange, options.xLabel || 'x', [0, 15]);
  drawAxisTicks({ x: yEdgeX, y: -1, z: -0.75 }, { x: yEdgeX, y: 1, z: -0.75 }, mesh.yRange, options.yLabel || 'y', [18, 12]);
  drawAxisTicks(
    { x: bestZEdge[0], y: bestZEdge[1], z: -0.75 },
    { x: bestZEdge[0], y: bestZEdge[1], z: 0.75 },
    mesh.zRange,
    options.zLabel || 'z',
    [-22, 0],
  );

  // Draw vertical colorbar legend on the right side for surface meshes
  if (mesh.quads.length > 0 && width >= 300) {
    const barW = 11;
    const barH = Math.min(180, height * 0.52);
    const barX = width - 66;
    const barY = (height - barH) * 0.5;

    for (let py = 0; py < barH; py++) {
      const t = 1 - py / Math.max(1, barH - 1);
      const [r, g, b] = sampleColormapRgb(colormap, t);
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(barX, barY + py, barW, 1.5);
    }

    ctx.strokeStyle = axisLineColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barX, barY);
    ctx.lineTo(barX + barW, barY);
    ctx.lineTo(barX + barW, barY + barH);
    ctx.lineTo(barX, barY + barH);
    ctx.closePath();
    ctx.stroke();

    const zSpan = Math.max(1e-9, mesh.zRange[1] - mesh.zRange[0]);
    const zMid = cleanTickVal((mesh.zRange[0] + mesh.zRange[1]) * 0.5, zSpan);

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatMathCoord(cleanTickVal(mesh.zRange[1], zSpan), 2), barX + barW + 6, barY + 2);
    ctx.fillText(formatMathCoord(zMid, 2), barX + barW + 6, barY + barH * 0.5);
    ctx.fillText(formatMathCoord(cleanTickVal(mesh.zRange[0], zSpan), 2), barX + barW + 6, barY + barH - 2);
  }

  // Return front-to-back order for fast hit-testing
  return hitRegions.reverse();
}

export function pointInQuad2D(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function hitTestMesh3D(px: number, py: number, hitRegions: ProjectedQuadHit[]): Vec3 | null {
  for (let i = 0; i < hitRegions.length; i++) {
    if (pointInQuad2D(px, py, hitRegions[i].poly)) {
      return hitRegions[i].world;
    }
  }
  return null;
}
