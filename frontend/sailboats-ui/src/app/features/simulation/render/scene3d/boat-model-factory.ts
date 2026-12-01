import * as THREE from 'three';
import { clamp01, hueFromId } from '../../shared/sim-math';
import { BOAT_SCALE } from './scene-types';

// Hull lines (local units: +X = bow, +Y = up, +Z = port).
const STATIONS = 20; // stations along the length
const SECTION_POINTS = 13; // points across each U-shaped section
const X_STERN = -1.2;
const X_BOW = 1.42;
const COCKPIT_AFT = -1.06;
const COCKPIT_FWD = -0.3;
const COCKPIT_HALF_WIDTH = 0.22;

// Rig geometry (rig-local space).
const MAST_X = 0.25;
const BOOM_Y = 0.62;
const BOOM_LENGTH = 1.25;
const MAIN_HEAD_RISE = 2.9;
const JIB_TACK = new THREE.Vector3(1.3, 0.55, 0);
const JIB_FULL_HEAD = new THREE.Vector3(0.28, 3.55, 0);
const JIB_FOOT = 0.72;
const JIB_CLEW_Y = 0.82;
const MAINSHEET_TRAVELLER = new THREE.Vector3(-1.05, 0.42, 0);
const JIB_FAIRLEAD_X = -0.05;
const JIB_FAIRLEAD_Y = 0.46;
const JIB_FAIRLEAD_Z = 0.32;
const MAIN_SEGMENTS: [number, number] = [8, 14];
const JIB_SEGMENTS: [number, number] = [6, 12];

/** Emissive tint marking the player's own hull. */
const PLAYER_HULL_GLOW = '#3a2e00';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Sail / spar state for one frame, already resolved from helm or snapshot. */
export interface RigParams {
  mainDeploy: number;
  mainSheet: number;
  jibDeploy: number;
  jibSheet: number;
  mainLuff: boolean;
  jibLuff: boolean;
  /** Side the jib is sheeted to (+1 / -1). */
  jibSide: number;
  /** Leeward side (+1 / -1). */
  lee: number;
  gust: number;
  /** 0.35 close-hauled .. 1.2 dead run: how full the sails are cut. */
  camberScale: number;
  /** Sails down (capsized or sunk). */
  sailsHidden: boolean;
  /** Boom and furler hidden (capsized: the rig lies in the water). */
  sparsHidden: boolean;
  t: number;
}

/**
 * One boat in the scene. Everything static (hull, deck, rails, guns, mast,
 * standing rigging) shares geometry/materials with every other boat via the
 * factory; a boat only owns its deforming sails, its running rigging lines and
 * its flag material — which is all {@link dispose} frees.
 */
export class BoatVisual {
  readonly group = new THREE.Group();
  readonly rig = new THREE.Group();
  hull: THREE.Group;
  cannonPivots: THREE.Object3D[] = [];
  highlighted: boolean;
  /** Smoothed heel (radians) and sinking progress (0 afloat .. 1 sunk). */
  heelRad = 0;
  sink = 0;

  constructor(
    hull: THREE.Group,
    highlighted: boolean,
    readonly main: THREE.Mesh,
    readonly mainUv: Float32Array,
    readonly jib: THREE.Mesh,
    readonly jibUv: Float32Array,
    readonly boom: THREE.Mesh,
    readonly furl: THREE.Mesh,
    readonly flag: THREE.Mesh,
    readonly flagMat: THREE.MeshStandardMaterial,
    readonly mainSheet: THREE.Line,
    readonly mainOuthaul: THREE.Line,
    readonly jibSheet: THREE.Line,
  ) {
    this.hull = hull;
    this.highlighted = highlighted;
    this.group.add(hull, this.rig);
    this.cannonPivots = collectCannonPivots(hull);
  }

  /** Frees the resources this boat owns (shared hull/rig parts stay). */
  dispose(): void {
    this.main.geometry.dispose();
    this.jib.geometry.dispose();
    this.mainSheet.geometry.dispose();
    this.mainOuthaul.geometry.dispose();
    this.jibSheet.geometry.dispose();
    this.flagMat.dispose();
  }
}

function collectCannonPivots(hull: THREE.Object3D): THREE.Object3D[] {
  const pivots: THREE.Object3D[] = [];
  hull.traverse((o) => {
    if (o.name === 'cannonPivot') {
      pivots.push(o);
    }
  });
  return pivots;
}

/**
 * Builds sailboat models. The static parts are built once and shared by all
 * boats (so boats joining/leaving or a lake switch don't leak GPU memory); the
 * player's hull uses a cloned, faintly glowing material set.
 */
export class BoatModelFactory {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly hullTemplate: THREE.Group;
  private readonly hullTemplateHighlighted: THREE.Group;
  private readonly sailUvCache = new Map<string, Float32Array>();

