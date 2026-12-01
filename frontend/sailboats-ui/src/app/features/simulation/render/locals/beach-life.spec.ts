import { Port, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { TownHouse, buildTownLayouts } from '../town-layout';
import {
  BeachConditions,
  BeachLife,
  BeachObstacle,
  COME_IN_SHARE,
  KITE_MIN_WIND,
  LocalRider,
  RiderPlan,
  RiderState,
  TownPlan,
  WINDSURF_MIN_WIND,
  beachLifeFor,
} from './beach-life';
import { BEACH_MAX_HEIGHT, ShoreDistance, WalkGrid, maxAreaRadius, smoothPath, walkCosts } from './beach-plan';
import {
  LAGOON_LAKE,
  OPEN_LAKE,
  THREE_TOWN_LAKE,
  THREE_TOWN_PORTS,
  TestLake,
  gridFrom,
  testMap,
  testPort,
} from './beach-test-utils';

/** A strong breeze: 20 kn on the HUD (game knots), enough for both. */
const WINDY = 8;
const STEP = 0.1;

interface World {
  life: BeachLife;
  field: TerrainField;
  map: WorldMap;
}

function world(lake: TestLake, ports: Port[] = [testPort()], seed = 77): World {
  const map = testMap(lake, ports, seed);
  const field = TerrainField.fromGrid(map.grid) as TerrainField;
  const life = new BeachLife(map, field, buildTownLayouts(map, field));
  life.planAll();
  return { life, field, map };
}

type Wind = number | ((t: number) => Partial<BeachConditions>);

/** Runs `seconds` at 10 Hz from time `from`; `each` sees every step. Returns the end time. */
function run(life: BeachLife, from: number, seconds: number, wind: Wind, each?: (t: number) => void, boats: readonly BeachObstacle[] = []): number {
  let t = from;
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i++) {
    t += STEP;
    const w = typeof wind === 'number' ? { windStrength: wind } : wind(t);
    life.update(t, { windDirection: 30, windStrength: 0, ...w }, boats);
    each?.(t);
  }
  return t;
}

function planOf(life: BeachLife, r: LocalRider): { rider: RiderPlan; town: TownPlan } {
  for (const town of life.plans) {
    const rider = town.riders.find((p) => p.id === r.id);
    if (rider) {
      return { rider, town };
    }
  }
  throw new Error(`no plan for ${r.id}`);
}

function inside(h: TownHouse, x: number, y: number): boolean {
  const ux = Math.cos(h.angle);
  const uy = Math.sin(h.angle);
  const dx = x - h.x;
  const dy = y - h.y;
  return Math.abs(dx * ux + dy * uy) < h.length / 2 && Math.abs(-dx * uy + dy * ux) < h.width / 2;
}

const ON_WATER: readonly RiderState[] = ['ride', 'comeIn'];

