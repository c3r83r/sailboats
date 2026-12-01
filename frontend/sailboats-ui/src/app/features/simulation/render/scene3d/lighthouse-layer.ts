import * as THREE from 'three';
import { Landmark } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { LightCharacter, lightIntensity, lightPhase, lighthouseCharacter } from '../light-character';
import { FrameContext } from './scene-types';
import { TerrainRelief } from './terrain-mesh';

/**
 * The tower model is built ~10 m tall and drawn TOWER_SCALE times bigger:
 * about 16 m to the gallery and 3.6 m across the foot (one unit ~ 5 m), so
 * it stands well clear of the two-floor town houses.
 */
const TOWER_SCALE = 1.5;
const TOWER_HEIGHT = 2.1;
const TOWER_BASE_RADIUS = 0.24;
const TOWER_TOP_RADIUS = 0.15;
const TOWER_BANDS = 6;
const GALLERY_Y = TOWER_HEIGHT;
const LANTERN_Y = TOWER_HEIGHT + 0.16;
const ROOF_Y = TOWER_HEIGHT + 0.34;
const BEAM_LENGTH = 9;
const BEAM_RADIUS = 1.8; // wide and soft: a narrow cone reads as a hard white line
const BEAM_FADE_IN = 1.5; // units from the lantern before the beam reaches full strength
const BEAM_PERIOD = 6; // s per revolution
const BEAM_TILT = 0.04; // rad, aimed slightly down toward the sea
/** Beam strength with the lamps fully on; real beams are invisible by day. */
const BEAM_OPACITY = 0.28;
const GLOW_SIZE = 1.8;
/** Below this `lampsOn` the lights are off (daytime): no glow, no beams. */
const LIGHTS_ON = 0.03;
/** Lantern glass by day, and the extra glow with the lamp lit at night. */
const LANTERN_DAY = 0.15;
const LANTERN_NIGHT = 1.6;
const BAND_RED = new THREE.Color('#c62f2a');
const BAND_WHITE = new THREE.Color('#f4f4f0');

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * Lighthouses on the capes: a red-and-white banded tower, gallery, glowing
 * lantern and roof (instanced: one draw call per part for all lighthouses),
 * a soft glow sprite and two opposite light beams sweeping round — additive
 * cones with a fading tip, no real light sources (a SpotLight per tower would
 * be far too expensive). Built once per map. Like real lighthouses the light
 * only shows when the lamps are on (dusk, night, dark storms), and each one
 * flashes its own character (Fl W 5s, Fl(3) W 10s, Oc W 6s ...) from the lake
 * seed, the same as in the 2D view.
 */