  // Shared rig parts.
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly boomGeo: THREE.BufferGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly spreadGeo: THREE.BufferGeometry;
  private readonly furlGeo: THREE.BufferGeometry;
  private readonly wireGeos: THREE.BufferGeometry[] = [];
  private readonly mastMat: THREE.Material;
  private readonly sailMat: THREE.Material;
  private readonly jibMat: THREE.Material;
  private readonly wireMat: THREE.Material;
  private readonly spreadMat: THREE.Material;
  private readonly sheetMat: THREE.Material;
  private readonly furlPosition = new THREE.Vector3();
  private readonly furlQuaternion = new THREE.Quaternion();

  // Scratch vectors for the per-frame rig update (no allocation per frame).
  private readonly vTack = new THREE.Vector3();
  private readonly vBoomDir = new THREE.Vector3();
  private readonly vBoomEnd = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vFullClew = new THREE.Vector3();
  private readonly vFairlead = new THREE.Vector3();
  private readonly vLuff = new THREE.Vector3();
  private readonly vLeech = new THREE.Vector3();
  private readonly vPoint = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();

  constructor() {
    this.hullTemplate = this.buildHull();
    this.hullTemplateHighlighted = this.buildHighlightedHull(this.hullTemplate);

    // Mast: tall and slim (masthead ~1.4x the hull length above the waterline).
    this.mastMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8dde2'), roughness: 0.45, metalness: 0.4 }));
    this.mastGeo = this.geo(new THREE.CylinderGeometry(0.026, 0.038, 3.85, 10));
    // Boom: unit-length spar along local X, re-aimed and scaled every frame.
    const boomGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    boomGeo.rotateZ(Math.PI / 2);
    this.boomGeo = this.geo(boomGeo);

    // Sails: white canvas with a batten/panel texture; the jib adds a leech tape.
    const sailTex = this.tex(makeSailTexture(false));
    const jibTex = this.tex(makeSailTexture(true));
    this.sailMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.9, side: THREE.DoubleSide, map: sailTex }));
    this.jibMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.9, side: THREE.DoubleSide, map: jibTex }));

    // Masthead burgee: a small triangular pennant (per-boat colour material).
    const flagGeo = new THREE.BufferGeometry();
    flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.07, 0, 0, -0.07, 0, -0.34, 0.0, 0], 3));
    flagGeo.computeVertexNormals();
    this.flagGeo = this.geo(flagGeo);

    // Standing rigging (forestay, backstay, cap shrouds over the spreaders):
    // fixed wires that hold the mast up; they heel with the boat.
    const mastHead = new THREE.Vector3(MAST_X, 3.68, 0);
    const bowTack = new THREE.Vector3(1.34, 0.34, 0);
    const sternPlate = new THREE.Vector3(-1.14, 0.42, 0);
    const chainPort = new THREE.Vector3(0.12, 0.34, 0.44);
    const chainStbd = new THREE.Vector3(0.12, 0.34, -0.44);
    const spreadPort = new THREE.Vector3(MAST_X, 2.5, 0.3);
    const spreadStbd = new THREE.Vector3(MAST_X, 2.5, -0.3);
    this.wireMat = this.mat(new THREE.LineBasicMaterial({ color: 0x1a140a, transparent: true, opacity: 0.5 }));
    for (const [a, b] of [
      [bowTack, mastHead], // forestay (jib luff rides this)
      [mastHead, sternPlate], // backstay
      [mastHead, spreadPort],
      [spreadPort, chainPort],
      [mastHead, spreadStbd],
      [spreadStbd, chainStbd],
    ]) {
      this.wireGeos.push(this.geo(new THREE.BufferGeometry().setFromPoints([a, b])));
    }

    // Spreaders: short struts pushing the shrouds outboard.
    this.spreadMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a2a12'), roughness: 0.8 }));
    const spreadGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.56, 5);
    spreadGeo.rotateX(Math.PI / 2);
    this.spreadGeo = this.geo(spreadGeo);

    // Roller-furling foil on the forestay: tapered roll (+Y = masthead end)
    // whose radius grows as the jib rolls away.
    const furlDir = mastHead.clone().sub(bowTack);
    this.furlGeo = this.geo(new THREE.CylinderGeometry(0.28, 1, furlDir.length(), 8));
    this.furlPosition.copy(bowTack).add(mastHead).multiplyScalar(0.5);
    this.furlQuaternion.setFromUnitVectors(Y_AXIS, furlDir.normalize());

    this.sheetMat = this.mat(new THREE.LineBasicMaterial({ color: 0x2b2317 }));
  }

  createBoat(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullTemplateHighlighted : this.hullTemplate).clone();

    const mast = new THREE.Mesh(this.mastGeo, this.mastMat);
    mast.position.set(MAST_X, 1.9, 0);
    const boom = new THREE.Mesh(this.boomGeo, this.mastMat);
    const mainUv = this.sailUv(...MAIN_SEGMENTS);
    const main = this.makeSailMesh(this.sailMat, ...MAIN_SEGMENTS);
    const jibUv = this.sailUv(...JIB_SEGMENTS);
    const jib = this.makeSailMesh(this.jibMat, ...JIB_SEGMENTS);

    // Per-boat burgee colour (same hue as the 2D flag).
    const flagMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(), roughness: 0.6, side: THREE.DoubleSide });
    flagMat.color.setHSL(hueFromId(boatId) / 360, 0.82, 0.56);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(MAST_X, 3.74, 0);

    const spreaders = new THREE.Mesh(this.spreadGeo, this.spreadMat);
    spreaders.position.set(MAST_X, 2.5, 0);
    const furl = new THREE.Mesh(this.furlGeo, this.sailMat);
    furl.position.copy(this.furlPosition);
    furl.quaternion.copy(this.furlQuaternion);

    // Running rigging: endpoints re-set every frame from the live clew positions.
    const mainSheet = this.makeLine();
    const mainOuthaul = this.makeLine();
    const jibSheet = this.makeLine();

    const visual = new BoatVisual(hull, highlighted, main, mainUv, jib, jibUv, boom, furl, flag, flagMat, mainSheet, mainOuthaul, jibSheet);
    const rig = visual.rig;
    rig.add(mast, boom, main, jib, flag, spreaders, furl, mainSheet, mainOuthaul, jibSheet);
    for (const g of this.wireGeos) {
      rig.add(new THREE.Line(g, this.wireMat));
    }
    visual.group.scale.setScalar(BOAT_SCALE);
    return visual;
  }

  /** Swaps the hull between the normal and the player's glowing material set. */
  setHighlighted(visual: BoatVisual, highlighted: boolean): void {
    if (visual.highlighted === highlighted) {
      return;
    }
    const next = (highlighted ? this.hullTemplateHighlighted : this.hullTemplate).clone();
    // Carry the current cannon elevation over to the new hull.
    const oldPivots = visual.cannonPivots;
    visual.group.remove(visual.hull);
    visual.hull = next;
    visual.group.add(next);
    visual.cannonPivots = collectCannonPivots(next);
    visual.cannonPivots.forEach((p, i) => {
      p.rotation.z = oldPivots[i]?.rotation.z ?? 0;
    });
    visual.highlighted = highlighted;
  }

  /** Reshapes both sails, aims the boom and sets the running rigging. */
  updateRig(visual: BoatVisual, p: RigParams): void {
    // ---- Mainsail (grot) ----
    const showMain = !p.sailsHidden && p.mainDeploy > 0.05;
    visual.main.visible = showMain;
    // The boom is a fixed-length spar hinged at the gooseneck.
    const boomAngle = showMain ? 0.12 + (1 - p.mainSheet) * 0.95 : 0.1;
    const tack = this.vTack.set(MAST_X, BOOM_Y, 0);
    const boomDir = this.vBoomDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const boomEnd = this.vBoomEnd.copy(tack).addScaledVector(boomDir, BOOM_LENGTH);
    visual.boom.visible = !p.sparsHidden;
    this.alignSpar(visual.boom, tack, boomEnd);
    if (showMain) {
      // In-mast furling: the sail shrinks toward the mast along BOTH the boom
      // (clew slides in) and the mast (head comes down) by the same factor, so
      // the triangle stays proportional with no stretching of the cloth.
      const set = 0.1 + 0.9 * p.mainDeploy;
      const clew = this.vClew.copy(tack).addScaledVector(boomDir, BOOM_LENGTH * set);
      const head = this.vHead.set(MAST_X, BOOM_Y + MAIN_HEAD_RISE * set, 0);
      const power = p.mainDeploy * (0.35 + 0.65 * p.mainSheet);
      const belly = p.mainLuff ? 0.05 : 0.36 * power * p.camberScale;
      const flutter = p.mainLuff ? 0.14 * p.gust : 0.02;
      this.updateSail(visual.main, visual.mainUv, tack, head, clew, p.lee, belly, flutter, p.t, 0.12, 0.22);
      // Outhaul from the clew to the boom end; mainsheet from the boom end down
      // to the traveller near the stern.
      visual.mainOuthaul.visible = true;
      setLine(visual.mainOuthaul, clew, boomEnd);
      visual.mainSheet.visible = true;
      setLine(visual.mainSheet, boomEnd, MAINSHEET_TRAVELLER);
    } else {
      visual.mainSheet.visible = false;
      visual.mainOuthaul.visible = false;
    }

    // ---- Jib (fok) on a roller furler ----
    // The luff is fixed on the forestay; furling rolls the cloth toward the stay,
    // so the clew collapses toward the luff and a fatter roll shows on the foil.
    const rolled = clamp01(p.jibDeploy);
    const showJib = !p.sailsHidden && rolled > 0.02;
    visual.jib.visible = showJib;
    if (showJib) {
      const jibAngle = 0.22 + (1 - p.jibSheet) * 0.85;
      const fullClew = this.vFullClew.set(
        JIB_TACK.x - Math.cos(jibAngle) * JIB_FOOT,
        JIB_CLEW_Y,
        p.jibSide * Math.sin(jibAngle) * JIB_FOOT,
      );
      // Furling reduces the whole sail proportionally (head slides down the
      // forestay, clew comes in toward the tack by the same factor).
      const set = 0.1 + 0.9 * rolled;
      const head = this.vHead.copy(JIB_TACK).lerp(JIB_FULL_HEAD, set);
      const clew = this.vClew.copy(JIB_TACK).lerp(fullClew, set);
      const power = rolled * (0.4 + 0.6 * p.jibSheet);
      // A fuller, more convex jib than the main; fuller the deeper the course.
      const belly = p.jibLuff ? 0.06 : 0.5 * power * p.camberScale;
      const flutter = p.jibLuff ? 0.18 * p.gust : 0.03;
      this.updateSail(visual.jib, visual.jibUv, JIB_TACK, head, clew, p.jibSide, belly, flutter, p.t + 1.7, 0.26, 0);
      visual.jibSheet.visible = true;
      setLine(visual.jibSheet, clew, this.vFairlead.set(JIB_FAIRLEAD_X, JIB_FAIRLEAD_Y, p.jibSide * JIB_FAIRLEAD_Z));
    } else {
      visual.jibSheet.visible = false;
    }
    // Thin foil when unfurled, a slim tapered roll of cloth when furled away.
    visual.furl.visible = !p.sparsHidden;
    const r = 0.011 + 0.021 * (1 - rolled);
    visual.furl.scale.set(r, 1, r);
  }

  /** Frees every shared geometry, material and texture. */
  dispose(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }

  // ---- registration helpers ------------------------------------------------

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private tex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private makeLine(): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const line = new THREE.Line(geo, this.sheetMat);
    line.frustumCulled = false; // endpoints move every frame; stale bounds would cull it
    return line;
  }

  // ---- sails ----------------------------------------------------------------

  /** Normalised (u, v) of every vertex of a 1x1 plane — shared per segment count. */
  private sailUv(nu: number, nv: number): Float32Array {
    const key = `${nu}x${nv}`;
    let uv = this.sailUvCache.get(key);
    if (!uv) {
      const plane = new THREE.PlaneGeometry(1, 1, nu, nv);
      const pos = plane.attributes['position'] as THREE.BufferAttribute;
      uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uv[i * 2] = pos.getX(i) + 0.5; // u: 0 at luff, 1 at leech
        uv[i * 2 + 1] = pos.getY(i) + 0.5; // v: 0 at foot, 1 at head
      }
      plane.dispose();
      this.sailUvCache.set(key, uv);
    }
    return uv;
  }

  // A flat segmented plane reshaped every frame into a bellied/luffing sail.
  private makeSailMesh(mat: THREE.Material, nu: number, nv: number): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(1, 1, nu, nv);
    (geo.attributes['position'] as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; // vertices move every frame; stale bounds would cull it
    return mesh;
  }

  // Place every sail vertex in rig-local space from the three corners, add a
  // leeward belly (camber) and, when luffing, a flapping ripple.
  private updateSail(
    mesh: THREE.Mesh,
    uv: Float32Array,
    tack: THREE.Vector3,
    head: THREE.Vector3,
    clew: THREE.Vector3,
    leewardSign: number,
    belly: number,
    flutter: number,
    phase: number,
    twist: number,
    roach: number,
  ): void {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes['position'] as THREE.BufferAttribute;
    const luff = this.vLuff;
    const leech = this.vLeech;
    const p = this.vPoint;
    for (let i = 0; i < pos.count; i++) {
      const u = uv[i * 2];
      const v = uv[i * 2 + 1];
      // Luff edge (tack->head at the mast/stay) and leech edge (clew->head).
      luff.copy(tack).lerp(head, v);
      leech.copy(clew).lerp(head, v);
      p.copy(luff).lerp(leech, u);
      // Roach: a convex leech bulging aft, strongest mid-height near the leech.
      if (roach) {
        p.x -= roach * Math.sin(Math.PI * v) * u * u;
      }
      // Aerofoil camber with the draft ~40% aft of the luff, faded to zero at
      // the head so the sail converges cleanly to the head point.
      const headTaper = 1 - v * v;
      const draft = Math.sin(Math.PI * Math.pow(u, 0.72));
      const camber = belly * draft * headTaper;
      // Leech twists open toward the head, then closes back to the point.
      const twistZ = twist * u * v * headTaper;
      // Luffing shiver: a travelling ripple, strongest along the leech.
      const flap = flutter * Math.sin(u * 7.5 + v * 2.2 + phase * 11) * (0.15 + 0.85 * u * u) * headTaper;
      p.z += leewardSign * (camber + twistZ) + flap;
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  // Aim a unit-length spar (modelled along +X) so it spans from a to b.
  private alignSpar(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
    const dir = this.vDir.copy(b).sub(a);
    const len = dir.length();
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.scale.set(len, 1, 1);
    if (len > 1e-4) {
      mesh.quaternion.setFromUnitVectors(X_AXIS, dir.normalize());
    }
  }

  // ---- hull -----------------------------------------------------------------

  /** The player's hull: same geometry, materials cloned with a warm glow. */
  private buildHighlightedHull(template: THREE.Group): THREE.Group {
    const hull = template.clone();
    const swapped = new Map<THREE.Material, THREE.Material>();
    hull.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) {
        return;
      }
      const m = mesh.material as THREE.MeshStandardMaterial;
      if (!m || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        return;
      }
      let glow = swapped.get(m);
      if (!glow) {
        const clone = m.clone();
        clone.emissive.set(PLAYER_HULL_GLOW);
        glow = this.mat(clone);
        swapped.set(m, glow);
      }
      mesh.material = glow;
    });
    return hull;
  }

  // A lofted hull: cross-section rings along the length give a pointed bow,
  // rounded bilge, sheer line and a transom, plus deck, cockpit, rails and guns.
  private buildHull(): THREE.Group {
    const grp = new THREE.Group();
    const nSt = STATIONS;
    const nSec = SECTION_POINTS;

    // Fine entry at the bow, generous beam carried aft, low topsides.
    const beamCtrl: [number, number][] = [[0, 0.36], [0.14, 0.43], [0.38, 0.5], [0.56, 0.51], [0.74, 0.48], [0.88, 0.33], [0.97, 0.1], [1, 0.0]];
    const beam = (t: number) => profile(beamCtrl, t);
    const deckY = (t: number) => 0.27 + 0.11 * Math.pow(t, 1.8) + 0.03 * Math.pow(1 - t, 2.2);
    // Shallow, rounded canoe body — the real draught comes from the fin keel.
    const bottomY = (t: number) => -0.15 * Math.sin(Math.PI * Math.min(1, Math.max(0, t * 0.82 + 0.12)));

    const rings: THREE.Vector3[][] = [];
    for (let i = 0; i < nSt; i++) {
      const t = i / (nSt - 1);
      const x = X_STERN + (X_BOW - X_STERN) * t;
      const hb = beam(t);
      const dy = deckY(t);
      const by = bottomY(t);
      const ring: THREE.Vector3[] = [];
      for (let j = 0; j < nSec; j++) {
        const s = j / (nSec - 1); // 0 = port deck edge, 0.5 = keel, 1 = stbd deck edge
        ring.push(new THREE.Vector3(x, dy - (dy - by) * Math.pow(Math.sin(Math.PI * s), 1.25), hb * Math.cos(Math.PI * s)));
      }
      rings.push(ring);
    }

    // Shell: loft triangles between adjacent station rings.
    const shell: number[] = [];
    const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => shell.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < nSt - 1; i++) {
      for (let j = 0; j < nSec - 1; j++) {
        tri(rings[i][j], rings[i + 1][j], rings[i + 1][j + 1]);
        tri(rings[i][j], rings[i + 1][j + 1], rings[i][j + 1]);
      }
    }
    // Transom cap at the stern (fan from the ring centre), closed across the top.
    const stern = rings[0];
    const sc = new THREE.Vector3(X_STERN, (stern[0].y + stern[(nSec - 1) / 2 | 0].y) * 0.5, 0);
    for (let j = 0; j < nSec - 1; j++) {
      tri(sc, stern[j + 1], stern[j]);
    }
    tri(sc, stern[0], stern[nSec - 1]);
    const shellGeo = this.geo(new THREE.BufferGeometry());
    shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(shell, 3));
    shellGeo.computeVertexNormals();
    const hullMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f2f1ec'), roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide }));
    grp.add(new THREE.Mesh(shellGeo, hullMat));

    // Fin keel with a ballast bulb and a spade rudder.
    const keelMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b313a'), roughness: 0.5, metalness: 0.25 }));
    const finGeo = this.geo(new THREE.BoxGeometry(0.42, 0.64, 0.05));
    finGeo.translate(0, -0.32, 0);
    const fin = new THREE.Mesh(finGeo, keelMat);
    fin.position.set(0.12, -0.1, 0);
    grp.add(fin);
    const bulbGeo = this.geo(new THREE.SphereGeometry(0.075, 10, 8));
    bulbGeo.scale(2.6, 0.8, 1.05);
    const bulb = new THREE.Mesh(bulbGeo, keelMat);
    bulb.position.set(0.12, -0.74, 0);
    grp.add(bulb);
    const rudGeo = this.geo(new THREE.BoxGeometry(0.12, 0.46, 0.035));
    rudGeo.translate(0, -0.23, 0);
    const rudder = new THREE.Mesh(rudGeo, keelMat);
    rudder.position.set(-1.02, -0.05, 0);
    grp.add(rudder);

    // Deck: over the cockpit only the side decks are drawn, leaving the centre
    // open so the recessed cockpit well shows through.
    const cxA = COCKPIT_AFT;
    const cxF = COCKPIT_FWD;
    const zc = COCKPIT_HALF_WIDTH;
    const inCockpit = (x: number) => x > cxA && x < cxF;
    const deck: number[] = [];
    const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
      deck.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      deck.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
    };
    for (let i = 0; i < nSt - 1; i++) {
      const p0 = rings[i][0];
      const p1 = rings[i + 1][0];
      const s0 = rings[i][nSec - 1];
      const s1 = rings[i + 1][nSec - 1];
      if (inCockpit(p0.x) && inCockpit(p1.x)) {
        quad(p0, p1, new THREE.Vector3(p1.x, p1.y, zc), new THREE.Vector3(p0.x, p0.y, zc));
        quad(new THREE.Vector3(s0.x, s0.y, -zc), new THREE.Vector3(s1.x, s1.y, -zc), s1, s0);
      } else {
        quad(p0, p1, s1, s0);
      }
    }
    const deckGeo = this.geo(new THREE.BufferGeometry());
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deck, 3));
    deckGeo.computeVertexNormals();
    const deckMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8d2c4'), roughness: 0.92 }));
    grp.add(new THREE.Mesh(deckGeo, deckMat));

    // Toe rail: a dark tube along each deck edge (the classic sheer stripe).
    const railMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#25303c'), roughness: 0.5 }));
    for (const side of [0, nSec - 1]) {
      const curve = new THREE.CatmullRomCurve3(rings.map((r) => r[side].clone()));
      grp.add(new THREE.Mesh(this.geo(new THREE.TubeGeometry(curve, 24, 0.022, 6, false)), railMat));
    }

    // Sleek flush deck: a low sliding companionway hatch and a small forehatch.
    const hatchMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1a2028'), roughness: 0.3, metalness: 0.35 }));
    const hatch = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.42, 0.05, 0.34)), hatchMat);
    hatch.position.set(-0.18, deckY(0.5) + 0.03, 0);
    grp.add(hatch);
    const forehatch = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.22, 0.04, 0.22)), hatchMat);
    forehatch.position.set(0.6, deckY(0.72) + 0.03, 0);
    grp.add(forehatch);

    // Cockpit well: a lower sole and coaming walls, so the helm sits inside.
    const soleY = deckY(0.18) - 0.17;
    const coamTop = deckY(0.18);
    const cockMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#4a3c26'), roughness: 0.92 }));
    const sole = new THREE.Mesh(this.geo(new THREE.BoxGeometry(cxF - cxA - 0.02, 0.04, zc * 2 - 0.02)), cockMat);
    sole.position.set((cxA + cxF) / 2, soleY, 0);
    grp.add(sole);
    const coamMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e7e3d9'), roughness: 0.55, side: THREE.DoubleSide }));
    const wallH = coamTop - soleY;
    const sideWallGeo = this.geo(new THREE.BoxGeometry(cxF - cxA, wallH, 0.02));
    for (const z of [zc, -zc]) {
      const w = new THREE.Mesh(sideWallGeo, coamMat);
      w.position.set((cxA + cxF) / 2, (soleY + coamTop) / 2, z);
      grp.add(w);
    }
    const endWallGeo = this.geo(new THREE.BoxGeometry(0.02, wallH, zc * 2));
    for (const x of [cxA, cxF]) {
      const w = new THREE.Mesh(endWallGeo, coamMat);
      w.position.set(x, (soleY + coamTop) / 2, 0);
      grp.add(w);
    }

    // Steering pedestal + wheel (down in the well) and the primary winches.
    const metalMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c6ccd2'), roughness: 0.3, metalness: 0.8 }));
    const pedGeo = this.geo(new THREE.CylinderGeometry(0.05, 0.06, 0.24, 8));
    pedGeo.translate(0, 0.12, 0);
    const pedestal = new THREE.Mesh(pedGeo, metalMat);
    pedestal.position.set(-0.6, soleY + 0.02, 0);
    grp.add(pedestal);
    const wheelR = 0.16;
    const wheelGeo = this.geo(new THREE.TorusGeometry(wheelR, 0.013, 6, 20));
    wheelGeo.rotateY(Math.PI / 2); // plane across the boat
    const wheel = new THREE.Mesh(wheelGeo, metalMat);
    wheel.position.set(-0.6, soleY + 0.3, 0);
    grp.add(wheel);
    const spokeGeo = this.geo(new THREE.CylinderGeometry(0.006, 0.006, wheelR * 2, 4));
    for (let k = 0; k < 3; k++) {
      const spoke = new THREE.Mesh(spokeGeo, metalMat);
      spoke.position.copy(wheel.position);
      spoke.rotation.x = (k * Math.PI) / 3;
      grp.add(spoke);
    }
    const winchGeo = this.geo(new THREE.CylinderGeometry(0.05, 0.045, 0.07, 10));
    winchGeo.translate(0, 0.035, 0);
    for (const sign of [1, -1]) {
      const winch = new THREE.Mesh(winchGeo, metalMat);
      winch.position.set(-0.42, deckY(0.24), sign * (beam(0.24) - 0.06));
      grp.add(winch);
    }

    grp.add(this.buildRails(beam, deckY));
    grp.add(this.buildCannons(beam, deckY));
    return grp;
  }

  // Four broadside guns (two per side, matching the server's port/starboard
  // salvoes). Each barrel hangs on an elevation pivot named 'cannonPivot' so it
  // can lift while reloading.
  private buildCannons(beam: (t: number) => number, deckY: (t: number) => number): THREE.Group {
    const grp = new THREE.Group();
    const barrelMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#15171b'), roughness: 0.4, metalness: 0.8 }));
    const baseMat = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a2c1a'), roughness: 0.85 }));
    const barrelLen = 0.26;
    const protrude = 0.06; // how far the muzzle pokes past the outline
    // Barrel along +X with the breech at the pivot origin, so raising the pivot lifts the muzzle.
    const barrelGeo = this.geo(new THREE.CylinderGeometry(0.046, 0.058, barrelLen, 12));
    barrelGeo.rotateZ(-Math.PI / 2);
    barrelGeo.translate(barrelLen / 2, 0, 0);
    const baseGeo = this.geo(new THREE.BoxGeometry(0.13, 0.05, 0.1));

    const buildGun = (x: number, z: number, yDeck: number, yaw: number): void => {
      const gun = new THREE.Group();
      gun.position.set(x, yDeck, z);
      gun.rotation.y = yaw;
      const base = new THREE.Mesh(baseGeo, baseMat);
      base.position.y = 0.02;
      gun.add(base);
      const pivot = new THREE.Group();
      pivot.name = 'cannonPivot';
      pivot.position.set(0, 0.07, 0);
      pivot.add(new THREE.Mesh(barrelGeo, barrelMat));
      gun.add(pivot);
      grp.add(gun);
    };
    // Seated inboard so the barrel lies across the side deck and only its muzzle
    // clears the rail. port (+z) / starboard (-z).
    for (const t of [0.34, 0.6]) {
      const x = X_STERN + (X_BOW - X_STERN) * t;
      const inboard = beam(t) - (barrelLen - protrude);
      buildGun(x, inboard, deckY(t), -Math.PI / 2);
      buildGun(x, -inboard, deckY(t), Math.PI / 2);
    }
    return grp;
  }

  // Stainless guard rails: stanchions carrying a lifeline wire, closed by a bow
  // pulpit and a stern pushpit.
  private buildRails(beam: (t: number) => number, deckY: (t: number) => number): THREE.Group {
    const grp = new THREE.Group();
    const metal = this.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c6ccd2'), roughness: 0.3, metalness: 0.75 }));
    const wireMat = this.mat(new THREE.LineBasicMaterial({ color: 0xaab2ba, transparent: true, opacity: 0.85 }));
    const stanchionH = 0.22;
    const ts = [0.24, 0.42, 0.6, 0.78];
    const stanchGeo = this.geo(new THREE.CylinderGeometry(0.014, 0.016, stanchionH, 6));
    const xAt = (t: number) => X_STERN + (X_BOW - X_STERN) * t;

    for (const sign of [1, -1]) {
      const tops: THREE.Vector3[] = [];
      for (const t of ts) {
        const x = xAt(t);
        const z = sign * (beam(t) - 0.02);
        const dy = deckY(t);
        const post = new THREE.Mesh(stanchGeo, metal);
        post.position.set(x, dy + stanchionH / 2, z);
        grp.add(post);
        tops.push(new THREE.Vector3(x, dy + stanchionH, z));
      }
      // Lifeline through the stanchion tops, forward to the stem, aft to the transom.
      const bowTop = new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, sign * 0.06);
      const sternTop = new THREE.Vector3(X_STERN + 0.02, deckY(0.02) + stanchionH, sign * (beam(0.02) - 0.03));
      const lineGeo = this.geo(new THREE.BufferGeometry().setFromPoints([sternTop, ...tops, bowTop]));
      grp.add(new THREE.Line(lineGeo, wireMat));
    }

    const bowRail = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xAt(ts[3]), deckY(ts[3]) + stanchionH, beam(ts[3]) - 0.02),
      new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, 0.09),
      new THREE.Vector3(X_BOW + 0.06, deckY(1) + stanchionH * 0.9, 0),
      new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, -0.09),
      new THREE.Vector3(xAt(ts[3]), deckY(ts[3]) + stanchionH, -(beam(ts[3]) - 0.02)),
    ]);
    grp.add(new THREE.Mesh(this.geo(new THREE.TubeGeometry(bowRail, 20, 0.018, 6, false)), metal));

    const sternRail = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xAt(ts[0]), deckY(ts[0]) + stanchionH, beam(ts[0]) - 0.02),
      new THREE.Vector3(X_STERN + 0.04, deckY(0.02) + stanchionH, beam(0.02) - 0.04),
      new THREE.Vector3(X_STERN - 0.02, deckY(0) + stanchionH * 0.9, 0),
      new THREE.Vector3(X_STERN + 0.04, deckY(0.02) + stanchionH, -(beam(0.02) - 0.04)),
      new THREE.Vector3(xAt(ts[0]), deckY(ts[0]) + stanchionH, -(beam(ts[0]) - 0.02)),
    ]);
    grp.add(new THREE.Mesh(this.geo(new THREE.TubeGeometry(sternRail, 20, 0.018, 6, false)), metal));
    return grp;
  }
}

