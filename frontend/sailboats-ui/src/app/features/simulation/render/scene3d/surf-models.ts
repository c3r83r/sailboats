import * as THREE from 'three';
import { clamp, smoothingFactor } from '../../shared/sim-math';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { DEG, LEG, Rider, RiderKit, TORSO, deckDecal } from './board-models';
import { loftBoard } from './hull-loft';
import { ModelResources } from './model-resources';
import { SailShaper, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial } from './vessel-parts';

/**
 * Surfboard and foil board (server: Surfing). The rider lies prone and paddles
 * (arms stroking alternately), pops up into a surf stance across the board
 * when the wave takes it (knees bent, crouching lower into turns), and in a
 * wipeout floats in the water beside the loose board. The foil board carries a
 * mast and a wing under the hull and rises on them, the whole board lifting
 * clear of the water with the server's ride height.
 */
const DECK = 0.045;
/** Model units per metre: a 2.4 m board is about 0.9 units long. */
const FOIL_RISE = 0.2; // a ride height of 0.5 m
const POSE_RATE = 7;
const STROKE_RATE = 5.5;

type SurfKind = 'surfing' | 'foilsurfing';

export class SurfKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rider: RiderKit;
  private readonly length: number;
  private readonly nose: number;
  private readonly tail: number;
  private readonly decalGeo: THREE.BufferGeometry;
  private readonly foilGeos: THREE.BufferGeometry[] = [];
  private readonly foilMat: THREE.Material;
  private readonly vFootA = new THREE.Vector3();
  private readonly vFootB = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vShoulders = new THREE.Vector3();
  private readonly vHandA = new THREE.Vector3();
  private readonly vHandB = new THREE.Vector3();
  private readonly vAxis = new THREE.Vector3(0, 0, 1);

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly vessel: SurfKind,
  ) {
    this.rider = new RiderKit(res);
    this.length = vesselModelLength(vessel);
    this.nose = this.length * 0.5;
    this.tail = this.nose - this.length;
    const foil = vessel === 'foilsurfing';
    const hw = (t: number) =>
      profile(foil ? [[0, 0.06], [0.2, 0.1], [0.5, 0.108], [0.8, 0.085], [0.95, 0.04], [1, 0.01]] : [[0, 0.045], [0.12, 0.09], [0.5, 0.118], [0.8, 0.095], [0.95, 0.045], [1, 0.01]], t);
    const rocker = (t: number) => 0.06 * Math.pow(Math.max(0, (t - 0.7) / 0.3), 2) + 0.02 * Math.pow(Math.max(0, (0.15 - t) / 0.15), 2);
    const top = (t: number) => DECK + rocker(t);
    const bottom = (t: number) => -0.012 + rocker(t) * 1.05;
    this.decalGeo = res.geo(deckDecal(this.tail, this.nose, hw, top, 0.72, 0.97));
    this.foilMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#aab3bb'), roughness: 0.35, metalness: 0.6 }), 1);
    const grp = new THREE.Group();
    const boardMat = res.mat(
      new THREE.MeshStandardMaterial({ color: new THREE.Color(foil ? '#e6eef2' : '#f4efe2'), roughness: 0.3 }),
      0.85,
    );
    grp.add(new THREE.Mesh(res.geo(loftBoard(this.tail, this.nose, hw, top, bottom)), boardMat));
    // A stringer and the tail pad.
    const padMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2f353b'), roughness: 0.9 }), 0.2);
    const pad = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.2, 0.006, 0.12)), padMat);
    pad.position.set(this.tail + 0.16, DECK + 0.004, 0);
    grp.add(pad);
    if (foil) {
      const mast = new THREE.BoxGeometry(0.03, 0.3, 0.014);
      mast.translate(0, -0.15, 0);
      const wing = new THREE.BoxGeometry(0.1, 0.012, 0.42);
      wing.translate(0, -0.3, 0);
      const stab = new THREE.BoxGeometry(0.05, 0.01, 0.16);
      stab.translate(-0.16, -0.3, 0);
      const fuselage = new THREE.BoxGeometry(0.2, 0.02, 0.02);
      fuselage.translate(-0.06, -0.3, 0);
      for (const g of [mast, wing, stab, fuselage]) {
        this.foilGeos.push(res.geo(g));
      }
      const foilGroup = new THREE.Group();
      foilGroup.position.set(this.tail + this.length * 0.46, 0, 0);
      for (const g of this.foilGeos) {
        foilGroup.add(new THREE.Mesh(g, this.foilMat));
      }
      grp.add(foilGroup);
    } else {
      const finMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.4 }), 0.6);
      const finGeo = new THREE.BoxGeometry(0.1, 0.12, 0.01);
      finGeo.translate(0, -0.06, 0);
      for (const z of [-0.05, 0.05]) {
        const fin = new THREE.Mesh(res.geo(finGeo), finMat);
        fin.position.set(this.tail + 0.1, -0.01, z);
        grp.add(fin);
      }
    }
    this.hull = grp;
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const labelY = (DECK + LEG + TORSO) * BOAT_SCALE + 0.32 + (this.vessel === 'foilsurfing' ? FOIL_RISE * BOAT_SCALE : 0);
    const visual = new BoatVisual(this.vessel, hull, highlighted, labelY, 0.25);
    const decalMat = this.res.styleOwned(identityMaterial(boatId), 0.6);
    // Everything that rises on the foil: the board, its nose colour and the rider.
    const raise = new THREE.Group();
    visual.body.remove(hull);
    // The nose colour is the boat's own geometry (freed with it); the hull is shared by the class.
    const decalGeo = this.decalGeo.clone();
    (decalGeo.attributes['position'] as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    raise.add(hull, new THREE.Mesh(decalGeo, decalMat));
    const rider = new Rider(this.rider);
    raise.add(rider.group);
    visual.body.add(raise);
    visual.driver = new SurfDriver(this, raise, rider, decalMat, decalGeo);
    return visual;
  }

  update(d: SurfDriver, p: RigParams): void {
    const state = p.surf ?? 'paddle';
    const foil = this.vessel === 'foilsurfing';
    const k = smoothingFactor(POSE_RATE, p.dt);
    const stand = state === 'riding' ? 1 : 0;
    d.stand += (stand - d.stand) * k;
    d.crouch += (clamp(Math.abs(p.rudder), 0, 1) * (state === 'riding' ? 1 : 0) - d.crouch) * k;
    d.lean += (clamp(p.rudder, -1, 1) - d.lean) * k;
    d.lift += ((foil && state === 'riding' ? p.foilLift : 0) - d.lift) * smoothingFactor(4, p.dt);
    d.fall += ((state === 'wipeout' ? 1 : 0) - d.fall) * smoothingFactor(5, p.dt);
    d.raise.position.set(0, d.lift * FOIL_RISE, 0);
    // The board noses up a little on the foil and rolls into a carve.
    d.raise.rotation.set(d.lean * 0.16 * d.stand + d.fall * 0.5, 0, d.lift * 4 * DEG * (1 - d.fall) - d.fall * 0.2);

    const fa = this.vFootA;
    const fb = this.vFootB;
    const hip = this.vHip;
    const sc = this.vShoulders;
    const axis = this.vAxis;
    const ha = this.vHandA;
    const hb = this.vHandB;
    const rate = clamp(p.speed / 1.2, 0.25, 1);
    d.stroke += p.dt * STROKE_RATE * rate;
    if (d.fall > 0.5) {
      // Wiped out: in the water beside the loose board, an arm up.
      const w = d.lean >= 0 ? 1 : -1;
      axis.set(0, 0, 1);
      fa.set(-0.12, -0.2, 0.3 * w);
      fb.set(-0.2, -0.22, 0.34 * w);
      hip.set(-0.1, -0.12, 0.38 * w);
      sc.set(0.0, -0.06, 0.42 * w);
      ha.set(0.12, 0.08, 0.34 * w);
      hb.set(-0.1, -0.1, 0.5 * w);
    } else if (d.stand < 0.5) {
      // Prone: chest up on the board, arms stroking in turn.
      axis.set(0, 0, 1);
      const s = Math.sin(d.stroke);
      const c = Math.cos(d.stroke);
      fa.set(this.tail + 0.07, DECK + 0.025, 0.035);
      fb.set(this.tail + 0.04, DECK + 0.03, -0.035);
      hip.set(this.tail + 0.2, DECK + 0.05, 0);
      sc.set(this.tail + 0.5, DECK + 0.11, 0);
      ha.set(this.nose * 0.35 + 0.14 * s, DECK + (c > 0 ? 0.0 : 0.06), 0.15);
      hb.set(this.nose * 0.35 - 0.14 * s, DECK + (c > 0 ? 0.06 : 0.0), -0.15);
    } else {
      // Standing across the board in a surf stance, facing the starboard rail; the hips
      // drop and the shoulders lead into a turn.
      axis.set(1, 0, 0);
      const bend = 0.1 + 0.16 * d.crouch;
      const front = this.tail + this.length * 0.58;
      const back = this.tail + this.length * 0.24;
      fa.set(front, DECK + 0.005, 0.02);
      fb.set(back, DECK + 0.005, -0.02);
      hip.set((front + back) / 2 - 0.02, DECK + LEG * 0.95 - bend, -0.02 + d.lean * 0.04);
      sc.set(hip.x + 0.02, hip.y + TORSO * (0.9 - 0.2 * d.crouch), 0.06 * d.crouch + d.lean * 0.1);
      ha.set(hip.x + 0.24, hip.y + TORSO * 0.55, 0.12 + d.lean * 0.06);
      hb.set(hip.x - 0.24, hip.y + TORSO * 0.6, 0.12 + d.lean * 0.1);
    }
    d.rider.pose(this.shaper, fa, fb, hip, sc, axis, ha, hb);
  }
}

class SurfDriver implements VesselDriver {
  /** Smoothed: standing (0 prone .. 1 up), crouch into a turn, lean with the helm, foil lift, fall; stroke phase. */
  stand = 0;
  crouch = 0;
  lean = 0;
  lift = 0;
  fall = 0;
  stroke = 0;

  constructor(
    private readonly kit: SurfKit,
    readonly raise: THREE.Group,
    readonly rider: Rider,
    private readonly decalMat: THREE.Material,
    private readonly decalGeo: THREE.BufferGeometry,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.decalMat.dispose();
    this.decalGeo.dispose();
  }
}
