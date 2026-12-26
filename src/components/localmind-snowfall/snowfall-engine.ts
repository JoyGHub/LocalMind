import type { EffectiveTheme } from '../../services/theme.service';
import { DEFAULT_SNOWFALL_DENSITY, normalizeSnowfallDensity } from '../../utils/holiday-season';

export type FlakeShape = 'bokehCrisp' | 'bokehSoft' | 'crystalSimple' | 'crystalPlate' | 'crystalDendrite';

interface FlakePaletteTint {
  /** Core RGB triplet, e.g. "248, 250, 255". */
  rgb: string;
  /** Soft outer halo RGB triplet. */
  glow: string;
  /** Inner luminous highlight RGB triplet (especially helpful for icy frost on light backgrounds). */
  highlight: string;
  /** Multiplier applied to flake base opacity. */
  alphaScale: number;
}

interface SpriteEntry {
  canvas: HTMLCanvasElement;
  logicalSize: number;
}

export interface SnowFlake {
  x: number;
  y: number;
  size: number;
  layer: 0 | 1 | 2;
  shape: FlakeShape;
  tintIndex: number;
  baseAlpha: number;
  speedY: number;
  swayAmp: number;
  swayFreq: number;
  swayPhase: number;
  driftBias: number;
  windFactor: number;
  rotation: number;
  rotationSpeed: number;
  twinkleFreq: number;
  twinklePhase: number;
  twinkleStrength: number;
}

const DARK_PALETTE: ReadonlyArray<FlakePaletteTint> = [
  { rgb: '248, 250, 255', glow: '214, 228, 255', highlight: '255, 255, 255', alphaScale: 1.0 },
  { rgb: '220, 234, 255', glow: '186, 210, 252', highlight: '246, 250, 255', alphaScale: 0.96 },
  { rgb: '230, 226, 255', glow: '198, 190, 248', highlight: '250, 248, 255', alphaScale: 0.94 },
];

const LIGHT_PALETTE: ReadonlyArray<FlakePaletteTint> = [
  { rgb: '108, 152, 212', glow: '154, 188, 234', highlight: '242, 248, 255', alphaScale: 1.0 },
  { rgb: '128, 146, 212', glow: '174, 188, 238', highlight: '244, 246, 255', alphaScale: 0.96 },
  { rgb: '96, 138, 198', glow: '146, 180, 224', highlight: '238, 245, 253', alphaScale: 0.92 },
];

const CRYSTAL_SHAPES: ReadonlySet<FlakeShape> = new Set(['crystalSimple', 'crystalPlate', 'crystalDendrite']);

const CRYSTAL_SPRITE_SIZE = 96;
const CRYSTAL_MIP_SIZES: ReadonlyArray<number> = [96, 48, 24, 12];
const CRYSTAL_SHAPE_LIST: ReadonlyArray<FlakeShape> = ['crystalSimple', 'crystalPlate', 'crystalDendrite'];
const BOKEH_RADIUS_RATIO = 0.46;

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pickWeighted<T>(items: ReadonlyArray<readonly [T, number]>): T {
  const total = items.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [item, weight] of items) {
    roll -= weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1][0];
}

export function computeTargetFlakeCount(width: number, height: number, densityPercent: number = DEFAULT_SNOWFALL_DENSITY): number {
  if (width <= 0 || height <= 0) return 0;
  const baseCount = clamp(Math.round((width * height) / 10000), 65, 185);
  const density = normalizeSnowfallDensity(densityPercent);
  return Math.max(1, Math.round((baseCount * density) / 100));
}

