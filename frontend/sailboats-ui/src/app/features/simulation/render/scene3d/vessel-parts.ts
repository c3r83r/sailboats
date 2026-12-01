import * as THREE from 'three';
import { hueFromId } from '../../shared/sim-math';
import { BoatVisual } from './boat-visual';
import { ModelResources } from './model-resources';

/** Shared static parts of one vessel class and the recipe for a boat of it. */
export interface VesselKit {
  /** Hull template (cloned per boat) and the player's glowing variant. */
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  /** A new boat of this class: shared hull clone plus its own rig and driver. */
  create(boatId: string, highlighted: boolean): BoatVisual;
}

/** The boat's identity colour (same hue as its 2D flag): burgee, board deck decals, jet ski deck. */
export function identityMaterial(boatId: string): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(), roughness: 0.6, side: THREE.DoubleSide });
  m.color.setHSL(hueFromId(boatId) / 360, 0.82, 0.56);
  return m;
}

/** Cloth printed with a rider's design (board sail, kite canopy): the design's texture, untinted. */
export function designMaterial(map: THREE.Texture, roughness: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness, side: THREE.DoubleSide, map });
}

/** A full-colour (sRGB) canvas texture of `width` x `height` px painted by `paint` (not called without a 2D context). */
export function designTexture(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (ctx) {
    paint(ctx);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Masthead burgee: a small triangular pennant whose fly points along -X. */
export function makeBurgeeGeometry(): THREE.BufferGeometry {
  const flagGeo = new THREE.BufferGeometry();
  flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.07, 0, 0, -0.07, 0, -0.34, 0.0, 0], 3));
  flagGeo.computeVertexNormals();
  return flagGeo;
}

/**
 * Broadside guns at the stations `ts` (one per side each, matching the
 * server's port/starboard salvoes). Each barrel hangs on an elevation pivot
 * named 'cannonPivot' so it can lift while reloading. `size` scales the gun.
 */
export function buildBroadside(
  res: ModelResources,
  ts: readonly number[],
  xAt: (t: number) => number,
  beam: (t: number) => number,
  deckY: (t: number) => number,
  size: number,
): THREE.Group {
  const grp = new THREE.Group();
  const barrelMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#15171b'), roughness: 0.4, metalness: 0.8 }));
  const baseMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a2c1a'), roughness: 0.85 }));
  const barrelLen = 0.26 * size;
  const protrude = 0.06 * size; // how far the muzzle pokes past the outline
  // Barrel along +X with the breech at the pivot origin, so raising the pivot lifts the muzzle.
  const barrelGeo = res.geo(new THREE.CylinderGeometry(0.046 * size, 0.058 * size, barrelLen, 12));
  barrelGeo.rotateZ(-Math.PI / 2);
  barrelGeo.translate(barrelLen / 2, 0, 0);
  const baseGeo = res.geo(new THREE.BoxGeometry(0.13 * size, 0.05 * size, 0.1 * size));

  const buildGun = (x: number, z: number, yDeck: number, yaw: number): void => {
    const gun = new THREE.Group();
    gun.position.set(x, yDeck, z);
    gun.rotation.y = yaw;
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.position.y = 0.02 * size;
    gun.add(base);
    const pivot = new THREE.Group();
    pivot.name = 'cannonPivot';
    pivot.position.set(0, 0.07 * size, 0);
    pivot.add(new THREE.Mesh(barrelGeo, barrelMat));
    gun.add(pivot);
    grp.add(gun);
  };
  // Seated inboard so the barrel lies across the side deck and only its muzzle
  // clears the rail. starboard (+z) / port (-z).
  for (const t of ts) {
    const x = xAt(t);
    const inboard = beam(t) - (barrelLen - protrude);
    buildGun(x, inboard, deckY(t), -Math.PI / 2);
    buildGun(x, -inboard, deckY(t), Math.PI / 2);
  }
  return grp;
}
