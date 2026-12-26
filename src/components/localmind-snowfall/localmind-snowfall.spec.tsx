import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindSnowfall } from './localmind-snowfall';
import {
  computeTargetFlakeCount,
  computeWindVelocity,
  createFlakeField,
  renderFlakes,
  SnowfallSpriteAtlas,
  stepFlakes,
  type SnowFlake,
} from './snowfall-engine';

function createMockCanvasContext() {
  const stops: Array<[number, string]> = [];
  const gradient = {
    addColorStop: jest.fn((offset: number, color: string) => {
      stops.push([offset, color]);
    }),
  };

  return {
    ctx: {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      globalAlpha: 1,
      fillStyle: '' as string | CanvasGradient,
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt' as CanvasLineCap,
      lineJoin: 'miter' as CanvasLineJoin,
      clearRect: jest.fn(),
      createRadialGradient: jest.fn(() => gradient),
      fillRect: jest.fn(),
      drawImage: jest.fn(),
      save: jest.fn(),
      restore: jest.fn(),
      translate: jest.fn(),
      rotate: jest.fn(),
      beginPath: jest.fn(),
      closePath: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      arc: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
    } as unknown as CanvasRenderingContext2D,
    stops,
  };
}

describe('localmind-snowfall', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not mount a canvas when inactive', async () => {
    const page = await newSpecPage({
      components: [LocalMindSnowfall],
      html: '<localmind-snowfall></localmind-snowfall>',
    });

    expect(page.root!.shadowRoot!.querySelector('canvas')).toBeNull();
    page.rootInstance.disconnectedCallback();
  });

  it('mounts and unmounts the canvas when active toggles', async () => {
    const page = await newSpecPage({
      components: [LocalMindSnowfall],
      html: '<localmind-snowfall active></localmind-snowfall>',
    });

    expect(page.root!.shadowRoot!.querySelector('canvas.snowfall-canvas')).not.toBeNull();

    page.root!.active = false;
    await page.waitForChanges();
    expect(page.rootInstance.visible).toBe(false);

    await new Promise(resolve => setTimeout(resolve, 750));
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('canvas')).toBeNull();
    page.rootInstance.disconnectedCallback();
  });

  it('scales flake density within safe bounds and by density percentage', () => {
    expect(computeTargetFlakeCount(0, 0)).toBe(0);
    expect(computeTargetFlakeCount(400, 300)).toBe(65);
    expect(computeTargetFlakeCount(1440, 900)).toBe(130);
    expect(computeTargetFlakeCount(3840, 2160)).toBe(185);
    expect(computeTargetFlakeCount(1440, 900, 50)).toBe(65);
    expect(computeTargetFlakeCount(1440, 900, 200)).toBe(260);
    expect(computeTargetFlakeCount(1440, 900, 10)).toBe(33); // clamped to 25%
    expect(computeTargetFlakeCount(1440, 900, 400)).toBe(325); // clamped to 250%
  });

  it('builds 2x crystal mipmaps (96, 48, 24, 12) and omits bokeh sprites', () => {
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName) as any;
      if (tagName.toLowerCase() === 'canvas') {
        el.getContext = () => createMockCanvasContext().ctx;
      }
      return el;
    }) as typeof document.createElement);

    const atlas = new SnowfallSpriteAtlas('dark');

    expect(atlas.getSprite('bokehCrisp', 0)).toBeUndefined();
    expect(atlas.getSprite('bokehSoft', 0)).toBeUndefined();

    const mips = atlas.getSpriteMips('crystalDendrite', 0);
    expect(mips?.map(m => m.logicalSize)).toEqual([96, 48, 24, 12]);

    expect(atlas.getSprite('crystalDendrite', 0, 10)?.logicalSize).toBe(12);
    expect(atlas.getSprite('crystalDendrite', 0, 13)?.logicalSize).toBe(24);
    expect(atlas.getSprite('crystalDendrite', 0, 26)?.logicalSize).toBe(48);
    expect(atlas.getSprite('crystalDendrite', 0, 68)?.logicalSize).toBe(96);
    expect(atlas.getSprite('crystalDendrite', 0, 140)?.logicalSize).toBe(96);
  });

  it('renders bokeh analytically at subpixel coordinates and crystals with high-quality mipmaps', () => {
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName) as any;
      if (tagName.toLowerCase() === 'canvas') {
        el.getContext = () => createMockCanvasContext().ctx;
      }
      return el;
    }) as typeof document.createElement);

    const atlas = new SnowfallSpriteAtlas('dark');
    const { ctx } = createMockCanvasContext();

    const flakes: SnowFlake[] = [
      {
        x: 100.35,
        y: 50.75,
        size: 5,
        layer: 0,
        shape: 'bokehCrisp',
        tintIndex: 0,
        baseAlpha: 0.35,
        speedY: 20,
        swayAmp: 8,
        swayFreq: 0.5,
        swayPhase: 0,
        driftBias: 0,
        windFactor: 0.35,
        rotation: 0,
        rotationSpeed: 0,
        twinkleFreq: 1,
        twinklePhase: 0,
        twinkleStrength: 0,
      },
      {
        x: 200,
        y: 120,
        size: 16,
        layer: 1,
        shape: 'crystalSimple',
        tintIndex: 0,
        baseAlpha: 0.6,
        speedY: 40,
        swayAmp: 12,
        swayFreq: 0.7,
        swayPhase: 0,
        driftBias: 0,
        windFactor: 0.72,
        rotation: 0,
        rotationSpeed: 0,
        twinkleFreq: 1,
        twinklePhase: 0,
        twinkleStrength: 0,
      },
    ];

    renderFlakes(ctx, 400, 300, flakes, atlas, 0, false, 2);

    expect(ctx.imageSmoothingEnabled).toBe(true);
    expect(ctx.imageSmoothingQuality).toBe('high');
    const expectedRadius = 5 * 0.46;
    expect(ctx.createRadialGradient).toHaveBeenCalledWith(100.35, 50.75, 0, 100.35, 50.75, expectedRadius);
    expect(ctx.fillRect).toHaveBeenCalledWith(100.35 - expectedRadius, 50.75 - expectedRadius, expectedRadius * 2, expectedRadius * 2);

    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const drawnCanvas = (ctx.drawImage as jest.Mock).mock.calls[0][0] as HTMLCanvasElement;
    // 16px * dpr 2 = 32px -> smallest mip >= 32 is 48
    expect(drawnCanvas.width).toBe(48);
  });

  it('steps flakes with organic wind and respawns flakes past the bottom edge', () => {
    const flakes = createFlakeField(1280, 720);
    expect(flakes.length).toBeGreaterThanOrEqual(50);
    // Sorted far-to-near so foreground flakes overlap distant ones
    for (let i = 1; i < flakes.length; i++) {
      expect(flakes[i].layer).toBeGreaterThanOrEqual(flakes[i - 1].layer);
    }

    const first = flakes[0];
    const initialY = first.y;
    stepFlakes(flakes, 1280, 720, 0.05, 2.0);
    expect(first.y).toBeGreaterThan(initialY);
    expect(Number.isFinite(computeWindVelocity(2.0))).toBe(true);

    // Force a flake past the bottom edge and verify respawn near the top
    const targetLayer = flakes[flakes.length - 1].layer;
    flakes[flakes.length - 1].y = 900;
    stepFlakes(flakes, 1280, 720, 0.05, 2.05);
    expect(flakes[flakes.length - 1].y).toBeLessThan(0);
    expect(flakes[flakes.length - 1].layer).toBe(targetLayer);
  });
});