export function createFlake(width: number, height: number, scatterVertically: boolean, forceLayer?: 0 | 1 | 2): SnowFlake {
  const layer =
    forceLayer ??
    pickWeighted<0 | 1 | 2>([
      [0, 0.48],
      [1, 0.38],
      [2, 0.14],
    ]);

  const tintIndex = Math.floor(Math.random() * 3);

  let shape: FlakeShape;
  let size: number;
  let baseAlpha: number;
  let speedY: number;
  let swayAmp: number;
  let swayFreq: number;
  let driftBias: number;
  let windFactor: number;
  let rotationSpeed: number;
  let twinkleStrength: number;

  if (layer === 0) {
    shape = pickWeighted<FlakeShape>([
      ['bokehCrisp', 0.72],
      ['bokehSoft', 0.28],
    ]);
    size = shape === 'bokehSoft' ? randomBetween(5.2, 8.8) : randomBetween(3.6, 6.4);
    baseAlpha = randomBetween(0.24, 0.44);
    speedY = randomBetween(14, 28);
    swayAmp = randomBetween(6, 15);
    swayFreq = randomBetween(0.45, 0.9);
    driftBias = randomBetween(-4, 4);
    windFactor = 0.35;
    rotationSpeed = 0;
    twinkleStrength = 0.08;
  } else if (layer === 1) {
    shape = pickWeighted<FlakeShape>([
      ['bokehSoft', 0.4],
      ['crystalSimple', 0.24],
      ['crystalPlate', 0.19],
      ['crystalDendrite', 0.17],
    ]);
    const isCrystal = CRYSTAL_SHAPES.has(shape);
    size = isCrystal ? randomBetween(13, 21) : randomBetween(8, 14.5);
    baseAlpha = isCrystal ? randomBetween(0.46, 0.72) : randomBetween(0.24, 0.42);
    speedY = randomBetween(28, 52);
    swayAmp = randomBetween(14, 28);
    swayFreq = randomBetween(0.55, 1.15);
    driftBias = randomBetween(-6, 6);
    windFactor = 0.72;
    rotationSpeed = isCrystal ? randomBetween(-0.45, 0.45) : 0;
    twinkleStrength = isCrystal ? 0.18 : 0.06;
  } else {
    shape = pickWeighted<FlakeShape>([
      ['bokehSoft', 0.42],
      ['crystalDendrite', 0.36],
      ['crystalPlate', 0.22],
    ]);
    const isCrystal = CRYSTAL_SHAPES.has(shape);
    size = isCrystal ? randomBetween(22, 34) : randomBetween(19, 32);
    baseAlpha = isCrystal ? randomBetween(0.36, 0.58) : randomBetween(0.18, 0.34);
    speedY = randomBetween(50, 82);
    swayAmp = randomBetween(22, 42);
    swayFreq = randomBetween(0.65, 1.25);
    driftBias = randomBetween(-9, 9);
    windFactor = 1.12;
    rotationSpeed = isCrystal ? randomBetween(-0.34, 0.34) : 0;
    twinkleStrength = isCrystal ? 0.24 : 0.08;
  }

  const padding = size + 12;
  const x = randomBetween(-padding * 0.5, width + padding * 0.5);
  const y = scatterVertically ? randomBetween(-padding, height + padding) : -padding - randomBetween(0, height * 0.08);

  return {
    x,
    y,
    size,
    layer,
    shape,
    tintIndex,
    baseAlpha,
    speedY,
    swayAmp,
    swayFreq,
    swayPhase: randomBetween(0, Math.PI * 2),
    driftBias,
    windFactor,
    rotation: randomBetween(0, Math.PI * 2),
    rotationSpeed,
    twinkleFreq: randomBetween(0.8, 2.2),
    twinklePhase: randomBetween(0, Math.PI * 2),
    twinkleStrength,
  };
}

export function createFlakeField(width: number, height: number, densityPercent: number = DEFAULT_SNOWFALL_DENSITY): SnowFlake[] {
  const count = computeTargetFlakeCount(width, height, densityPercent);
  const flakes: SnowFlake[] = [];
  for (let i = 0; i < count; i++) {
    flakes.push(createFlake(width, height, true));
  }
  // Draw far layer first so foreground flakes gently overlap distant ones
  flakes.sort((a, b) => a.layer - b.layer);
  return flakes;
}

export function computeWindVelocity(elapsedSeconds: number): number {
  return Math.sin(elapsedSeconds * 0.14) * 14 + Math.sin(elapsedSeconds * 0.057 + 1.3) * 10 + Math.sin(elapsedSeconds * 0.31 + 2.7) * 3;
}

