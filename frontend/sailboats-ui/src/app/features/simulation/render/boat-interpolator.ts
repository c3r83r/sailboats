import { BoatState } from '../../../store/simulation/simulation.models';
import { deg2rad, signedRadDelta, smoothingFactor } from '../shared/sim-math';
import { TELEPORT_SNAP_DIST } from './sim-render-utils';

/** Smoothed display pose of one boat (world units; heading in radians). */
export interface BoatPose {
  x: number;
  y: number;
  headingRad: number;
  /** True on the frame the pose jumped (first sighting or teleport) instead of gliding. */
  snapped: boolean;
  /**
   * A kite on its window (deg: azimuth, elevation, leading edge - as the
   * server sends them), on the same timeline as the hull, so a fast kiteloop
   * stays round. NaN when not a kite or not known.
   */
  kiteAngle: number;
  kiteElevation: number;
  kiteHeading: number;
}

/** Position / heading smoothing rates (1/s) of the fallback used without a server clock. */
export const POSE_POSITION_RATE = 9;
export const POSE_HEADING_RATE = 7;

/**
 * How far (ms) the display runs behind the server: two 50 ms ticks. A snapshot
 * may arrive this much later than the fastest one so far - or be dropped by the
 * server's latest-wins send to a slow client - without the hull stalling.
 */
export const RENDER_DELAY_MS = 100;

/** When snapshots stop coming, a boat keeps its last velocity this long (ms), then holds. */
export const MAX_EXTRAPOLATION_MS = 250;

/**
 * Snapshot history (ms of server time). It also is the window of the clock
 * offset: the least-delayed snapshot of the last 2 s, so a lasting change of
 * network latency is followed within that time.
 */
const HISTORY_MS = 2000;

/**
 * The display clock runs at most this much faster or slower than real time
 * while it converges on the offset, instead of jumping (which would show as a
 * jerk of the hull).
 */
const MAX_CLOCK_SLEW = 0.1;

/** A display clock this far (ms) from its target (first frame, tab back in front) jumps. */
const CLOCK_RESYNC_MS = 250;

/** One boat in one snapshot (heading in radians; kite angles in degrees; NaN when unknown). */
interface Sample {
  x: number;
  y: number;
  h: number;
  ka: number;
  ke: number;
  kh: number;
}

interface Snapshot {
  /** Server time (ms) of the snapshot. */
  t: number;
  /** Client clock minus server clock (ms) when the snapshot was first rendered. */
  offset: number;
  boats: Map<string, Sample>;
}

/**
 * Display poses of all boats, shared by the 2D canvas and the 3D scene so both
 * views move identically.
 *
 * The server sends snapshots at 20 Hz but they reach the browser unevenly: over
 * Wi-Fi or a mobile hotspot they bunch up, and the server skips one when the
 * previous frame to a slow client is still in flight. Chasing the newest
 * position makes the hull surge after every burst and slow down in every gap.
 * Instead the last two seconds of snapshots are kept by server time and each boat is
 * shown where it was {@link RENDER_DELAY_MS} ago, interpolated between the two
 * snapshots around that moment, so motion is uniform however irregular the
 * arrivals are. If the buffer runs dry, boats continue on their last velocity
 * for up to {@link MAX_EXTRAPOLATION_MS}. Teleports (respawn, lake change) snap.
 *
 * Without a server time (missing, 0 or NaN) it falls back to exponential
 * smoothing toward the newest snapshot.
 */
export class BoatInterpolator {
  private readonly poses = new Map<string, BoatPose>();
  private readonly seen = new Set<string>();
  private readonly history: Snapshot[] = [];
  /** Client clock minus server clock (ms) along the fastest recent path. */
  private clockOffset = 0;
  /** Server time shown on the previous frame, and the client time of that frame. */
  private renderTime = Number.NaN;
  private renderedAt = 0;

  constructor(
    private readonly positionRate = POSE_POSITION_RATE,
    private readonly headingRate = POSE_HEADING_RATE,
    private readonly snapDistance = TELEPORT_SNAP_DIST,
    private readonly renderDelayMs = RENDER_DELAY_MS,
    private readonly maxExtrapolationMs = MAX_EXTRAPOLATION_MS,
  ) {}

