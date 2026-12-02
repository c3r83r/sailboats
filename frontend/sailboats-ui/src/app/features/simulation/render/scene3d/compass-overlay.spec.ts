import { Mark } from '../../../../store/simulation/simulation.models';
import { PRIVATE_MARK_COLOR, SHARED_MARK_COLOR } from '../../marks/player-marks';
import {
  bearingToHeading,
  CompassOverlay,
  COMPASS_POINTS,
  COMPASS_BUOY_RANGE,
  COMPASS_FAR_RANGE,
  COMPASS_HARBOURS,
  COMPASS_HARBOUR_MIN,
  COMPASS_NEAR_RANGE,
  compassFade,
  compassHarbours,
  stripOffset,
  viewHeadingDeg,
} from './compass-overlay';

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
    const numerals = texts.filter((t) => !COMPASS_POINTS.some((p) => p.label === t.text));
    expect(numerals.map((t) => t.text)).toEqual(['II', '4']);
    expect(numerals[0].x).toBeCloseTo(400, 6);
    expect(Math.abs(numerals[1].x - 400)).toBeGreaterThan(300);
    expect(fills).toEqual(expect.arrayContaining([SHARED_MARK_COLOR, PRIVATE_MARK_COLOR]));
    compass.dispose();
    expect(host.children.length).toBe(0);
  });

  it('labels the compass points round where the camera looks, turning with the view', () => {
    const host = document.createElement('div');
    const compass = new CompassOverlay(host);
    compass.resize(800, 1);
    const centred = (headingDeg: number) => {
      texts.length = 0;
      compass.draw({ x: 0, y: 0, headingDeg }, [], [], null);
      const labels = texts.filter((t) => COMPASS_POINTS.some((p) => p.label === t.text));
      expect(labels.map((t) => t.text).sort()).toEqual(COMPASS_POINTS.map((p) => p.label).sort());
      return labels.reduce((best, t) => (Math.abs(t.x - 400) < Math.abs(best.x - 400) ? t : best)).text;
    };
    // Simulation headings: 0 = east (+x), 90 = south (+y, down the map), so north is -90.
    expect(centred(-90)).toBe('N');
    expect(centred(270)).toBe('N');
    expect(centred(0)).toBe('E');
    expect(centred(90)).toBe('S');
    expect(centred(180)).toBe('W');
    expect(centred(-45)).toBe('NE');
    expect(centred(135)).toBe('SW');
    // Looking north, east is on the right of the strip and west on the left.
    centred(-90);
    expect(texts.find((t) => t.text === 'E')!.x).toBeGreaterThan(400);
    expect(texts.find((t) => t.text === 'W')!.x).toBeLessThan(400);
    compass.dispose();
  });

  it('converts bearings, strip offsets and the camera direction to headings', () => {
    expect(bearingToHeading(0)).toBe(-90);
    expect(bearingToHeading(90)).toBe(0); // east = +x
    expect(stripOffset(170, -170)).toBeCloseTo(-20, 9);
    expect(stripOffset(-170, 170)).toBeCloseTo(20, 9);
    expect(stripOffset(45, 45)).toBe(0);
    // Scene (x, z) is world (x, y): looking toward -z is looking north.
    expect(viewHeadingDeg(0, -1)).toBeCloseTo(-90, 9);
    expect(viewHeadingDeg(1, 0)).toBeCloseTo(0, 9);
    expect(viewHeadingDeg(-1, 0)).toBeCloseTo(180, 9);
    expect(viewHeadingDeg(0, 0)).toBe(0);
  });
});

describe('compass on big lakes', () => {
  it('leaves every boat of a lake up to LARGE (diagonal ~322 units) as it was', () => {
    expect(Math.hypot(280, 157.5)).toBeLessThan(COMPASS_NEAR_RANGE);
    for (const d of [0, 10, 150, 322]) {
      expect(compassFade(d)).toEqual({ alpha: 1, size: 1 });
    }
  });

  it('fades and shrinks far boats on a mega / giga lake, never to nothing', () => {
    const near = compassFade(COMPASS_NEAR_RANGE + 100);
    const far = compassFade(COMPASS_FAR_RANGE);
    const farther = compassFade(2900); // across a GIGA lake
    expect(near.alpha).toBeLessThan(1);
    expect(far.alpha).toBeLessThan(near.alpha);
    expect(farther).toEqual(far);
    expect(far.alpha).toBeGreaterThan(0.2);
    expect(far.size).toBeGreaterThan(0.5);
    expect(far.size).toBeLessThan(1);
    expect(COMPASS_BUOY_RANGE).toBeGreaterThan(COMPASS_NEAR_RANGE);
  });

  it('points to the nearest harbours beyond the one the player is at', () => {
    const ports = [
      { id: 'here', x: 1010, y: 500 },
      { id: 'a', x: 1200, y: 500 },
      { id: 'b', x: 700, y: 500 },
      { id: 'c', x: 2400, y: 1300 },
      { id: 'd', x: 1000, y: 900 },
    ];
    const marked = compassHarbours(ports, 1000, 500);
    expect(marked.map((p) => p.id)).toEqual(['a', 'b', 'd']);
    expect(marked).toHaveLength(COMPASS_HARBOURS);
    expect(Math.hypot(1010 - 1000, 0)).toBeLessThan(COMPASS_HARBOUR_MIN); // the harbour you are in is not marked
    expect(compassHarbours([], 0, 0)).toEqual([]);
  });
});