export function stepFlakes(flakes: SnowFlake[], width: number, height: number, dtSeconds: number, elapsedSeconds: number): void {
  const wind = computeWindVelocity(elapsedSeconds);

  for (let i = 0; i < flakes.length; i++) {
    const flake = flakes[i];
    const sway = Math.sin(elapsedSeconds * flake.swayFreq + flake.swayPhase);
    const flutter = 1 + 0.08 * Math.sin(elapsedSeconds * flake.swayFreq * 1.35 + flake.swayPhase * 0.7);
    const vx = wind * flake.windFactor + sway * flake.swayAmp + flake.driftBias;
    const vy = flake.speedY * flutter;

    flake.x += vx * dtSeconds;
    flake.y += vy * dtSeconds;
    if (flake.rotationSpeed !== 0) {
      flake.rotation += (flake.rotationSpeed + sway * 0.08) * dtSeconds;
    }

    const pad = flake.size + 16;
    if (flake.x < -pad) {
      flake.x = width + pad * 0.9;
    } else if (flake.x > width + pad) {
      flake.x = -pad * 0.9;
    }

    if (flake.y > height + pad) {
      flakes[i] = createFlake(width, height, false, flake.layer);
    }
  }
}

function addBokehGradientStops(
  gradient: CanvasGradient,
  shape: 'bokehCrisp' | 'bokehSoft',
  tint: FlakePaletteTint,
  theme: EffectiveTheme,
): void {
  if (shape === 'bokehCrisp') {
    if (theme === 'dark') {
      gradient.addColorStop(0, `rgba(${tint.highlight}, 0.95)`);
      gradient.addColorStop(0.38, `rgba(${tint.rgb}, 0.78)`);
      gradient.addColorStop(0.7, `rgba(${tint.glow}, 0.28)`);
      gradient.addColorStop(1, `rgba(${tint.glow}, 0)`);
    } else {
      // Solid soft center fading smoothly outward to transparent (no bubble ring)
      gradient.addColorStop(0, `rgba(${tint.rgb}, 0.82)`);
      gradient.addColorStop(0.36, `rgba(${tint.rgb}, 0.52)`);
      gradient.addColorStop(0.68, `rgba(${tint.glow}, 0.2)`);
      gradient.addColorStop(1, `rgba(${tint.glow}, 0)`);
    }
    return;
  }

  if (theme === 'dark') {
    gradient.addColorStop(0, `rgba(${tint.highlight}, 0.78)`);
    gradient.addColorStop(0.28, `rgba(${tint.rgb}, 0.52)`);
    gradient.addColorStop(0.6, `rgba(${tint.glow}, 0.16)`);
    gradient.addColorStop(1, `rgba(${tint.glow}, 0)`);
  } else {
    // Soft translucent mist dot: richest at the center, feathering smoothly outward
    gradient.addColorStop(0, `rgba(${tint.rgb}, 0.62)`);
    gradient.addColorStop(0.28, `rgba(${tint.rgb}, 0.36)`);
    gradient.addColorStop(0.58, `rgba(${tint.glow}, 0.12)`);
    gradient.addColorStop(0.82, `rgba(${tint.glow}, 0.03)`);
    gradient.addColorStop(1, `rgba(${tint.glow}, 0)`);
  }
}

function renderBokehDirect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  drawSize: number,
  shape: 'bokehCrisp' | 'bokehSoft',
  tint: FlakePaletteTint,
  theme: EffectiveTheme,
): void {
  if (typeof ctx.createRadialGradient !== 'function') return;
  const radius = drawSize * BOKEH_RADIUS_RATIO;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  addBokehGradientStops(gradient, shape, tint, theme);
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function drawCrystalHalo(ctx: CanvasRenderingContext2D, radius: number, tint: FlakePaletteTint, theme: EffectiveTheme): void {
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.95);
  if (theme === 'dark') {
    halo.addColorStop(0, `rgba(${tint.highlight}, 0.42)`);
    halo.addColorStop(0.45, `rgba(${tint.glow}, 0.15)`);
    halo.addColorStop(1, `rgba(${tint.glow}, 0)`);
  } else {
    halo.addColorStop(0, `rgba(${tint.highlight}, 0.55)`);
    halo.addColorStop(0.45, `rgba(${tint.glow}, 0.16)`);
    halo.addColorStop(1, `rgba(${tint.glow}, 0)`);
  }
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.95, 0, Math.PI * 2);
  ctx.fill();
}

