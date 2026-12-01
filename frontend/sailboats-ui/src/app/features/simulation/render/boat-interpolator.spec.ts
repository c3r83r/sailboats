import { BoatState } from '../../../store/simulation/simulation.models';
import { BoatInterpolator, MAX_EXTRAPOLATION_MS } from './boat-interpolator';

const TICK_MS = 50;
const SERVER_EPOCH = 1_764_590_000_000; // server clock (epoch ms) at tick 0
const CLIENT_EPOCH = 7_000; // client performance.now() at tick 0, before network delay
const SPEED = 0.5; // world units per second, along +x
const FRAME_MS = 1000 / 60;

/** Extra delay (ms) of consecutive snapshots: bursts and gaps like Wi-Fi or a mobile hotspot. */
const HOTSPOT_JITTER = [0, 90, 40, 10, 95, 0, 60, 20, 85, 5];

function boat(boatId: string, x: number, heading = 90, y = 5): BoatState {
  return { boatId, x, y, heading, speed: 0, rudder: 0, sailTrim: 0 };
}

interface Delivery {
  serverTime: number;
  boats: BoatState[];
  /** Client time (ms after CLIENT_EPOCH) the snapshot reaches the browser. */
  arrival: number;
}

/**
 * Snapshots of tick 0..count-1 built by `boatsAt(tick)`, each delayed by
 * `delay(tick)` but delivered in order (one TCP stream). Ticks in `dropped`
 * are skipped, as the server's latest-wins send does for a slow client.
 */
function deliver(
  count: number,
  delay: (tick: number) => number,
  boatsAt: (tick: number) => BoatState[] = (n) => [boat('a', (SPEED * n * TICK_MS) / 1000)],
  dropped: ReadonlySet<number> = new Set(),
): Delivery[] {
  const out: Delivery[] = [];
  let previous = -Infinity;
  for (let n = 0; n < count; n++) {
    if (dropped.has(n)) {
      continue;
    }
    const arrival = Math.max(previous, n * TICK_MS + delay(n));
    previous = arrival;
    out.push({ serverTime: SERVER_EPOCH + n * TICK_MS, boats: boatsAt(n), arrival });
  }
  return out;
}

interface RenderedFrame {
  now: number;
  x: number;
  headingRad: number;
  snapped: boolean;
}

/** Runs the render loop at 60 fps; each frame sees the newest snapshot that has arrived. */
function render(deliveries: Delivery[], durationMs: number, useServerTime = true, id = 'a'): RenderedFrame[] {
  const interp = new BoatInterpolator();
  const frames: RenderedFrame[] = [];
  let latest = -1;
  for (let k = 0; k * FRAME_MS <= durationMs; k++) {
    const now = k * FRAME_MS;
    while (latest + 1 < deliveries.length && deliveries[latest + 1].arrival <= now) {
      latest++;
    }
    if (latest < 0) {
      continue;
    }
    const d = deliveries[latest];
    interp.update(d.boats, FRAME_MS / 1000, useServerTime ? d.serverTime : undefined, CLIENT_EPOCH + now);
    const pose = interp.get(id);
    if (pose) {
      frames.push({ now, x: pose.x, headingRad: pose.headingRad, snapped: pose.snapped });
    }
  }
  return frames;
}

/** Largest deviation of the per-frame speed from SPEED, over frames in [fromMs, toMs]. */
function worstSpeedError(frames: RenderedFrame[], fromMs: number, toMs: number): number {
  let worst = 0;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].now < fromMs || frames[i].now > toMs) {
      continue;
    }
    const v = (frames[i].x - frames[i - 1].x) / ((frames[i].now - frames[i - 1].now) / 1000);
    worst = Math.max(worst, Math.abs(v - SPEED));
  }
  return worst;
}

