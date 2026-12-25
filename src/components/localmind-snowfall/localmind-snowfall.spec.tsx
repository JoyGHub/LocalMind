import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindSnowfall } from './localmind-snowfall';
import { computeTargetFlakeCount, computeWindVelocity, createFlakeField, stepFlakes } from './snowfall-engine';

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

  it('scales flake density within safe bounds', () => {
    expect(computeTargetFlakeCount(0, 0)).toBe(0);
    expect(computeTargetFlakeCount(400, 300)).toBe(65);
    expect(computeTargetFlakeCount(1440, 900)).toBe(130);
    expect(computeTargetFlakeCount(3840, 2160)).toBe(185);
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
