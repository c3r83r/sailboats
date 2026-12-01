import { Landmark, Waterway } from '../../../../store/simulation/simulation.models';
import { lateralMarkCharacter, lateralMarkPhase, lightIntensity, lightPhase, lighthouseCharacter } from '../light-character';
import { ROOF_OVERHANG, TownHouse, TownLayout } from '../town-layout';
import { WorldView2D, drawChannelMarkLights, drawChannelMarks, drawLighthouseCharacters, drawLighthouseLights, drawTowns } from './world-features-2d';

/** A 2D context that records the fill colour of every fill() and every fillText(). */
function recordingCtx() {
  const fills: unknown[] = [];
  const texts: string[] = [];
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    fill: () => fills.push(ctx['fillStyle']),
    fillText: (s: string) => texts.push(s),
  };
  for (const m of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'ellipse', 'closePath', 'stroke']) {
    ctx[m] = () => undefined;
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, texts };
}

const view = (time: number, ppu = 40): WorldView2D => ({
  ox: 0,
  oy: 0,
  ppu,
  width: 1200,
  height: 800,
  zoom: 1,
  time,
  shadowX: 0.6,
  shadowY: 0.8,
});

const SEED = 7919;
const LIGHTHOUSE: Landmark = { id: 'lh-1', kind: 'lighthouse', x: 10, y: 8 };

describe('2D lighthouse lights', () => {
  it('stay dark by day: no beams, no glow', () => {
    const { ctx, fills } = recordingCtx();
    for (const t of [0, 0.3, 1, 2.5, 7]) {
      drawLighthouseLights(ctx, [LIGHTHOUSE], view(t), 0, SEED);
      drawLighthouseLights(ctx, [LIGHTHOUSE], view(t), 0.02, SEED);
    }
    expect(fills.length).toBe(0);
  });

  it('flash the light character at night, dark in the eclipses', () => {
    const c = lighthouseCharacter(SEED, LIGHTHOUSE.id);
    const phase = lightPhase(SEED, LIGHTHOUSE.id, c);
    let litFrames = 0;
    let darkFrames = 0;
    for (let t = 0; t < c.period; t += 0.05) {
      const { ctx, fills } = recordingCtx();
      drawLighthouseLights(ctx, [LIGHTHOUSE], view(t), 1, SEED);
      const on = lightIntensity(c, t, phase) > 0.02;
      expect(fills.length > 0).toBe(on);
      if (on) litFrames++;
      else darkFrames++;
    }
    expect(litFrames).toBeGreaterThan(0);
    expect(darkFrames).toBeGreaterThan(0);
  });

  it('print the chart label beside the tower once zoomed in', () => {
    const far = recordingCtx();
    drawLighthouseCharacters(far.ctx, [LIGHTHOUSE], view(0, 20), SEED);
    expect(far.texts).toEqual([]);
    const near = recordingCtx();
    drawLighthouseCharacters(near.ctx, [LIGHTHOUSE], view(0, 80), SEED);
    expect(near.texts).toEqual([lighthouseCharacter(SEED, LIGHTHOUSE.id).label]);
  });
});

describe('2D towns', () => {
  it('draw each roof at the town plan size plus the eaves, like the 3D houses', () => {
    const house: TownHouse = {
      x: 5,
      y: 5,
      angle: 0.3,
      length: 1.42,
      width: 0.93,
      wallHeight: 0.6,
      roofHeight: 0.42,
      storeys: 1,
      roofColor: '#b5553c',
      wallColor: '#efe6d2',
    };
    const town: TownLayout = {
      portId: 'p',
      name: 'Testowo',
      kind: 'town',
      size: 2,
      plazaX: 3,
      plazaY: 3,
      plazaRadius: 0.7,
      radius: 4,
      facing: 0,
      houses: [house],
      pier: null,
    };
    const outlines: number[][] = [];
    const ctx: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1 };
    for (const m of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'arc', 'fill', 'stroke', 'translate', 'rotate', 'fillRect']) {
      ctx[m] = () => undefined;
    }
    ctx['strokeRect'] = (...r: number[]) => outlines.push(r);
    const ppu = 40;
    drawTowns(ctx as unknown as CanvasRenderingContext2D, [town], view(0, ppu));
    expect(outlines.length).toBe(1);
    const [, , w, h] = outlines[0];
    expect(w).toBeCloseTo((house.length + 2 * ROOF_OVERHANG) * ppu, 9);
    expect(h).toBeCloseTo((house.width + 2 * ROOF_OVERHANG) * ppu, 9);
  });
});

