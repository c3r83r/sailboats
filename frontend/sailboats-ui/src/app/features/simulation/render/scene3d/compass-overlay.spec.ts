import { Mark } from '../../../../store/simulation/simulation.models';
import { PRIVATE_MARK_COLOR, SHARED_MARK_COLOR } from '../../marks/player-marks';
import { CompassOverlay } from './compass-overlay';

describe('CompassOverlay: player marks', () => {
  const texts: { text: string; x: number }[] = [];
  const fills: unknown[] = [];

  beforeAll(() => {
    const ctx: Record<string, unknown> = {
      fillStyle: '',
      strokeStyle: '',
      fill: () => fills.push(ctx['fillStyle']),
      fillText: (text: string, x: number) => texts.push({ text, x }),
    };
    for (const m of ['setTransform', 'clearRect', 'beginPath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'closePath', 'stroke']) {
      ctx[m] = () => undefined;
    }
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  const mark = (id: string, x: number, y: number, shared: boolean, number: number): Mark => ({
    id,
    ownerId: 'user-2',
    ownerName: 'Ola',
    x,
    y,
    number,
    shared,
  });

  it('plots each mark at its bearing with its numeral under the strip', () => {
    texts.length = 0;
    fills.length = 0;
    const host = document.createElement('div');
    const compass = new CompassOverlay(host);
    compass.resize(800, 1);
    // Heading 0 (east): a mark dead ahead sits in the middle, one astern at the edge.
    compass.draw({ x: 0, y: 0, headingDeg: 0 }, [], [], 'user-1', [mark('a', 10, 0, true, 2), mark('b', -10, 0, false, 4)]);
    expect(texts.map((t) => t.text)).toEqual(['II', '4']);
    expect(texts[0].x).toBeCloseTo(400, 6);
    expect(Math.abs(texts[1].x - 400)).toBeGreaterThan(300);
    expect(fills).toEqual(expect.arrayContaining([SHARED_MARK_COLOR, PRIVATE_MARK_COLOR]));
    compass.dispose();
    expect(host.children.length).toBe(0);
  });
});
