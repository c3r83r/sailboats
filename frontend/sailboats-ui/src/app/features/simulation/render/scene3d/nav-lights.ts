import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { DEG2RAD, clamp01, signedRadDelta } from '../../shared/sim-math';
import { RigParams, VesselDriver } from './boat-visual';
import { ModelResources } from './model-resources';
import { BOAT_SCALE } from './scene-types';

/**
 * Where a class carries its navigation lights, in model units of the boat
 * body (+X bow, +Y up, +Z starboard: world +Z is the map's +y, south, so with
 * the bow along +X the right-hand side is +Z).
 */
export interface NavLightMount {
  /** Sidelights near the bow: green at +z (starboard), red mirrored at -z (port). */
  readonly side: THREE.Vector3;
  /** White stern light. */
  readonly stern: THREE.Vector3;
  /** White masthead (steaming) light forward on the mast: only under engine. */
  readonly masthead: THREE.Vector3;
  /** All-round white anchor light at the masthead. */
  readonly anchor: THREE.Vector3;
  /** Black anchor ball shown by day, hung in the fore-triangle, and its radius (0 = the class shows none). */
  readonly ball: THREE.Vector3;
  readonly ballRadius: number;
  /** A power-driven vessel (the motor yacht): its masthead light burns whenever it is under way. */
  readonly powered?: boolean;
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/**
 * Keelboats, the dinghy and the jet ski carry lights; boards carry none. The
 * jet ski (lights on its pitching deck, see `BoatVisual.lightMount`) has its
 * sidelights on the hood, the stern light on the transom, the steaming and
 * the all-round anchor light on top of the visor ahead of the handlebars, and
 * no rig to hoist an anchor ball in.
 */
export const NAV_LIGHT_MOUNTS: Readonly<Partial<Record<VesselClass, NavLightMount>>> = {
  sloop: { side: v(1.02, 0.46, 0.27), stern: v(-1.17, 0.46, 0), masthead: v(0.3, 3.05, 0), anchor: v(0.25, 3.87, 0), ball: v(0.88, 1.55, 0), ballRadius: 0.07 },
  schooner: { side: v(1.62, 0.8, 0.46), stern: v(-1.9, 0.76, 0), masthead: v(1.12, 3.3, 0), anchor: v(1.05, 4.41, 0), ball: v(2.1, 2.0, 0), ballRadius: 0.1 },
  omega: { side: v(0.72, 0.34, 0.22), stern: v(-0.76, 0.3, 0), masthead: v(0.47, 1.9, 0), anchor: v(0.44, 2.35, 0), ball: v(0.68, 0.9, 0), ballRadius: 0.05 },
  jetski: { side: v(0.4, 0.285, 0.11), stern: v(-0.53, 0.135, 0), masthead: v(0.3, 0.37, 0), anchor: v(0.3, 0.385, 0), ball: v(0.3, 0.385, 0), ballRadius: 0 },
  // Multihulls: on the platform that lifts with a flying hull (sidelights on the bows, the stern light aft).
  catamaran: { side: v(0.82, 0.2, 0.44), stern: v(-0.64, 0.2, 0), masthead: v(0.29, 1.95, 0), anchor: v(0.29, 2.97, 0), ball: v(0.62, 1.15, 0), ballRadius: 0.05 },
  luxcat: { side: v(2.3, 0.62, 1.4), stern: v(-1.9, 0.62, 0), masthead: v(0.44, 5.0, 0), anchor: v(0.42, 7.95, 0), ball: v(1.6, 3.4, 0), ballRadius: 0.12 },
  trimaran: { side: v(4.29, 0.95, 0.45), stern: v(-5.54, 0.72, 0), masthead: v(0.8, 8.5, 0), anchor: v(0.78, 12.98, 0), ball: v(3.6, 5.2, 0), ballRadius: 0.22 },
  // On the pitching deck: sidelights on the hull, the steaming light on the radar mast, no ball.
  motoryacht: {
    side: v(1.527, 0.63, 0.713),
    stern: v(-3.222, 0.56, 0),
    masthead: v(-1.452, 1.36, 0),
    anchor: v(-1.527, 1.55, 0),
    ball: v(-1.527, 1.52, 0),
    ballRadius: 0,
    powered: true,
  },
};

/** Sidelight arc each side of the bow, and the masthead light's half arc (rad): 112.5° (handbook p. 81). */
const SIDE_ARC = 112.5 * DEG2RAD;
/** A lantern's cut-off is not razor sharp: lights fade out over a few degrees past their sector. */
const SECTOR_FADE = 3 * DEG2RAD;
/** Screen size of a light (share of the view height), kept constant with distance like a real point of light. */
const LIGHT_SIZE = 0.02;
/** Lights burn above this `lampsOn`; the anchor ball is hoisted below BALL_MAX (by day). */
const LAMPS_MIN = 0.05;
const BALL_MAX = 0.5;

/** How much of each light an observer sees (0..1). */
export interface NavSectors {
  port: number;
  starboard: number;
  stern: number;
  masthead: number;
}

export function createNavSectors(): NavSectors {
  return { port: 0, starboard: 0, stern: 0, masthead: 0 };
}

// 1 inside a sector (signed angular distance d >= 0 into it), fading to 0 within SECTOR_FADE outside.
function inside(d: number): number {
  return d >= 0 ? 1 : clamp01(1 + d / SECTOR_FADE);
}

/**
 * Light sectors seen from `bearing` (rad): where the observer stands, measured
 * from the bow, + toward starboard. Sidelights show 112.5° from dead ahead to
 * 22.5° abaft the beam on their own side, the stern light the 135° astern,
 * the masthead light the 225° forward (handbook p. 81).
 */
export function navLightSectors(bearing: number, out: NavSectors = createNavSectors()): NavSectors {
  const b = Number.isFinite(bearing) ? signedRadDelta(0, bearing) : 0;
  const a = Math.abs(b);
  out.starboard = inside(Math.min(b, SIDE_ARC - b));
  out.port = inside(Math.min(-b, SIDE_ARC + b));
  out.masthead = inside(SIDE_ARC - a);
  out.stern = inside(a - SIDE_ARC);
  return out;
}

/**
 * Shared parts of the navigation lights: one additive soft-dot sprite
 * material per colour (constant screen size, so a far boat at night is still
 * a point of light) and the anchor ball. Cheap on every quality level: a few
 * sprites per boat, no real light sources.
 */
export class NavLightKit {
  private readonly red: THREE.SpriteMaterial;
  private readonly green: THREE.SpriteMaterial;
  private readonly white: THREE.SpriteMaterial;
  private readonly ballGeo: THREE.BufferGeometry;
  private readonly ballMat: THREE.Material;