describe('beach life: the plan', () => {
  it('gives every town a group sized by the town, each rider in his own house, kites and windsurfers mixed', () => {
    const { life, map, field } = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    const towns = buildTownLayouts(map, field);
    expect(life.plans.length).toBe(3);
    const bySize: Record<string, [number, number]> = { 'port-south': [5, 6], 'port-north': [2, 2], 'port-west': [3, 4] };
    for (const plan of life.plans) {
      const [lo, hi] = bySize[plan.townId];
      expect(plan.riders.length).toBeGreaterThanOrEqual(lo);
      expect(plan.riders.length).toBeLessThanOrEqual(hi);
      const houses = new Set(plan.riders.map((r) => r.house));
      expect(houses.size).toBe(plan.riders.length);
      const town = towns.find((t) => t.portId === plan.townId);
      for (const r of plan.riders) {
        expect(town?.houses).toContain(r.house);
      }
      const kites = plan.riders.filter((r) => r.vessel === 'kite').length;
      expect(kites).toBeGreaterThanOrEqual(1);
      expect(kites).toBeLessThanOrEqual(plan.riders.length - 1);
    }
    expect(life.riders.length).toBe(life.plans.reduce((n, p) => n + p.riders.length, 0));
  });

  it.each([
    ['with a hill and a lagoon', LAGOON_LAKE, [testPort()]],
    ['with three towns', THREE_TOWN_LAKE, THREE_TOWN_PORTS],
  ])('walks every rider on dry land from his front door to the beach, round the houses and hills (%s)', (_name, lake, ports) => {
    const { life, field, map } = world(lake, ports);
    const houses = buildTownLayouts(map, field).flatMap((t) => t.houses);
    for (const town of life.plans) {
      for (const r of town.riders) {
        const p = r.path;
        const n = p.length / 2;
        expect(n).toBeGreaterThanOrEqual(2);
        // Out of the front door (the +normal wall) ...
        const h = r.house;
        const doorX = h.x - Math.sin(h.angle) * (h.width / 2);
        const doorY = h.y + Math.cos(h.angle) * (h.width / 2);
        expect(Math.hypot(p[0] - doorX, p[1] - doorY)).toBeLessThan(0.2);
        // ... to the sand at the waterline, by the beach.
        const endX = p[2 * n - 2];
        const endY = p[2 * n - 1];
        expect(field.heightAt(endX, endY)).toBeGreaterThan(0);
        expect(field.heightAt(endX, endY)).toBeLessThanOrEqual(BEACH_MAX_HEIGHT * 1.6);
        expect(Math.hypot(endX - town.beach.x, endY - town.beach.y)).toBeLessThan(2);
        const top = Math.max(field.heightAt(p[0], p[1]), field.heightAt(endX, endY));
        for (let k = 1; k < n; k++) {
          const steps = Math.ceil(Math.hypot(p[2 * k] - p[2 * k - 2], p[2 * k + 1] - p[2 * k - 1]) / 0.05);
          for (let s = 0; s <= steps; s++) {
            const x = p[2 * k - 2] + ((p[2 * k] - p[2 * k - 2]) * s) / steps;
            const y = p[2 * k - 1] + ((p[2 * k + 1] - p[2 * k - 1]) * s) / steps;
            expect(field.heightAt(x, y)).toBeGreaterThan(0); // never through the water
            expect(field.heightAt(x, y)).toBeLessThan(top + 0.04); // never up over a rise
            expect(houses.some((other) => inside(other, x, y))).toBe(false); // never through a house
          }
        }
      }
    }
  });

  it('goes round a hill rather than over it', () => {
    // A flat island with a round hill between two points of the shore.
    const grid = gridFrom(30, 20, 0.25, (x, y) => {
      const d = Math.hypot((x - 15) / 10, (y - 10) / 6);
      if (d >= 1) {
        return -0.05;
      }
      return 0.05 + 0.6 * Math.max(0, 1 - Math.hypot(x - 15, y - 10) / 2.5);
    });
    const field = TerrainField.fromGrid(grid) as TerrainField;
    const walk = new WalkGrid(field, 15, 10, 9, []);
    const from = walk.nearestOpen(11, 10, 0.5);
    const to = walk.nearestOpen(19, 10, 0.5);
    const { prev } = walkCosts(walk, to, 100, [from]);
    const raw: number[] = [];
    for (let k = from; k >= 0; k = prev[k]) {
      raw.push(walk.xOf(k), walk.yOf(k));
    }
    const path = smoothPath(walk, raw);
    let top = 0;
    for (let k = 0; k < path.length; k += 2) {
      top = Math.max(top, field.heightAt(path[k], path[k + 1]));
    }
    expect(Math.hypot(path[path.length - 2] - walk.xOf(to), path[path.length - 1] - walk.yOf(to))).toBeLessThan(1e-6);
    expect(top).toBeLessThan(0.2); // the hilltop is 0.65
  });

  it('rides in the lagoon when there is one near the town, else off the open beach', () => {
    const lagoon = world(LAGOON_LAKE).life.plans[0];
    expect(lagoon.area.lagoon).toBe(true);
    const l = LAGOON_LAKE.lagoons![0];
    expect(Math.hypot(lagoon.area.cx - l.x, lagoon.area.cy - l.y)).toBeLessThan(l.radius);
    const openWorld = world(OPEN_LAKE);
    const open = openWorld.life.plans[0];
    expect(open.area.lagoon).toBe(false);
    for (const plan of [lagoon, open]) {
      expect(plan.area.r).toBeGreaterThanOrEqual(1.4);
      expect(plan.area.r).toBeLessThanOrEqual(maxAreaRadius(openWorld.field) + 1e-9);
    }
  });

  it('is the same for the same seeds, different for another port seed', () => {
    const a = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    const b = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    const strip = (p: TownPlan) => ({ ...p, riders: p.riders.map((r) => ({ ...r, path: Array.from(r.path), along: Array.from(r.along) })) });
    expect(b.life.plans.map(strip)).toEqual(a.life.plans.map(strip));
    // Same weather, same clock: the same day on the beach.
    const wind = (t: number) => ({ windStrength: t < 300 ? WINDY : 1, windDirection: 20 + t / 10 });
    run(a.life, 0, 600, wind);
    run(b.life, 0, 600, wind);
    expect(b.life.riders.map((r) => [r.state, r.x, r.y, r.heading])).toEqual(a.life.riders.map((r) => [r.state, r.x, r.y, r.heading]));
    const other = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS.map((p) => ({ ...p, seed: p.seed + 1000 })));
    const pick = (w: World) => w.life.plans.map((p) => p.riders.map((r) => `${r.vessel}@${r.house.x.toFixed(2)},${r.house.y.toFixed(2)}`));
    expect(pick(other)).not.toEqual(pick(a));
  });

  it('shares the beach life of a map between the views and has none without a height map', () => {
    const map = testMap(OPEN_LAKE);
    expect(beachLifeFor(map)).toBe(beachLifeFor(map));
    expect(beachLifeFor(null)).toBeNull();
    expect(beachLifeFor({ ...map, grid: { cols: 2, rows: 2, cell: 1, heights: '' } })).toBeNull();
  });
});