export class LighthouseLayer {
  private readonly towerGeo: THREE.BufferGeometry;
  private readonly galleryGeo = new THREE.CylinderGeometry(0.23, 0.23, 0.06, 14);
  private readonly lanternGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.24, 10);
  private readonly roofGeo = new THREE.ConeGeometry(0.17, 0.2, 10);
  private readonly beamGeo: THREE.BufferGeometry;
  private readonly towerMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
  private readonly galleryMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b2f35'), roughness: 0.5, metalness: 0.4 });
  private readonly lanternMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#fff4c8'),
    emissive: new THREE.Color('#ffd27a'),
    emissiveIntensity: 1.3,
    roughness: 0.3,
  });
  private readonly roofMat = new THREE.MeshStandardMaterial({ color: BAND_RED.clone(), roughness: 0.5 });
  private readonly beamMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#fff3c4'),
    vertexColors: true,
    transparent: true,
    opacity: BEAM_OPACITY,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private readonly glowTex: THREE.CanvasTexture;
  private readonly glowMat: THREE.SpriteMaterial;

  private meshes: THREE.InstancedMesh[] = [];
  private beams: THREE.InstancedMesh | null = null;
  private sprites: THREE.Sprite[] = [];
  /** Lantern centre, beam phase offset, light character and its time offset per lighthouse. */
  private lamps: { x: number; y: number; z: number; phase: number; character: LightCharacter; offset: number }[] = [];

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly qTilt = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private readonly c = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    // Tower: tapered cylinder, base at y = 0, non-indexed so each band of
    // triangles gets one solid colour (sharp red/white stripes).
    const tower = new THREE.CylinderGeometry(TOWER_TOP_RADIUS, TOWER_BASE_RADIUS, TOWER_HEIGHT, 16, TOWER_BANDS).toNonIndexed();
    tower.translate(0, TOWER_HEIGHT / 2, 0);
    const pos = tower.attributes['position'] as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    for (let t = 0; t < pos.count; t += 3) {
      const cy = (pos.getY(t) + pos.getY(t + 1) + pos.getY(t + 2)) / 3;
      const band = Math.min(TOWER_BANDS - 1, Math.floor((cy / TOWER_HEIGHT) * TOWER_BANDS));
      const col = band % 2 === 0 ? BAND_WHITE : BAND_RED;
      for (let v = 0; v < 3; v++) {
        colors[(t + v) * 3] = col.r;
        colors[(t + v) * 3 + 1] = col.g;
        colors[(t + v) * 3 + 2] = col.b;
      }
    }
    tower.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.towerGeo = tower;

    // Beam: an open cone with its apex at the lantern pointing along +X,
    // fading out toward the far end (vertex alpha).
    const beam = new THREE.ConeGeometry(BEAM_RADIUS, BEAM_LENGTH, 18, 8, true);
    beam.rotateZ(Math.PI / 2); // apex now at -X
    beam.translate(BEAM_LENGTH / 2, 0, 0); // apex at the origin, base at +X
    const bpos = beam.attributes['position'] as THREE.BufferAttribute;
    const rgba = new Float32Array(bpos.count * 4);
    for (let v = 0; v < bpos.count; v++) {
      const x = bpos.getX(v);
      const fade = Math.pow(1 - Math.min(1, Math.max(0, x / BEAM_LENGTH)), 0.8) * Math.min(1, x / BEAM_FADE_IN);
      rgba[v * 4] = 1;
      rgba[v * 4 + 1] = 1;
      rgba[v * 4 + 2] = 1;
      rgba[v * 4 + 3] = fade * fade;
    }
    beam.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
    this.beamGeo = beam;

    this.glowTex = makeGlowTexture();
    this.glowMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color('#ffe7a8'),
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
  }

  build(landmarks: readonly Landmark[], relief: TerrainRelief, mapSeed = 0): void {
    this.clear();
    const towers = landmarks.filter((l) => l.kind === 'lighthouse');
    if (!towers.length) {
      return;
    }
    const n = towers.length;
    const towerMesh = new THREE.InstancedMesh(this.towerGeo, this.towerMat, n);
    const gallery = new THREE.InstancedMesh(this.galleryGeo, this.galleryMat, n);
    const lantern = new THREE.InstancedMesh(this.lanternGeo, this.lanternMat, n);
    const roof = new THREE.InstancedMesh(this.roofGeo, this.roofMat, n);
    this.q.identity();
    towers.forEach((lh, i) => {
      const base = relief.yAt(lh.x, lh.y) - 0.05;
      const place = (mesh: THREE.InstancedMesh, y: number) => {
        this.m.compose(this.p.set(lh.x, base + y * TOWER_SCALE, lh.y), this.q, this.s.set(TOWER_SCALE, TOWER_SCALE, TOWER_SCALE));
        mesh.setMatrixAt(i, this.m);
      };
      place(towerMesh, 0);
      place(gallery, GALLERY_Y);
      place(lantern, LANTERN_Y);
      place(roof, ROOF_Y);
      const character = lighthouseCharacter(mapSeed, lh.id);
      const lamp = {
        x: lh.x,
        y: base + LANTERN_Y * TOWER_SCALE,
        z: lh.y,
        phase: (hashId(lh.id) % 628) / 100,
        character,
        offset: lightPhase(mapSeed, lh.id, character),
      };
      this.lamps.push(lamp);
      const glow = new THREE.Sprite(this.glowMat);
      glow.position.set(lamp.x, lamp.y, lamp.z);
      glow.scale.set(GLOW_SIZE, GLOW_SIZE, 1);
      glow.visible = false;
      this.sprites.push(glow);
      this.scene.add(glow);
    });
    for (const mesh of [towerMesh, gallery, lantern, roof]) {
      mesh.castShadow = true; // only rendered into the shadow map on medium/high
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
    this.beams = new THREE.InstancedMesh(this.beamGeo, this.beamMat, n * 2);
    this.beams.frustumCulled = false; // rotating every frame
    this.beams.renderOrder = 3;
    // Per-beam brightness (additive: a darker instance colour is a dimmer beam).
    for (let i = 0; i < n * 2; i++) {
      this.beams.setColorAt(i, this.c.setScalar(0));
    }
    this.beams.visible = false;
    this.scene.add(this.beams);
  }

  update(frame: FrameContext): void {
    const beams = this.beams;
    if (!beams) {
      return;
    }
    // The lights burn only when the lamps are on (dusk, night, dark storms):
    // by day the lantern is plain glass and there is no glow and no beam.
    const night = frame.env.lampsOn;
    const lit = night > LIGHTS_ON;
    this.lanternMat.emissiveIntensity = LANTERN_DAY + LANTERN_NIGHT * night;
    beams.visible = lit;
    if (!lit) {
      for (const s of this.sprites) {
        s.visible = false;
      }
      return;
    }
    this.beamMat.opacity = BEAM_OPACITY * night;
    this.glowMat.opacity = 0.9 * night;
    const glow = GLOW_SIZE * (0.7 + 1.5 * night);
    this.qTilt.setFromAxisAngle(Z_AXIS, -BEAM_TILT);
    const spin = (frame.t / BEAM_PERIOD) * Math.PI * 2;
    this.lamps.forEach((lamp, i) => {
      // Flash / eclipse by the light's character.
      const on = lightIntensity(lamp.character, frame.t, lamp.offset);
      const sprite = this.sprites[i];
      sprite.visible = on > 0.02;
      const size = glow * (0.45 + 0.55 * on);
      sprite.scale.set(size, size, 1);
      this.c.setScalar(on);
      for (let b = 0; b < 2; b++) {
        this.q.setFromAxisAngle(Y_AXIS, spin + lamp.phase + b * Math.PI).multiply(this.qTilt);
        this.m.compose(this.p.set(lamp.x, lamp.y, lamp.z), this.q, this.s.set(1, 1, 1));
        beams.setMatrixAt(i * 2 + b, this.m);
        beams.setColorAt(i * 2 + b, this.c);
      }
    });
    beams.instanceMatrix.needsUpdate = true;
    if (beams.instanceColor) {
      beams.instanceColor.needsUpdate = true;
    }
  }

  clear(): void {
    for (const mesh of this.meshes) {
      this.scene.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
    if (this.beams) {
      this.scene.remove(this.beams);
      this.beams.dispose();
      this.beams = null;
    }
    for (const s of this.sprites) {
      this.scene.remove(s);
    }
    this.sprites = [];
    this.lamps = [];
  }

  dispose(): void {
    this.clear();
    this.towerGeo.dispose();
    this.galleryGeo.dispose();
    this.lanternGeo.dispose();
    this.roofGeo.dispose();
    this.beamGeo.dispose();
    this.towerMat.dispose();
    this.galleryMat.dispose();
    this.lanternMat.dispose();
    this.roofMat.dispose();
    this.beamMat.dispose();
    this.glowMat.dispose();
    this.glowTex.dispose();
  }
}

function makeGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.25, 'rgba(255, 255, 255, 0.55)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}
