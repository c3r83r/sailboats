import { WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { buildTownLayouts } from '../town-layout';
import { BeachConditions, BeachLife, RiderState, TownPlan, beachLifeFor } from './beach-life';
import { ArchipelagoSpec, GIGA_ARCHIPELAGO, LARGE_ARCHIPELAGO, MEGA_ARCHIPELAGO, OPEN_LAKE, testArchipelago, testMap } from './beach-test-utils';

// The beach life on the biggest lakes (archipelagos like the server's large,
// mega and giga lakes: up to 30 towns, 160 riders) must never cost a frame.
// Building it blocks nothing, and an update - the towns being worked out in
// the background included - keeps to its budget (~1.2 ms, 2 ms at most).
// Measured on the wall clock, with room for a slower CI machine and for the
// odd frame the machine itself pauses (a collection, another process): the
// hitches this guards against (a town planned in one go, every rider's lane
// re-laid at once) come back frame after frame.
// It runs on its own (npm run test:budget, not in npm test): next to a dozen
// other test workers compiling and running, the machine pauses the process
// for 6-70 ms dozens of times a run, and that is what would be measured.

/** Building the beach life of a lake (ms): nothing is worked out there. */
const BUILD_MS = 5;
/** Slower CI machines take this much longer. */
const CI_MARGIN = 1.5;
/** 99 frames in 100 within the budget (ms). */
const FRAME_MS = 2 * CI_MARGIN;
/** Frames over this (ms) are hitches: a handful may be the machine's own pauses. */
const HITCH_MS = 6;
const HITCHES_ALLOWED = 4;
/** No frame ever stalls for longer (ms). */
const STALL_MS = 50;
/** On average a frame costs this little (ms). */
const AVERAGE_MS = 0.5 * CI_MARGIN;
/** The 3D view's reach: riders further off are out of sight. */
const VIEW_RADIUS = 76;
/** Updates per second: each is one step of the riders (as at 30 fps), the background work and seating with it. */
const FPS = 10;
const WINDY = 8;
const CALM = 1.5;

interface Run {
  buildMs: number;
  frames: number[];
  planned: boolean;
  riders: number;
  maxOnWater: number;
  onLand: number;
  /** Seconds after the calm by which everyone was home (NaN: not everyone was), and how many were home three minutes after it. */
  allHomeAfter: number;
  homeBy3Min: number;
  /** Riders who appeared on the water, or vanished, in view (never, after joining). */
  poppedInView: string[];
}

interface Seen {
  visible: boolean;
  state: RiderState;
  x: number;
  y: number;
}

/**
 * Joins a lake as the app does (the views have decoded it and laid out its
 * towns), looking at its middle town: windy for `windyS`, then calm.
 */
function play(map: WorldMap, windyS: number, calmS: number): Run {
  const field = TerrainField.fromGrid(map.grid) as TerrainField;
  buildTownLayouts(map, field);
  const t0 = performance.now();
  const life = beachLifeFor(map) as BeachLife;
  const buildMs = performance.now() - t0;
  const port = map.ports[Math.floor(map.ports.length / 2)];
  const cond: BeachConditions = { windDirection: 75, windStrength: WINDY, daylight: 1, waveHeight: 0.6, viewX: port.x, viewY: port.y, viewRadius: VIEW_RADIUS };
  const inView = (x: number, y: number): boolean => Math.hypot(x - port.x, y - port.y) <= VIEW_RADIUS;
  const frames: number[] = [];
  const seen = new Map<string, Seen>();
  const poppedInView: string[] = [];
  let maxOnWater = 0;
  let onLand = 0;
  let allHomeAfter = Number.NaN;
  let homeBy3Min = 0;
  const start = 500;
  let t = start;
  for (const [wind, seconds] of [[WINDY, windyS], [CALM, calmS]] as const) {
    cond.windStrength = wind;
    for (let k = 0; k < seconds * FPS; k++) {
      t += 1 / FPS;
      const a = performance.now();
      life.update(t, cond);
      frames.push(performance.now() - a);
      let out = 0;
      let away = 0;
      for (const r of life.riders) {
        let s = seen.get(r.id);
        if (!s) {
          s = { visible: r.visible, state: r.state, x: r.x, y: r.y };
          seen.set(r.id, s);
        } else if (s.visible !== r.visible && t - start > 4) {
          // Nobody walks out of thin air or vanishes on screen: they come out of the door and go back in.
          if (r.visible && inView(r.x, r.y) && r.state !== 'walkOut') {
            poppedInView.push(`${r.id} appeared ${r.state}`);
          }
          if (!r.visible && inView(s.x, s.y) && s.state !== 'walkHome') {
            poppedInView.push(`${r.id} vanished ${s.state}`);
          }
        }
        s.visible = r.visible;
        s.state = r.state;
        s.x = r.x;
        s.y = r.y;
        if (r.visible) {
          away++;
        }
        if (r.visible && !r.walking && (r.state === 'ride' || r.state === 'launch' || r.state === 'comeIn')) {
          out++;
          if (field.heightAt(r.x, r.y) > 0.01) {
            onLand++;
          }
        }
      }
      maxOnWater = Math.max(maxOnWater, out);
      if (wind === CALM && away === 0 && Number.isNaN(allHomeAfter)) {
        allHomeAfter = k / FPS;
      }
      if (wind === CALM && k === 180 * FPS) {
        homeBy3Min = life.riders.length - away;
      }
    }
  }
  return { buildMs, frames, planned: life.planned, riders: life.riders.length, maxOnWater, onLand, allHomeAfter, homeBy3Min, poppedInView };
}

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

/** A plan with nothing that depends on the order it was worked out in. */
function strip(plans: readonly TownPlan[]): unknown {
  return plans.map((p) => ({
    town: p.townId,
    area: [p.area.cx, p.area.cy, p.area.r, p.area.planned],
    beach: [p.beach.x, p.beach.y],
    riders: p.riders.map((r) => [r.id, r.vessel, r.house.x, r.house.y, Array.from(r.path), r.entryX, r.entryY, r.seed]),
  }));
}

describe('beach life on the biggest lakes', () => {
  // A hitch of our own comes back every run; the machine being busy elsewhere (another test file, a
  // collection) does not: a failed run is tried again.
  jest.retryTimes(2);

  beforeAll(() => {
    // Warm the code up on a small lake first: what is measured is a running app, not a cold start.
    const life = new BeachLife(testMap(OPEN_LAKE));
    life.planAll();
    for (let k = 0; k < 600; k++) {
      life.update(k / 10, { windDirection: 30, windStrength: k < 300 ? WINDY : CALM });
    }
  });

  const lakes: [string, ArchipelagoSpec, number][] = [
    ['large', LARGE_ARCHIPELAGO, 25],
    ['mega', MEGA_ARCHIPELAGO, 30],
    ['giga', GIGA_ARCHIPELAGO, 100],
  ];
  for (const [name, spec, riders] of lakes) {
    it(`${name} lake: built at once, worked out in the background, every frame within budget, everyone home after the calm`, () => {
      const run = play(testArchipelago(spec), 300, 280);
      expect(run.riders).toBeGreaterThanOrEqual(riders);
      expect(run.buildMs).toBeLessThan(BUILD_MS);
      expect(run.planned).toBe(true); // all of it, a slice a frame
      expect(run.maxOnWater).toBe(run.riders); // the whole lake out in the breeze
      expect(run.onLand).toBe(0);
      expect(quantile(run.frames, 0.99)).toBeLessThan(FRAME_MS);
      expect(run.frames.filter((ms) => ms > HITCH_MS).length).toBeLessThanOrEqual(HITCHES_ALLOWED);
      expect(run.frames.reduce((s, ms) => s + ms, 0) / run.frames.length).toBeLessThan(AVERAGE_MS);
      expect(Math.max(...run.frames)).toBeLessThan(STALL_MS);
      // Home within about three minutes of the calm (those out of sight are hurried; those in view walk
      // all the way), nobody walking out of thin air or vanishing in view.
      expect(run.homeBy3Min).toBeGreaterThanOrEqual(0.9 * run.riders);
      expect(run.allHomeAfter).toBeLessThan(270);
      expect(run.poppedInView).toEqual([]);
    }, 120_000);
  }

  it('plans a lake the same whatever order its towns are worked out in (nearest the view first)', () => {
    const spec = MEGA_ARCHIPELAGO;
    const inOrder = new BeachLife(testArchipelago(spec));
    inOrder.planAll();
    const map = testArchipelago(spec);
    const nearFirst = new BeachLife(map);
    const far = map.ports[map.ports.length - 1];
    for (let k = 0; !nearFirst.planned && k < 100_000; k++) {
      nearFirst.update(k / FPS, { windDirection: 75, windStrength: CALM, viewX: far.x, viewY: far.y, viewRadius: VIEW_RADIUS });
    }
    expect(nearFirst.planned).toBe(true);
    expect(nearFirst.plans.length).toBeGreaterThan(5);
    expect(strip(nearFirst.plans)).toEqual(strip(inOrder.plans));
    expect(nearFirst.riders.map((r) => r.id)).toEqual(inOrder.riders.map((r) => r.id));
  }, 120_000);
});