  /**
   * Advances every pose; call once per render frame with the latest snapshot.
   * Forgets boats that are no longer in `boats`.
   *
   * @param dt frame time (s), used only by the fallback smoothing
   * @param serverTime server clock (ms) of the snapshot `boats` came from
   * @param nowMs monotonic client clock (ms)
   */
  update(boats: readonly BoatState[], dt: number, serverTime?: number, nowMs = performance.now()): void {
    if (serverTime === undefined || !Number.isFinite(serverTime) || serverTime <= 0) {
      this.chase(boats, dt);
      return;
    }
    this.record(boats, serverTime, nowMs);
    const renderTime = this.advanceClock(nowMs);

    this.seen.clear();
    for (const boat of boats) {
      this.seen.add(boat.boatId);
      const target = this.sampleAt(boat.boatId, renderTime);
      if (!target) {
        continue; // never had a valid position: nothing to show yet
      }
      const pose = this.poses.get(boat.boatId);
      if (!pose) {
        this.poses.set(boat.boatId, {
          x: target.x,
          y: target.y,
          headingRad: finiteOr(target.h, 0),
          snapped: true,
          kiteAngle: target.ka,
          kiteElevation: target.ke,
          kiteHeading: target.kh,
        });
        continue;
      }
      pose.snapped = Math.hypot(target.x - pose.x, target.y - pose.y) > this.snapDistance;
      pose.x = target.x;
      pose.y = target.y;
      pose.headingRad = finiteOr(target.h, pose.headingRad);
      pose.kiteAngle = target.ka;
      pose.kiteElevation = target.ke;
      pose.kiteHeading = target.kh;
    }
    this.forgetUnseen();
  }

  get(boatId: string): BoatPose | undefined {
    return this.poses.get(boatId);
  }

  clear(): void {
    this.poses.clear();
    this.resetTimeline();
  }

  /** Stores a snapshot the first frame it is seen and refines the clock offset. */
  private record(boats: readonly BoatState[], serverTime: number, nowMs: number): void {
    const newest = this.history[this.history.length - 1];
    if (newest && serverTime === newest.t) {
      return; // same snapshot as the previous frame
    }
    if (newest && serverTime < newest.t) {
      this.resetTimeline(); // server clock went back (restart, another instance): start over
    }
    const samples = new Map<string, Sample>();
    for (const boat of boats) {
      if (Number.isFinite(boat.x) && Number.isFinite(boat.y)) {
        samples.set(boat.boatId, {
          x: boat.x,
          y: boat.y,
          h: Number.isFinite(boat.heading) ? deg2rad(boat.heading) : NaN,
          ka: finiteOr(boat.kiteAngle, NaN),
          ke: finiteOr(boat.kiteElevation, NaN),
          kh: finiteOr(boat.kiteHeading, NaN),
        });
      }
      // A malformed entry is left out: the boat is interpolated from its neighbours instead.
    }
    this.history.push({ t: serverTime, offset: nowMs - serverTime, boats: samples });
    while (this.history.length > 2 && this.history[0].t < serverTime - HISTORY_MS) {
      this.history.shift();
    }
    // Delays only ever add to the offset, so the smallest one is the closest to
    // the true clock difference; the others are network jitter.
    this.clockOffset = Infinity;
    for (const snap of this.history) {
      this.clockOffset = Math.min(this.clockOffset, snap.offset);
    }
  }

  /**
   * Server time (ms) the boats are shown at this frame (NaN before the first
   * snapshot): the waves are drawn at this same moment, so a boat rides the
   * very surface the server moved it on.
   */
  get clockMs(): number {
    return this.renderTime;
  }

  /** Server time to display this frame: real-time pace, slewed toward the offset target. */
  private advanceClock(nowMs: number): number {
    const target = nowMs - this.clockOffset - this.renderDelayMs;
    const elapsed = nowMs - this.renderedAt;
    if (Number.isFinite(this.renderTime) && elapsed <= 0) {
      return this.renderTime; // called twice in the same frame
    }
    if (!Number.isFinite(this.renderTime) || Math.abs(target - this.renderTime - elapsed) > CLOCK_RESYNC_MS) {
      this.renderTime = target;
    } else {
      const maxSlew = elapsed * MAX_CLOCK_SLEW;
      const drift = target - (this.renderTime + elapsed);
      this.renderTime += elapsed + Math.max(-maxSlew, Math.min(maxSlew, drift));
    }
    this.renderedAt = nowMs;
    return this.renderTime;
  }