// Re-point a 2-vertex line between a and b.
function setLine(line: THREE.Line, a: THREE.Vector3, b: THREE.Vector3): void {
  const attr = (line.geometry as THREE.BufferGeometry).attributes['position'] as THREE.BufferAttribute;
  attr.setXYZ(0, a.x, a.y, a.z);
  attr.setXYZ(1, b.x, b.y, b.z);
  attr.needsUpdate = true;
}

// Interpolate a value from [t, value] control points (t ascending, 0..1), smoothstep between them.
function profile(ctrl: [number, number][], t: number): number {
  if (t <= ctrl[0][0]) return ctrl[0][1];
  if (t >= ctrl[ctrl.length - 1][0]) return ctrl[ctrl.length - 1][1];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const [t0, v0] = ctrl[i];
    const [t1, v1] = ctrl[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return v0 + (v1 - v0) * (f * f * (3 - 2 * f));
    }
  }
  return ctrl[ctrl.length - 1][1];
}

// Cloth texture: panel seams, battens and a navy foot band; the jib version
// adds a navy leech band. u=0 is the luff (canvas left), u=1 the leech; v=0 is
// the foot (canvas bottom), v=1 the head (canvas top).
function makeSailTexture(withLeechBand: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f5f8fc';
    ctx.fillRect(0, 0, 128, 256);
    ctx.strokeStyle = 'rgba(120, 140, 160, 0.18)';
    ctx.lineWidth = 1;
    for (let y = 16; y < 256; y += 22) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(128, y);
      ctx.stroke();
    }
    // Battens: heavier lines from ~30% chord out to the leech.
    ctx.strokeStyle = 'rgba(70, 92, 112, 0.45)';
    ctx.lineWidth = 3;
    for (const v of [0.2, 0.4, 0.6, 0.8]) {
      const y = (1 - v) * 256;
      ctx.beginPath();
      ctx.moveTo(38, y);
      ctx.lineTo(128, y);
      ctx.stroke();
    }
    // Foot band (lik dolny) so the lower contour reads against the sky.
    ctx.fillStyle = '#16225c';
    ctx.fillRect(0, 248, 128, 8);
    ctx.fillStyle = 'rgba(22, 34, 92, 0.55)';
    ctx.fillRect(0, 244, 128, 3);
    if (withLeechBand) {
      // Leech band (lik wolny): the jib's leech is a free edge with its own tape.
      ctx.fillStyle = '#16225c';
      ctx.fillRect(120, 0, 8, 256);
      ctx.fillStyle = 'rgba(22, 34, 92, 0.55)';
      ctx.fillRect(117, 0, 3, 256);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}