describe('2D lateral marks (Polish inland system)', () => {
  it('draws the right-hand (starboard) mark as a red can and the left-hand one as a green cone', () => {
    const way: Waterway = {
      id: 'w',
      from: 'a',
      to: 'b',
      points: [
        { x: 5, y: 10 },
        { x: 5, y: 2 },
      ],
      marks: [
        { x: 5.6, y: 6, side: 'starboard' },
        { x: 4.4, y: 6, side: 'port' },
      ],
    };
    const { ctx, fills } = recordingCtx();
    drawChannelMarks(ctx, [way], view(0));
    // Per mark: shadow, then the body.
    expect(fills.length).toBe(4);
    expect(fills[1]).toBe('#d63a2f');
    expect(fills[3]).toBe('#2ea052');
  });
});

describe('2D lateral mark lights at night (handbook p. 65)', () => {
  const way: Waterway = {
    id: 'w-3',
    from: 'a',
    to: 'b',
    points: [
      { x: 5, y: 10 },
      { x: 5, y: 2 },
    ],
    marks: [
      { x: 5.6, y: 6, side: 'starboard' },
      { x: 4.4, y: 6, side: 'port' },
    ],
  };

  /** Records each glow: its centre and the colours of its gradient stops. */
  function glowCtx() {
    const glows: { x: number; colors: string[] }[] = [];
    const ctx: Record<string, unknown> = {
      fillStyle: '',
      globalCompositeOperation: 'source-over',
      createRadialGradient: (x: number) => {
        const g = { x, colors: [] as string[], addColorStop: (_: number, c: string) => g.colors.push(c) };
        return g;
      },
      fill: () => glows.push(ctx['fillStyle'] as { x: number; colors: string[] }),
    };
    for (const m of ['save', 'restore', 'beginPath', 'arc', 'closePath']) {
      ctx[m] = () => undefined;
    }
    return { ctx: ctx as unknown as CanvasRenderingContext2D, glows };
  }

  it('stays dark by day', () => {
    for (const t of [0, 0.2, 1, 2.5, 3.9]) {
      for (const night of [0, 0.02]) {
        const { ctx, glows } = glowCtx();
        drawChannelMarkLights(ctx, [way], view(t), night, SEED);
        expect(glows.length).toBe(0);
      }
    }
  });

  it('flashes red over the red can and green over the green cone, each by its own phase', () => {
    const v = view(0);
    let red = 0;
    let green = 0;
    for (let t = 0; t < 4; t += 0.05) {
      const { ctx, glows } = glowCtx();
      drawChannelMarkLights(ctx, [way], view(t), 1, SEED);
      way.marks.forEach((m, i) => {
        const c = lateralMarkCharacter(m.side === 'starboard');
        const on = lightIntensity(c, t, lateralMarkPhase(SEED, way.id, i, c)) > 0.02;
        const glow = glows.find((g) => Math.abs(g.x - m.x * v.ppu) < 1e-6);
        expect(!!glow).toBe(on);
        if (glow) {
          const tint = glow.colors[1];
          if (m.side === 'starboard') {
            expect(tint.startsWith('rgba(255, 72, 52')).toBe(true);
            red++;
          } else {
            expect(tint.startsWith('rgba(72, 255, 132')).toBe(true);
            green++;
          }
        }
      });
    }
    // One short flash per 4 s cycle each.
    expect(red).toBeGreaterThan(0);
    expect(green).toBeGreaterThan(0);
    expect(red).toBeLessThan(40);
    expect(green).toBeLessThan(40);
  });
});
