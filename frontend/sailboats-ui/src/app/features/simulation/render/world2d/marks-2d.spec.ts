import { Mark } from '../../../../store/simulation/simulation.models';
import { PRIVATE_MARK_COLOR, SHARED_MARK_COLOR } from '../../marks/player-marks';
import { drawPlayerMarkLights, drawPlayerMarks, markRadiusPx, pickOwnMark, screenToWorld } from './marks-2d';
import { WorldView2D } from './world-features-2d';

const ME = 'user-1';

const mark = (id: string, x: number, y: number, shared: boolean, ownerId = ME, number = 1): Mark => ({
  id,
  ownerId,
  ownerName: ownerId === ME ? 'Ala' : 'Ola',
  x,
  y,
  number,
  shared,
});

const view = (ppu = 40, ox = 0, oy = 0, time = 0): WorldView2D => ({
  ox,
  oy,
  ppu,
  width: 1200,
  height: 800,
  zoom: 1,
  time,
  shadowX: 0.6,
  shadowY: 0.8,
});

/** A 2D context recording the fill colour of each fill() and every fillText(). */
function recordingCtx() {
  const fills: unknown[] = [];
  const texts: string[] = [];
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    globalCompositeOperation: 'source-over',
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    fill: () => fills.push(ctx['fillStyle']),
    fillText: (s: string) => texts.push(s),
  };
  for (const m of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'arc', 'ellipse', 'closePath', 'stroke']) {
    ctx[m] = () => undefined;
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, texts };
}

describe('2D player marks: picking with the mouse', () => {
  it('maps a canvas point back to the world through the view transform', () => {
    const v = view(40, -120, 35);
    const p = screenToWorld(v, 280, 195);
    expect(p.x).toBeCloseTo(10, 9);
    expect(p.y).toBeCloseTo(4, 9);
    // ...and a world point drawn at (ox + x * ppu, oy + y * ppu) comes back where it was.
    const q = screenToWorld(v, v.ox + 7.25 * v.ppu, v.oy + 2.5 * v.ppu);
    expect(q.x).toBeCloseTo(7.25, 9);
    expect(q.y).toBeCloseTo(2.5, 9);
  });

  it('right click finds our own mark under the pointer, within its drawn size plus a margin', () => {
    const v = view(40, 100, 50);
    const mine = mark('mine', 5, 5, false);
    const at = { x: v.ox + 5 * v.ppu, y: v.oy + 5 * v.ppu };
    expect(pickOwnMark([mine], ME, v, at.x, at.y)?.id).toBe('mine');
    const reach = markRadiusPx(false, v.ppu) + 6;
    expect(pickOwnMark([mine], ME, v, at.x + reach - 0.5, at.y)?.id).toBe('mine');
    expect(pickOwnMark([mine], ME, v, at.x + reach + 0.5, at.y)).toBeNull();
  });

  it('never picks another player\'s mark and takes the nearest of ours', () => {
    const v = view(40);
    const theirs = mark('theirs', 5, 5, true, 'user-2');
    const a = mark('a', 5.1, 5, true);
    const b = mark('b', 5.3, 5, false);
    expect(pickOwnMark([theirs], ME, v, 200, 200)).toBeNull();
    expect(pickOwnMark([theirs, b, a], ME, v, 200, 200)?.id).toBe('a');
    expect(pickOwnMark([a], null, v, 204, 200)).toBeNull();
  });

  it('keeps the buoys a readable size when zoomed far out', () => {
    expect(markRadiusPx(true, 2)).toBeGreaterThanOrEqual(6);
    expect(markRadiusPx(false, 2)).toBeGreaterThanOrEqual(4.5);
    expect(markRadiusPx(true, 2)).toBeGreaterThan(markRadiusPx(false, 2));
    expect(markRadiusPx(true, 200)).toBeCloseTo(0.16 * 200, 9);
  });
});

describe('2D player marks: drawing', () => {
  it('draws shared marks yellow with their Roman numeral and owner, private ones violet with their number', () => {
    const { ctx, fills, texts } = recordingCtx();
    drawPlayerMarks(ctx, [mark('s', 5, 5, true, 'user-2', 2), mark('p', 8, 5, false, ME, 7)], view(40));
    expect(fills).toContain(SHARED_MARK_COLOR);
    expect(fills).toContain(PRIVATE_MARK_COLOR);
    expect(texts).toEqual(['II', 'Ola', '7']);
  });

  it('skips marks far off screen', () => {
    const { ctx, texts } = recordingCtx();
    drawPlayerMarks(ctx, [mark('s', 500, 500, true)], view(40));
    expect(texts).toEqual([]);
  });

  it('lights them only at night', () => {
    const marks = [mark('s', 5, 5, true), mark('p', 8, 5, false)];
    const day = recordingCtx();
    drawPlayerMarkLights(day.ctx, marks, view(40), 0);
    drawPlayerMarkLights(day.ctx, marks, view(40), 0.02);
    expect(day.fills.length).toBe(0);
    const night = recordingCtx();
    drawPlayerMarkLights(night.ctx, marks, view(40), 1);
    expect(night.fills.length).toBe(2);
  });
});