  /** Position of a boat at server time `t`: interpolated, extrapolated or held. */
  private sampleAt(boatId: string, t: number): Sample | null {
    // Walk from the newest snapshot back; `after` ends up as the first sample later than t.
    let after: Sample | null = null;
    let afterT = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const snap = this.history[i];
      const sample = snap.boats.get(boatId);
      if (!sample) {
        continue;
      }
      if (snap.t <= t) {
        return after ? this.blend(sample, snap.t, after, afterT, t) : this.extrapolate(boatId, i, sample, t);
      }
      after = sample;
      afterT = snap.t;
    }
    return after; // t precedes the boat's first sample: hold it there
  }

  private blend(a: Sample, ta: number, b: Sample, tb: number, t: number): Sample {
    if (Math.hypot(b.x - a.x, b.y - a.y) > this.snapDistance) {
      return b; // teleported in between: jump, do not glide across the lake
    }
    const k = tb > ta ? (t - ta) / (tb - ta) : 1;
    return {
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
      h: lerpAngle(a.h, b.h, k),
      ka: lerpValue(a.ka, b.ka, k),
      ke: lerpValue(a.ke, b.ke, k),
      kh: lerpDegrees(a.kh, b.kh, k),
    };
  }

  /** Past the newest sample: continue on the velocity between the last two samples. */
  private extrapolate(boatId: string, index: number, last: Sample, t: number): Sample {
    const lastT = this.history[index].t;
    const ahead = Math.min(t - lastT, this.maxExtrapolationMs);
    if (ahead <= 0) {
      return last;
    }
    for (let j = index - 1; j >= 0; j--) {
      const prev = this.history[j].boats.get(boatId);
      if (!prev) {
        continue;
      }
      const span = lastT - this.history[j].t;
      if (span <= 0 || Math.hypot(last.x - prev.x, last.y - prev.y) > this.snapDistance) {
        return last;
      }
      const k = ahead / span;
      return {
        x: last.x + (last.x - prev.x) * k,
        y: last.y + (last.y - prev.y) * k,
        h: lerpAngle(prev.h, last.h, 1 + k),
        // The kite only carries on a little: it may be turning.
        ka: lerpValue(prev.ka, last.ka, 1 + Math.min(k, 1)),
        ke: lerpValue(prev.ke, last.ke, 1 + Math.min(k, 1)),
        kh: lerpDegrees(prev.kh, last.kh, 1 + Math.min(k, 1)),
      };
    }
    return last;
  }

  /** Fallback without a server clock: glide toward the newest snapshot. */
  private chase(boats: readonly BoatState[], dt: number): void {
    const posK = smoothingFactor(this.positionRate, dt);
    const headK = smoothingFactor(this.headingRate, dt);
    this.seen.clear();
    for (const boat of boats) {
      this.seen.add(boat.boatId);
      if (!Number.isFinite(boat.x) || !Number.isFinite(boat.y)) {
        continue; // malformed entry: keep the last good pose rather than poisoning it with NaN
      }
      const pose = this.poses.get(boat.boatId);
      const targetHead = Number.isFinite(boat.heading) ? deg2rad(boat.heading) : pose?.headingRad ?? 0;
      const kiteAngle = finiteOr(boat.kiteAngle, NaN);
      const kiteElevation = finiteOr(boat.kiteElevation, NaN);
      const kiteHeading = finiteOr(boat.kiteHeading, NaN);
      if (!pose) {
        this.poses.set(boat.boatId, {
          x: boat.x,
          y: boat.y,
          headingRad: targetHead,
          snapped: true,
          kiteAngle,
          kiteElevation,
          kiteHeading,
        });
        continue;
      }
      // Without a server clock the kite takes the newest values (the renderers ease them).
      pose.kiteAngle = kiteAngle;
      pose.kiteElevation = kiteElevation;
      pose.kiteHeading = kiteHeading;
      if (Math.hypot(boat.x - pose.x, boat.y - pose.y) > this.snapDistance) {
        pose.x = boat.x;
        pose.y = boat.y;
        pose.headingRad = targetHead;
        pose.snapped = true;
        continue;
      }
      pose.snapped = false;
      pose.x += (boat.x - pose.x) * posK;
      pose.y += (boat.y - pose.y) * posK;
      pose.headingRad += signedRadDelta(pose.headingRad, targetHead) * headK;
    }
    this.forgetUnseen();
  }

  private forgetUnseen(): void {
    for (const id of this.poses.keys()) {
      if (!this.seen.has(id)) {
        this.poses.delete(id);
      }
    }
  }

  private resetTimeline(): void {
    this.history.length = 0;
    this.clockOffset = 0;
    this.renderTime = Number.NaN;
    this.renderedAt = 0;
  }
}

/** Shortest-arc blend of two headings (radians); `k` may exceed 1 to extrapolate. */
function lerpAngle(a: number, b: number, k: number): number {
  if (!Number.isFinite(a)) {
    return b;
  }
  if (!Number.isFinite(b)) {
    return a;
  }
  return a + signedRadDelta(a, b) * k;
}

/** Linear blend that keeps a known value when the other is unknown (NaN). */
function lerpValue(a: number, b: number, k: number): number {
  if (!Number.isFinite(a)) {
    return b;
  }
  if (!Number.isFinite(b)) {
    return a;
  }
  return a + (b - a) * k;
}

/** Shortest-arc blend of two angles in degrees (a kite's leading edge going round in a loop). */
function lerpDegrees(a: number, b: number, k: number): number {
  if (!Number.isFinite(a)) {
    return b;
  }
  if (!Number.isFinite(b)) {
    return a;
  }
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  let v = (a + d * k) % 360;
  if (v > 180) v -= 360;
  else if (v <= -180) v += 360;
  return v;
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