function drawCrystalSimple(ctx: CanvasRenderingContext2D, center: number, radius: number, tint: FlakePaletteTint, theme: EffectiveTheme): void {
  ctx.save();
  ctx.translate(center, center);
  drawCrystalHalo(ctx, radius, tint, theme);

  const armLength = radius * 0.84;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = `rgba(${tint.rgb}, 0.96)`;

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((Math.PI / 3) * i);

    ctx.lineWidth = radius * 0.1;
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.08);
    ctx.lineTo(0, -armLength);
    ctx.stroke();

    // Crisp single chevron near the upper third
    const branchY = -armLength * 0.58;
    const branchLen = armLength * 0.3;
    ctx.lineWidth = radius * 0.074;
    ctx.beginPath();
    ctx.moveTo(-branchLen * 0.72, branchY - branchLen * 0.62);
    ctx.lineTo(0, branchY);
    ctx.lineTo(branchLen * 0.72, branchY - branchLen * 0.62);
    ctx.stroke();

    // Small diamond glint at tip
    ctx.fillStyle = `rgba(${tint.highlight}, 0.95)`;
    ctx.beginPath();
    ctx.arc(0, -armLength * 0.99, radius * 0.048, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // Luminous frost core
  ctx.fillStyle = `rgba(${tint.highlight}, 0.98)`;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.12, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawCrystalPlate(ctx: CanvasRenderingContext2D, center: number, radius: number, tint: FlakePaletteTint, theme: EffectiveTheme): void {
  ctx.save();
  ctx.translate(center, center);
  drawCrystalHalo(ctx, radius, tint, theme);

  const innerHex = radius * 0.44;
  const outerTip = radius * 0.86;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Inner translucent hexagonal frost plate
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const px = Math.cos(angle) * innerHex;
    const py = Math.sin(angle) * innerHex;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = theme === 'dark' ? `rgba(${tint.glow}, 0.24)` : `rgba(${tint.glow}, 0.22)`;
  ctx.fill();
  ctx.lineWidth = radius * 0.055;
  ctx.strokeStyle = `rgba(${tint.rgb}, 0.9)`;
  ctx.stroke();

  // Concentric inner star ring
  const coreHex = radius * 0.22;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const px = Math.cos(angle) * coreHex;
    const py = Math.sin(angle) * coreHex;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.lineWidth = radius * 0.04;
  ctx.strokeStyle = `rgba(${tint.highlight}, 0.92)`;
  ctx.stroke();

  // Six crisp radiating spear tips with micro side facets
  ctx.strokeStyle = `rgba(${tint.rgb}, 0.96)`;
  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((Math.PI / 3) * i);

    ctx.lineWidth = radius * 0.068;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -outerTip);
    ctx.stroke();

    const tipBranchY = -radius * 0.65;
    const tipBranchLen = radius * 0.2;
    ctx.lineWidth = radius * 0.05;
    ctx.beginPath();
    ctx.moveTo(-tipBranchLen * 0.72, tipBranchY - tipBranchLen * 0.56);
    ctx.lineTo(0, tipBranchY);
    ctx.lineTo(tipBranchLen * 0.72, tipBranchY - tipBranchLen * 0.56);
    ctx.stroke();

    ctx.restore();
  }

  ctx.fillStyle = `rgba(${tint.highlight}, 1)`;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.095, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawCrystalDendrite(ctx: CanvasRenderingContext2D, center: number, radius: number, tint: FlakePaletteTint, theme: EffectiveTheme): void {
  ctx.save();
  ctx.translate(center, center);
  drawCrystalHalo(ctx, radius, tint, theme);

  const armLength = radius * 0.88;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const branchSpecs: ReadonlyArray<readonly [number, number, number]> = [
    [0.32, 0.28, 0.062],
    [0.54, 0.33, 0.056],
    [0.76, 0.21, 0.05],
  ];

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((Math.PI / 3) * i);

    // Primary tapered crystalline arm
    ctx.strokeStyle = `rgba(${tint.rgb}, 0.98)`;
    ctx.lineWidth = radius * 0.08;
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.05);
    ctx.lineTo(0, -armLength);
    ctx.stroke();

    // Fine bright center ridge
    ctx.strokeStyle = `rgba(${tint.highlight}, 0.72)`;
    ctx.lineWidth = radius * 0.025;
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.05);
    ctx.lineTo(0, -armLength * 0.95);
    ctx.stroke();

    // Three pairs of graceful angled V-branches
    ctx.strokeStyle = `rgba(${tint.rgb}, 0.94)`;
    for (const [posFrac, lenFrac, widthFrac] of branchSpecs) {
      const y = -armLength * posFrac;
      const len = armLength * lenFrac;
      const dx = len * 0.76;
      const dy = -len * 0.62;
      ctx.lineWidth = radius * widthFrac;
      ctx.beginPath();
      ctx.moveTo(-dx, y + dy);
      ctx.lineTo(0, y);
      ctx.lineTo(dx, y + dy);
      ctx.stroke();

      // Tiny crystalline feather tick on the middle pair
      if (posFrac > 0.5 && posFrac < 0.6) {
        const subX = dx * 0.55;
        const subY = y + dy * 0.55;
        const tick = len * 0.36;
        ctx.lineWidth = radius * 0.032;
        ctx.beginPath();
        ctx.moveTo(-subX, subY);
        ctx.lineTo(-subX + tick * 0.3, subY - tick * 0.85);
        ctx.moveTo(subX, subY);
        ctx.lineTo(subX - tick * 0.3, subY - tick * 0.85);
        ctx.stroke();
      }
    }

    // Star tip bead
    ctx.fillStyle = `rgba(${tint.highlight}, 0.98)`;
    ctx.beginPath();
    ctx.arc(0, -armLength, radius * 0.042, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // Tiny hexagonal center star
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const px = Math.cos(angle) * radius * 0.16;
    const py = Math.sin(angle) * radius * 0.16;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(${tint.highlight}, 0.95)`;
  ctx.fill();
  ctx.lineWidth = radius * 0.03;
  ctx.strokeStyle = `rgba(${tint.rgb}, 0.9)`;
  ctx.stroke();

  ctx.restore();
}

function applyHighQualitySmoothing(ctx: CanvasRenderingContext2D): void {
  if ('imageSmoothingEnabled' in ctx) {
    ctx.imageSmoothingEnabled = true;
  }
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }
}

function buildCrystalMipChain(baseCanvas: HTMLCanvasElement): SpriteEntry[] {
  const mips: SpriteEntry[] = [{ canvas: baseCanvas, logicalSize: CRYSTAL_SPRITE_SIZE }];
  let previous = baseCanvas;

  for (let i = 1; i < CRYSTAL_MIP_SIZES.length; i++) {
    const mipSize = CRYSTAL_MIP_SIZES[i];
    const mipCanvas = document.createElement('canvas');
    mipCanvas.width = mipSize;
    mipCanvas.height = mipSize;
    const mipCtx = mipCanvas.getContext('2d');
    if (!mipCtx || typeof mipCtx.drawImage !== 'function') break;
    applyHighQualitySmoothing(mipCtx);
    mipCtx.drawImage(previous, 0, 0, mipSize, mipSize);
    mips.push({ canvas: mipCanvas, logicalSize: mipSize });
    previous = mipCanvas;
  }

  return mips;
}

function buildCrystalSpriteMips(shape: FlakeShape, tint: FlakePaletteTint, theme: EffectiveTheme): SpriteEntry[] | null {
  if (typeof document === 'undefined' || !CRYSTAL_SHAPES.has(shape)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = CRYSTAL_SPRITE_SIZE;
  canvas.height = CRYSTAL_SPRITE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.createRadialGradient !== 'function') return null;

  const center = CRYSTAL_SPRITE_SIZE / 2;
  const radius = CRYSTAL_SPRITE_SIZE * 0.46;

  switch (shape) {
    case 'crystalSimple':
      drawCrystalSimple(ctx, center, radius, tint, theme);
      break;
    case 'crystalPlate':
      drawCrystalPlate(ctx, center, radius, tint, theme);
      break;
    case 'crystalDendrite':
      drawCrystalDendrite(ctx, center, radius, tint, theme);
      break;
    default:
      return null;
  }

  return buildCrystalMipChain(canvas);
}

export class SnowfallSpriteAtlas {
  private sprites = new Map<string, SpriteEntry[]>();
  private palette: ReadonlyArray<FlakePaletteTint> = DARK_PALETTE;
  public theme: EffectiveTheme = 'dark';

  constructor(theme: EffectiveTheme) {
    this.rebuild(theme);
  }

  rebuild(theme: EffectiveTheme): void {
    this.theme = theme;
    this.palette = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
    this.sprites.clear();

    for (const shape of CRYSTAL_SHAPE_LIST) {
      for (let i = 0; i < this.palette.length; i++) {
        const mips = buildCrystalSpriteMips(shape, this.palette[i], theme);
        if (mips) {
          this.sprites.set(`${shape}:${i}`, mips);
        }
      }
    }
  }

  getSpriteMips(shape: FlakeShape, tintIndex: number): ReadonlyArray<SpriteEntry> | undefined {
    return this.sprites.get(`${shape}:${tintIndex}`);
  }

  getSprite(shape: FlakeShape, tintIndex: number, targetPixelSize: number = CRYSTAL_SPRITE_SIZE): SpriteEntry | undefined {
    const mips = this.sprites.get(`${shape}:${tintIndex}`);
    if (!mips || mips.length === 0) return undefined;

    // mips are ordered largest -> smallest (96, 48, 24, 12); choose the smallest mip >= targetPixelSize
    let chosen = mips[0];
    for (let i = mips.length - 1; i >= 0; i--) {
      if (mips[i].logicalSize >= targetPixelSize) {
        chosen = mips[i];
        break;
      }
    }
    return chosen;
  }

  getPaletteTint(tintIndex: number): FlakePaletteTint {
    return this.palette[tintIndex] ?? this.palette[0];
  }

  getAlphaScale(tintIndex: number): number {
    return this.palette[tintIndex]?.alphaScale ?? 1;
  }
}

export function renderFlakes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  flakes: ReadonlyArray<SnowFlake>,
  atlas: SnowfallSpriteAtlas,
  elapsedSeconds: number,
  animateTwinkle: boolean,
  dpr: number = 1,
): void {
  ctx.clearRect?.(0, 0, width, height);
  applyHighQualitySmoothing(ctx);

  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;

  for (let i = 0; i < flakes.length; i++) {
    const flake = flakes[i];
    const twinkleWave = animateTwinkle ? Math.sin(elapsedSeconds * flake.twinkleFreq + flake.twinklePhase) : 0;
    const twinkleMultiplier = 1 + twinkleWave * flake.twinkleStrength;
    const alpha = clamp(flake.baseAlpha * atlas.getAlphaScale(flake.tintIndex) * twinkleMultiplier, 0.05, 0.92);
    const isCrystal = CRYSTAL_SHAPES.has(flake.shape);
    const drawSize = flake.size * (1 + (twinkleWave > 0.65 && isCrystal ? (twinkleWave - 0.65) * 0.14 : 0));

    ctx.globalAlpha = alpha;
    if (!isCrystal) {
      renderBokehDirect(ctx, flake.x, flake.y, drawSize, flake.shape as 'bokehCrisp' | 'bokehSoft', atlas.getPaletteTint(flake.tintIndex), atlas.theme);
      continue;
    }

    const sprite = atlas.getSprite(flake.shape, flake.tintIndex, drawSize * safeDpr);
    if (!sprite) continue;
    const half = drawSize / 2;

    if (flake.rotationSpeed !== 0) {
      ctx.save();
      ctx.translate(flake.x, flake.y);
      ctx.rotate(flake.rotation);
      ctx.drawImage(sprite.canvas, -half, -half, drawSize, drawSize);
      ctx.restore();
    } else {
      ctx.drawImage(sprite.canvas, flake.x - half, flake.y - half, drawSize, drawSize);
    }
  }

  ctx.globalAlpha = 1;
}
