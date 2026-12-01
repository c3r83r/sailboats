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
}

/** Position / heading smoothing rates (1/s) used by both views. */
export const POSE_POSITION_RATE = 9;
export const POSE_HEADING_RATE = 7;

/**
 * Smooths boat poses between the ~20 Hz server snapshots so hulls (and any
 * camera following them) glide instead of freezing for a few render frames and
 * then jumping. Frame-rate independent; snaps on teleports. Shared by the 2D
 * canvas and the 3D scene so both views move identically.
 */
export class BoatInterpolator {
  private readonly poses = new Map<string, BoatPose>();
  private readonly seen = new Set<string>();

  constructor(
    private readonly positionRate = POSE_POSITION_RATE,
    private readonly headingRate = POSE_HEADING_RATE,
    private readonly snapDistance = TELEPORT_SNAP_DIST,
  ) {}

  /** Advances every pose toward the latest snapshot; forgets boats that left. */
  update(boats: readonly BoatState[], dt: number): void {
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
      if (!pose) {
        this.poses.set(boat.boatId, { x: boat.x, y: boat.y, headingRad: targetHead, snapped: true });
        continue;
      }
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
    for (const id of this.poses.keys()) {
      if (!this.seen.has(id)) {
        this.poses.delete(id);
      }
    }
  }

  get(boatId: string): BoatPose | undefined {
    return this.poses.get(boatId);
  }

  clear(): void {
    this.poses.clear();
  }
}