  constructor(res: ModelResources) {
    const tex = res.tex(makeLampTexture());
    const lamp = (color: string) =>
      res.mat(
        new THREE.SpriteMaterial({
          map: tex,
          color: new THREE.Color(color),
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          sizeAttenuation: false,
        }),
      );
    this.red = lamp('#ff3a2e');
    this.green = lamp('#3dff86');
    this.white = lamp('#fff7e6');
    this.ballGeo = res.geo(new THREE.SphereGeometry(1, 12, 8));
    this.ballMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#121314'), roughness: 0.7 }), 0.3);
  }

  /** A boat's set of lights (add its group to the boat's body). */
  create(mount: NavLightMount): NavLights {
    const sprite = (mat: THREE.SpriteMaterial, at: THREE.Vector3) => {
      const s = new THREE.Sprite(mat);
      s.position.copy(at);
      s.visible = false;
      return s;
    };
    const port = sprite(this.red, mount.side.clone().setZ(-Math.abs(mount.side.z)));
    const starboard = sprite(this.green, mount.side.clone().setZ(Math.abs(mount.side.z)));
    const stern = sprite(this.white, mount.stern);
    const masthead = sprite(this.white, mount.masthead);
    const anchor = sprite(this.white, mount.anchor);
    const ball = new THREE.Mesh(this.ballGeo, this.ballMat);
    ball.position.copy(mount.ball);
    ball.scale.setScalar(mount.ballRadius);
    ball.visible = false;
    ball.userData['noShadow'] = true;
    const group = new THREE.Group();
    group.add(port, starboard, stern, masthead, anchor, ball);
    return new NavLights(this, group, port, starboard, stern, masthead, anchor, ball, !!mount.powered);
  }

  /** Lamp brightness for this frame (the environment's `lampsOn`, the same for every boat). */
  setLamps(lamps: number): void {
    const o = clamp01(lamps * 1.25);
    this.red.opacity = o;
    this.green.opacity = o;
    this.white.opacity = o;
  }
}

/**
 * One boat's navigation lights (handbook pp. 81–85). Under way at night:
 * red to port and green to starboard over 112.5° each, the white stern light
 * over 135°, and with the engine running the white masthead light over 225°
 * forward. At anchor: one all-round white light at night, a black ball by day.
 * Capsized or sunk: nothing. Which lights show depends on where the camera is
 * relative to the bow (`viewBearing`).
 */
export class NavLights implements VesselDriver {
  private readonly sectors = createNavSectors();

  constructor(
    private readonly kit: NavLightKit,
    readonly group: THREE.Group,
    readonly port: THREE.Sprite,
    readonly starboard: THREE.Sprite,
    readonly stern: THREE.Sprite,
    readonly masthead: THREE.Sprite,
    readonly anchor: THREE.Sprite,
    readonly ball: THREE.Mesh,
    /** Power-driven: the masthead light burns under way whatever `engineOn` says. */
    readonly powered = false,
  ) {}

  update(p: RigParams): void {
    this.kit.setLamps(p.lamps);
    const afloat = !p.sunk && !p.capsized;
    const night = afloat && p.lamps > LAMPS_MIN;
    const anchored = afloat && p.anchored;
    const underWay = night && !p.anchored;
    const s = navLightSectors(p.viewBearing, this.sectors);
    show(this.port, underWay, s.port);
    show(this.starboard, underWay, s.starboard);
    show(this.stern, underWay, s.stern);
    show(this.masthead, underWay && (p.engineOn || this.powered), s.masthead);
    show(this.anchor, night && p.anchored, 1);
    this.ball.visible = anchored && p.lamps < BALL_MAX && this.ball.scale.x > 0;
  }

  /** Everything is shared with the kit: nothing to free per boat. */
  dispose(): void {}
}

function show(sprite: THREE.Sprite, on: boolean, k: number): void {
  sprite.visible = on && k > 0.05;
  if (sprite.visible) {
    // The sprite sits in the boat body (scaled by BOAT_SCALE); its size is a share of the view height.
    sprite.scale.setScalar((LIGHT_SIZE * k) / BOAT_SCALE);
  }
}

/** A point of light: a hot white core with a soft halo (tinted by the material colour). Also used by the lateral marks. */
export function makeLampTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.16, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.36, 'rgba(255, 255, 255, 0.42)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}