describe('BoatInterpolator', () => {
  it('moves at a uniform speed although snapshots arrive in bursts', () => {
    const deliveries = deliver(200, (n) => HOTSPOT_JITTER[n % HOTSPOT_JITTER.length]);
    const frames = render(deliveries, 9500);

    expect(worstSpeedError(frames, 500, 9500)).toBeLessThan(SPEED * 0.01);
  });

  it('documents the surging of the fallback that chases the newest snapshot', () => {
    const deliveries = deliver(200, (n) => HOTSPOT_JITTER[n % HOTSPOT_JITTER.length]);
    const frames = render(deliveries, 9500, false);

    expect(worstSpeedError(frames, 500, 9500)).toBeGreaterThan(SPEED * 0.25);
  });

  it('keeps gliding through snapshots the server dropped for a slow client', () => {
    const deliveries = deliver(120, () => 20, undefined, new Set([7, 8, 15, 40, 41, 42]));
    const frames = render(deliveries, 5500);

    expect(worstSpeedError(frames, 300, 5500)).toBeLessThan(SPEED * 0.01);
  });

  it('shows the boat a fixed delay behind the server, not at the newest position', () => {
    const deliveries = deliver(100, () => 0);
    const frames = render(deliveries, 4000);
    const last = frames[frames.length - 1];

    // Server time at the last frame is 4000 ms; the display is ~100 ms behind it.
    const shownAtMs = (last.x / SPEED) * 1000;
    expect(shownAtMs).toBeGreaterThan(4000 - 120);
    expect(shownAtMs).toBeLessThan(4000 - 80);
  });

  it('continues on the last velocity for a moment when snapshots stop, then holds', () => {
    const deliveries = deliver(40, () => 0); // last snapshot: tick 39, server time 1950 ms
    const frames = render(deliveries, 4000);
    const lastX = (SPEED * 39 * TICK_MS) / 1000;
    const end = frames[frames.length - 1];

    expect(end.x).toBeCloseTo(lastX + (SPEED * MAX_EXTRAPOLATION_MS) / 1000, 6);
    expect(frames[frames.length - 2].x).toBeCloseTo(end.x, 9); // holding still
  });

  it('snaps on a teleport instead of gliding across the lake', () => {
    const deliveries = deliver(60, () => 10, (n) => [boat('a', n < 30 ? 2 : 20)]);
    const frames = render(deliveries, 3000);

    expect(frames.filter((f) => f.snapped).length).toBe(2); // first sighting + teleport
    expect(frames.some((f) => f.x > 2.001 && f.x < 19.999)).toBe(false);
  });

  it('turns through the shorter arc across north/south', () => {
    // 170° -> 190° (= -170°) over two ticks: the hull must pass 180°, not swing through 0°.
    const deliveries = deliver(40, () => 0, (n) => [boat('a', 1, n < 20 ? 170 : 190)]);
    const frames = render(deliveries, 2000);

    for (const f of frames) {
      expect(Math.cos(f.headingRad)).toBeLessThan(-0.98);
    }
  });

  it('forgets a boat that left the lake', () => {
    const interp = new BoatInterpolator();
    interp.update([boat('a', 1), boat('b', 2)], FRAME_MS / 1000, SERVER_EPOCH, CLIENT_EPOCH);
    interp.update([boat('a', 1)], FRAME_MS / 1000, SERVER_EPOCH + TICK_MS, CLIENT_EPOCH + TICK_MS);

    expect(interp.get('a')).toBeDefined();
    expect(interp.get('b')).toBeUndefined();
  });

  it('starts over when the server clock goes back (restart)', () => {
    const interp = new BoatInterpolator();
    for (let n = 0; n < 20; n++) {
      interp.update([boat('a', n * 0.025)], FRAME_MS / 1000, SERVER_EPOCH + n * TICK_MS, CLIENT_EPOCH + n * TICK_MS);
    }
    // New server instance: its clock is a few seconds behind the old one, boat respawned.
    for (let n = 0; n < 20; n++) {
      interp.update([boat('a', 9)], FRAME_MS / 1000, SERVER_EPOCH - 5000 + n * TICK_MS, CLIENT_EPOCH + 2000 + n * TICK_MS);
    }

    expect(interp.get('a')!.x).toBeCloseTo(9, 9);
  });

  it('ignores a malformed position instead of poisoning the pose with NaN', () => {
    const deliveries = deliver(60, () => 0, (n) => [boat('a', n === 20 ? Number.NaN : (SPEED * n * TICK_MS) / 1000)]);
    const frames = render(deliveries, 2800);

    expect(frames.every((f) => Number.isFinite(f.x))).toBe(true);
    expect(worstSpeedError(frames, 300, 2800)).toBeLessThan(SPEED * 0.01);
  });

  it('falls back to gliding toward the newest snapshot without a server time', () => {
    const interp = new BoatInterpolator();
    interp.update([boat('a', 0)], 0.016, undefined, CLIENT_EPOCH);
    interp.update([boat('a', 1)], 0.016, 0, CLIENT_EPOCH + 16);

    const x = interp.get('a')!.x;
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(1);
  });

  it('moves a kite on the hull timeline: its angles in between, the leading edge the short way round', () => {
    // A kite in a loop: 10 deg of azimuth and 16 deg of leading edge a tick, through +-180.
    const kite = (n: number): BoatState[] => [
      { ...boat('k', 0), kiteAngle: -40 + 10 * n, kiteElevation: 35, kiteHeading: 172 + 16 * n },
    ];
    const interp = new BoatInterpolator();
    const deliveries = deliver(12, () => 0, kite);
    for (const d of deliveries) {
      interp.update(d.boats, 0.016, d.serverTime, CLIENT_EPOCH + d.arrival);
    }
    // Shown RENDER_DELAY_MS (two ticks) behind the newest snapshot, half a tick later: between ticks.
    const last = deliveries[deliveries.length - 1];
    interp.update(last.boats, 0.016, last.serverTime, CLIENT_EPOCH + last.arrival + TICK_MS / 2);
    const pose = interp.get('k')!;
    // Tick 9.5: half way between the snapshots of ticks 9 (50 deg) and 10 (60 deg).
    expect(pose.kiteAngle).toBeCloseTo(-40 + 10 * 9.5, 6);
    expect(pose.kiteElevation).toBeCloseTo(35, 6);
    // 172 + 16 * 9.5 = 324 = -36: wrapped, and reached the short way (between -44 and -28).
    expect(pose.kiteHeading).toBeCloseTo(-36, 6);
    // Not a kite: nothing.
    interp.update([boat('b', 0)], 0.016, last.serverTime + TICK_MS, CLIENT_EPOCH + last.arrival + TICK_MS);
    expect(Number.isNaN(interp.get('b')!.kiteAngle)).toBe(true);
  });
});