describe('beach life: a day on the beach', () => {
  it('when the wind gets up, they come out of their houses, walk to the beach on land, rig, launch and ride off it', () => {
    const { life, field } = world(LAGOON_LAKE);
    run(life, 0, 5, 1); // calm: everyone at home
    expect(life.riders.every((r) => r.state === 'home' && !r.visible)).toBe(true);
    const seen = new Map<string, Set<RiderState>>(life.riders.map((r) => [r.id, new Set<RiderState>()]));
    const plans = new Map(life.riders.map((r) => [r.id, planOf(life, r)]));
    const firstOut = new Map<string, [number, number]>();
    const shore = ShoreDistance.of(field);
    run(life, 5, 15 * 60, WINDY, () => {
      for (const r of life.riders) {
        seen.get(r.id)?.add(r.state);
        const { rider, town } = plans.get(r.id) as { rider: RiderPlan; town: TownPlan };
        if (r.state === 'walkOut' && !firstOut.has(r.id)) {
          firstOut.set(r.id, [r.x, r.y]);
          expect(Math.hypot(r.x - rider.path[0], r.y - rider.path[1])).toBeLessThan(0.1); // at his own door
        }
        if (r.state === 'walkOut') {
          expect(r.stowed).toBe(true);
          expect(r.walking).toBe(true);
          expect(field.heightAt(r.x, r.y)).toBeGreaterThan(0);
        }
        if (r.state === 'rig') {
          expect(r.ashore).toBe(true);
          expect(Math.hypot(r.x - town.beach.x, r.y - town.beach.y)).toBeLessThan(2);
        }
        if (ON_WATER.includes(r.state)) {
          expect(field.heightAt(r.x, r.y)).toBeLessThan(0);
          expect(r.walking).toBe(false);
          // Within the zone off the beach: never far from the area.
          expect(Math.hypot(r.x - town.area.cx, r.y - town.area.cy)).toBeLessThan(3 * town.area.r + 8);
          expect(shore.at(r.x, r.y)).toBeGreaterThan(0);
        }
      }
    });
    for (const r of life.riders) {
      const states = seen.get(r.id) as Set<RiderState>;
      for (const s of ['walkOut', 'rig', 'launch', 'ride'] as const) {
        expect(states.has(s)).toBe(true);
      }
      expect(r.state).toBe('ride');
    }
  });

  it('rides back and forth across the wind in a loose group, gybing at the ends, at board speeds', () => {
    const { life } = world(OPEN_LAKE);
    const speeds: number[] = [];
    let minGap = Infinity;
    let crossWind = 0;
    let samples = 0;
    const dirChanges = new Map<string, number>();
    const lastSide = new Map<string, number>();
    const windDir = 30;
    run(life, 0, 10 * 60, WINDY, () => {
      const riding = life.riders.filter((r) => r.state === 'ride' && !r.airborne);
      for (const r of riding) {
        speeds.push(r.speed);
        // Off dead downwind, |angle| ~ 90 deg on a reach.
        const off = Math.abs(((((r.heading * 180) / Math.PI - windDir) % 360) + 540) % 360 - 180);
        if (off > 40 && off < 135) {
          crossWind++;
        }
        samples++;
        const side = Math.sign(Math.sin(r.heading - (windDir * Math.PI) / 180));
        if (lastSide.has(r.id) && lastSide.get(r.id) !== side) {
          dirChanges.set(r.id, (dirChanges.get(r.id) ?? 0) + 1);
        }
        lastSide.set(r.id, side);
        for (const o of riding) {
          if (o !== r) {
            minGap = Math.min(minGap, Math.hypot(o.x - r.x, o.y - r.y));
          }
        }
      }
    });
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    expect(mean).toBeGreaterThan(1.2); // planing boards: 5+ m/s ...
    expect(Math.max(...speeds)).toBeLessThanOrEqual(5); // ... never beyond the kite's top speed
    expect(crossWind / samples).toBeGreaterThan(0.7); // reaching; the rest is the gybes
    for (const r of life.riders) {
      expect(dirChanges.get(r.id) ?? 0).toBeGreaterThan(10); // back and forth, many times
    }
    expect(minGap).toBeGreaterThan(0.2); // a loose group: they pass close, but never ride into each other
  });

  it('jumps now and then: kiters send the kite up for metres of air, windsurfers pop off the waves', () => {
    const { life, field } = world(OPEN_LAKE);
    const jumps = { kite: 0, windsurf: 0 };
    const peak = { kite: 0, windsurf: 0 };
    const was = new Map<string, boolean>();
    run(life, 0, 20 * 60, () => ({ windStrength: WINDY, waveHeight: 0.8 }), () => {
      for (const r of life.riders) {
        if (r.airborne && !was.get(r.id)) {
          jumps[r.vessel]++;
        }
        was.set(r.id, r.airborne);
        peak[r.vessel] = Math.max(peak[r.vessel], r.jumpHeight);
        if (r.airborne) {
          expect(field.heightAt(r.x, r.y)).toBeLessThan(0);
          expect(r.landing).toBeNull();
        }
      }
    });
    const kites = life.riders.filter((r) => r.vessel === 'kite').length;
    const boards = life.riders.length - kites;
    // Every rider a few times in 20 minutes, not every few seconds.
    expect(jumps.kite).toBeGreaterThanOrEqual(kites * 3);
    expect(jumps.kite).toBeLessThanOrEqual(kites * 60);
    expect(jumps.windsurf).toBeGreaterThanOrEqual(boards * 3);
    expect(jumps.windsurf).toBeLessThanOrEqual(boards * 75);
    expect(peak.kite).toBeGreaterThan(3); // several metres
    expect(peak.kite).toBeLessThanOrEqual(10);
    expect(peak.windsurf).toBeGreaterThan(0.3);
    expect(peak.windsurf).toBeLessThan(2.5);
  });

  it('never sails onto land, whatever the wind does', () => {
    const { life, field } = world(LAGOON_LAKE);
    let onWater = 0;
    // A full turn of the wind and gusts, for 40 minutes.
    run(life, 0, 40 * 60, (t) => ({ windStrength: 7 + 2.5 * Math.sin(t / 37), windDirection: t / 6.67 }), () => {
      for (const r of life.riders) {
        if (ON_WATER.includes(r.state) || (r.state === 'launch' && !r.walking)) {
          onWater++;
          expect(field.heightAt(r.x, r.y)).toBeLessThan(0);
        }
      }
    });
    expect(onWater).toBeGreaterThan(10000);
  });

  it('kiters need more wind than windsurfers', () => {
    const { life } = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    // 12.5 kn: planing for a windsurf, too little for a kite (local shelter included).
    const breeze = (KITE_MIN_WIND * 0.85 + WINDSURF_MIN_WIND * 1.25) / 2;
    run(life, 0, 20 * 60, breeze);
    for (const r of life.riders) {
      if (r.vessel === 'kite') {
        expect(r.state).toBe('home');
      } else if (life.localWindAt(r.townId) >= WINDSURF_MIN_WIND * 1.15) {
        expect(r.state).toBe('ride');
      }
    }
    expect(life.riders.filter((r) => r.vessel === 'windsurf' && r.state === 'ride').length).toBeGreaterThanOrEqual(3);
  });

  it('when the wind drops they come in one by one and each walks back into his own house', () => {
    const { life, field } = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    run(life, 0, 2, WINDY); // joined while windy: all out
    expect(life.riders.every((r) => r.state === 'ride')).toBe(true);
    const cameIn = new Map<string, number>();
    const lastWalk = new Map<string, [number, number]>();
    run(life, 2, 25 * 60, 1.5, (t) => {
      for (const r of life.riders) {
        if (r.state === 'comeIn' && !cameIn.has(r.id)) {
          cameIn.set(r.id, t);
        }
        if (r.state === 'walkHome') {
          expect(field.heightAt(r.x, r.y)).toBeGreaterThan(0);
          expect(r.stowed).toBe(true);
          lastWalk.set(r.id, [r.x, r.y]);
        }
      }
    });
    for (const r of life.riders) {
      expect(r.state).toBe('home');
      expect(r.visible).toBe(false);
      const { rider } = planOf(life, r);
      const last = lastWalk.get(r.id) as [number, number];
      expect(Math.hypot(last[0] - rider.path[0], last[1] - rider.path[1])).toBeLessThan(0.05); // his own door
    }
    const times = [...cameIn.values()];
    expect(times.length).toBe(life.riders.length);
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(10); // staggered, not all at once
  });

  it('beats back in to the beach when the wind blows off it, and nobody is left out there', () => {
    // The town's beach faces south; wind toward the south (90) blows off the island: the way in is dead upwind.
    const { life, field } = world(OPEN_LAKE);
    const off = (t: number) => ({ windStrength: t < 300 ? WINDY : 1.5, windDirection: 90 });
    let cameIn = 0;
    run(life, 0, 300 + 20 * 60, off, () => {
      for (const r of life.riders) {
        if (ON_WATER.includes(r.state)) {
          expect(field.heightAt(r.x, r.y)).toBeLessThan(0);
        }
        cameIn += r.state === 'wadeIn' ? 1 : 0;
      }
    });
    expect(cameIn).toBeGreaterThan(0);
    expect(life.riders.every((r) => r.state === 'home')).toBe(true);
  });

  it('finds the lanes again after the wind swings right round, and nobody drifts away', () => {
    const { life } = world(OPEN_LAKE);
    const area = life.plans[0].area;
    const zone = Math.min(2.4 * area.r + 3, 3 * area.r + 6);
    let farthest = 0;
    run(life, 0, 5 * 60, () => ({ windStrength: WINDY, windDirection: 0 }));
    run(life, 5 * 60, 8 * 60, () => ({ windStrength: WINDY, windDirection: 180 }), () => {
      for (const r of life.riders) {
        farthest = Math.max(farthest, Math.hypot(r.x - area.cx, r.y - area.cy));
      }
    });
    expect(farthest).toBeLessThan(zone + 6);
    expect(life.riders.every((r) => r.state === 'ride')).toBe(true);
  });

  it('does not flicker in gusts around the thresholds (hysteresis, delays)', () => {
    // Just under what takes them out (but above what brings them in): nobody goes out ...
    const calm = world(OPEN_LAKE);
    const below = WINDSURF_MIN_WIND * 0.92;
    run(calm.life, 0, 15 * 60, below);
    expect(calm.life.riders.every((r) => r.state === 'home')).toBe(true);
    // ... while the windsurfers already out stay out in a wind just as light (above what brings them in).
    const out = world(OPEN_LAKE);
    run(out.life, 0, 1, WINDY);
    const stayIn = WINDSURF_MIN_WIND * 1.12 * COME_IN_SHARE * 1.04;
    expect(stayIn).toBeLessThan(WINDSURF_MIN_WIND);
    run(out.life, 1, 15 * 60, stayIn);
    for (const r of out.life.riders) {
      expect(r.state).toBe(r.vessel === 'windsurf' ? 'ride' : 'home');
    }
    // Gusts and lulls every few seconds around the threshold: a decision or two, no flicker.
    const gusty = world(OPEN_LAKE);
    const changes = new Map<string, number>();
    const last = new Map<string, RiderState>();
    run(gusty.life, 0, 30 * 60, (t) => ({ windStrength: WINDSURF_MIN_WIND * (1 + 0.35 * Math.sign(Math.sin(t / 2.5))) }), () => {
      for (const r of gusty.life.riders) {
        if (last.has(r.id) && last.get(r.id) !== r.state) {
          changes.set(r.id, (changes.get(r.id) ?? 0) + 1);
        }
        last.set(r.id, r.state);
      }
    });
    for (const r of gusty.life.riders) {
      expect(changes.get(r.id) ?? 0).toBeLessThanOrEqual(9); // at most one trip out and home
    }
  });

  it('a player who joins while it is windy finds them already out on the water', () => {
    const { life, field } = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    life.update(1000, { windDirection: 210, windStrength: WINDY });
    for (const r of life.riders) {
      expect(r.state).toBe('ride');
      expect(r.visible).toBe(true);
      expect(field.heightAt(r.x, r.y)).toBeLessThan(0);
    }
    // Between the thresholds only the windsurfers are out.
    const mid = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    mid.life.update(0, { windDirection: 210, windStrength: 5 });
    for (const r of mid.life.riders) {
      if (r.vessel === 'kite') {
        expect(r.state).toBe('home');
      }
    }
  });

  it('stays in the dark: nobody rides at night', () => {
    const { life } = world(OPEN_LAKE);
    life.update(0, { windDirection: 0, windStrength: WINDY, daylight: 0 });
    run(life, 0, 10 * 60, () => ({ windStrength: WINDY, daylight: 0.05 }));
    expect(life.riders.every((r) => r.state === 'home')).toBe(true);
  });

  it('keeps clear of the boats', () => {
    const { life } = world(OPEN_LAKE);
    const area = life.plans[0].area;
    // A yacht hove to in the middle of the riding area, another one sailing through it.
    const boats: (BeachObstacle & { heading: number; speed: number })[] = [
      { x: area.cx, y: area.cy, heading: 0, speed: 0 },
      { x: area.cx - 8, y: area.cy + 1, heading: 0, speed: 1.2 },
    ];
    let minGap = Infinity;
    let minHull = Infinity;
    run(life, 0, 1, WINDY, undefined, boats);
    run(
      life,
      1,
      8 * 60,
      (t) => {
        // The second one sails back and forth across the area (moved before each step, as snapshots come in).
        const moving = boats[1];
        const leg = (t * 1.2) % 32;
        moving.x = area.cx - 8 + (leg < 16 ? leg : 32 - leg);
        moving.heading = leg < 16 ? 0 : 180;
        return { windStrength: WINDY };
      },
      () => {
        for (const r of life.riders) {
          if (r.state === 'ride' && !r.airborne) {
            minGap = Math.min(minGap, Math.hypot(r.x - boats[0].x, r.y - boats[0].y));
            for (const b of boats) {
              // Measured against the hull (1.5 long, 0.55 wide) grown by a board's half length.
              const h = (b.heading * Math.PI) / 180;
              const along = (r.x - b.x) * Math.cos(h) + (r.y - b.y) * Math.sin(h);
              const across = -(r.x - b.x) * Math.sin(h) + (r.y - b.y) * Math.cos(h);
              minHull = Math.min(minHull, Math.hypot(along / 1.05, across / 0.58));
            }
          }
        }
      },
      boats,
    );
    expect(minGap).toBeGreaterThan(1); // a berth round the yacht hove to (her hull reaches 0.75 from her centre)
    expect(minHull).toBeGreaterThan(1); // and never into either hull
  });

  it('has a fixed handful of riders that never grows, and re-seats everyone after a long pause', () => {
    const { life } = world(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    const n = life.riders.length;
    expect(n).toBeLessThanOrEqual(6 * life.plans.length);
    const ids = life.riders.map((r) => r.id);
    let t = run(life, 0, 30 * 60, (s) => ({ windStrength: s % 600 < 300 ? WINDY : 1, windDirection: s / 5 }));
    expect(life.riders.length).toBe(n);
    expect(life.riders.map((r) => r.id)).toEqual(ids);
    expect(new Set(ids).size).toBe(n);
    // A hidden tab: the clock jumps an hour; on the next frame everyone is where the weather says.
    t += 3600;
    life.update(t, { windDirection: 90, windStrength: WINDY });
    expect(life.riders.every((r) => r.state === 'ride')).toBe(true);
    life.update(t + 3600, { windDirection: 90, windStrength: 1 });
    expect(life.riders.every((r) => r.state === 'home')).toBe(true);
    // A clock that goes back does nothing.
    const before = life.riders.map((r) => [r.x, r.y, r.state]);
    life.update(t, { windDirection: 90, windStrength: WINDY });
    expect(life.riders.map((r) => [r.x, r.y, r.state])).toEqual(before);
  });
});

describe('beach life: houses with no beach in reach', () => {
  it('plans no riders for a town with no sandy shore within walking reach', () => {
    // An island all cliffs: the land jumps straight up from the water.
    const grid = gridFrom(30, 20, 0.25, (x, y) => (Math.hypot((x - 15) / 8, (y - 10) / 6) < 1 ? 0.45 : -0.05));
    const map: WorldMap = {
      seed: 1,
      grid,
      ports: [testPort({ x: 15, y: 17.5, landX: 15, landY: 13, size: 2 })],
      waterways: [],
      landmarks: [],
    };
    const field = TerrainField.fromGrid(grid) as TerrainField;
    const towns = buildTownLayouts(map, field);
    expect(towns[0].houses.length).toBeGreaterThan(0);
    const life = new BeachLife(map, field, towns);
    life.planAll();
    expect(life.riders.length).toBe(0);
    expect(() => run(life, 0, 60, WINDY)).not.toThrow();
  });
});
