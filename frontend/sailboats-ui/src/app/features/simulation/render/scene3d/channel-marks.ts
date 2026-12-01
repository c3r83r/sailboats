import * as THREE from 'three';
import { Waterway } from '../../../../store/simulation/simulation.models';
import { LightCharacter, lateralMarkCharacter, lateralMarkPhase, lightIntensity } from '../light-character';
import { isRedCan } from '../sim-render-utils';
import { makeLampTexture } from './nav-lights';
import { FrameContext, VIEW_RADIUS } from './scene-types';

const CAN_RADIUS = 0.13;
const CAN_HEIGHT = 0.38;
const CONE_RADIUS = 0.17;
const CONE_HEIGHT = 0.44;
const DRAFT = 0.1; // how deep the marks float
const ROLL = 0.07; // rad of rocking on the swell
const RED = '#cf3329';
const GREEN = '#2a9a4c';
/** The lamp sits just above the top of the can / the tip of the cone (mark-local units). */
const LAMP_CLEARANCE = 0.04;
/** Lamps burn above this `lampsOn` (the same threshold as the lighthouses). */
const LIGHTS_ON = 0.03;
/** Screen size of a lamp (share of the view height), constant with distance like a real point of light. */
const LAMP_SIZE = 0.018;

const EULER = new THREE.Euler();

/** One mark's lamp: its sprite, light character, time offset and height above the mark's base. */
interface MarkLamp {
  readonly sprite: THREE.Sprite;
  readonly character: LightCharacter;
  readonly offset: number;
  readonly top: number;
}

/**
 * Lateral marks along the waterways, Polish inland system (see
 * {@link isRedCan}): red cans on the right-hand boundary, green cones on the
 * left, riding and rocking on the waves. Two InstancedMeshes for the whole
 * lake; matrices refreshed every frame. At night every mark shows its light
 * (handbook p. 65): red on the cans, green on the cones, flashing Fl R 4s /
 * Fl G 4s each with its own phase (`light-character.ts`, the same as in 2D).
 * The lamps are additive soft-dot sprites of constant screen size, one shared
 * material per colour, so they cost the same on every quality level; only the
 * ones in a flash are drawn.
 */
export class ChannelMarks {
  private readonly canGeo: THREE.CylinderGeometry;
  private readonly coneGeo: THREE.ConeGeometry;
  private readonly redMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(RED),
    roughness: 0.5,
    emissive: new THREE.Color(RED),
    emissiveIntensity: 0.18,
  });
  private readonly greenMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(GREEN),
    roughness: 0.5,
    emissive: new THREE.Color(GREEN),
    emissiveIntensity: 0.18,
  });
  private readonly lampTex: THREE.CanvasTexture;
  private readonly redLampMat: THREE.SpriteMaterial;
  private readonly greenLampMat: THREE.SpriteMaterial;
  /** The lamps of every mark (sprites, hidden by day and between flashes). */
  readonly lamps = new THREE.Group();
  private cans: THREE.InstancedMesh | null = null;
  private cones: THREE.InstancedMesh | null = null;
  private canSpots: number[] = [];
  private coneSpots: number[] = [];
  private canLamps: MarkLamp[] = [];
  private coneLamps: MarkLamp[] = [];

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);

  constructor(private readonly scene: THREE.Scene) {
    this.canGeo = new THREE.CylinderGeometry(CAN_RADIUS, CAN_RADIUS, CAN_HEIGHT, 14);
    this.canGeo.translate(0, CAN_HEIGHT / 2, 0);
    this.coneGeo = new THREE.ConeGeometry(CONE_RADIUS, CONE_HEIGHT, 14);
    this.coneGeo.translate(0, CONE_HEIGHT / 2, 0);
    this.lampTex = makeLampTexture();
    const lamp = (color: string) =>
      new THREE.SpriteMaterial({
        map: this.lampTex,
        color: new THREE.Color(color),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: false,
      });
    this.redLampMat = lamp('#ff3a2e');
    this.greenLampMat = lamp('#3dff86');
    this.lamps.visible = false;
    this.scene.add(this.lamps);
  }

  build(waterways: readonly Waterway[], mapSeed = 0): void {
    this.clear();
    for (const w of waterways) {
      const marks = w.marks ?? [];
      for (let i = 0; i < marks.length; i++) {
        const mark = marks[i];
        const red = isRedCan(mark);
        (red ? this.canSpots : this.coneSpots).push(mark.x, mark.y);
        (red ? this.canLamps : this.coneLamps).push(this.makeLamp(red, lateralMarkPhase(mapSeed, w.id, i, lateralMarkCharacter(red))));
      }
    }
    if (this.canSpots.length) {
      this.cans = this.addMesh(this.canGeo, this.redMat, this.canSpots.length / 2);
    }
    if (this.coneSpots.length) {
      this.cones = this.addMesh(this.coneGeo, this.greenMat, this.coneSpots.length / 2);
    }
  }

  update(frame: FrameContext): void {
    // Lamps burn only while the lamps are on (dusk, night, dark storms).
    const lamps = frame.env.lampsOn;
    const lit = lamps > LIGHTS_ON;
    this.lamps.visible = lit;
    if (lit) {
      const o = Math.min(1, lamps * 1.25);
      this.redLampMat.opacity = o;
      this.greenLampMat.opacity = o;
    }
    this.place(this.cans, this.canSpots, this.canLamps, frame, 0, lit);
    this.place(this.cones, this.coneSpots, this.coneLamps, frame, 100, lit);
  }

  clear(): void {
    for (const mesh of [this.cans, this.cones]) {
      if (mesh) {
        this.scene.remove(mesh);
        mesh.dispose();
      }
    }
    this.lamps.clear();
    this.cans = null;
    this.cones = null;
    this.canSpots = [];
    this.coneSpots = [];
    this.canLamps = [];
    this.coneLamps = [];
  }

  dispose(): void {
    this.clear();
    this.scene.remove(this.lamps);
    this.canGeo.dispose();
    this.coneGeo.dispose();
    this.redMat.dispose();
    this.greenMat.dispose();
    this.redLampMat.dispose();
    this.greenLampMat.dispose();
    this.lampTex.dispose();
  }

  private makeLamp(red: boolean, offset: number): MarkLamp {
    const character = lateralMarkCharacter(red);
    const sprite = new THREE.Sprite(red ? this.redLampMat : this.greenLampMat);
    sprite.visible = false;
    sprite.scale.setScalar(LAMP_SIZE);
    this.lamps.add(sprite);
    return {
      sprite,
      character,
      offset,
      top: (red ? CAN_HEIGHT : CONE_HEIGHT) + LAMP_CLEARANCE,
    };
  }

  private addMesh(geo: THREE.BufferGeometry, mat: THREE.Material, count: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // bobbing every frame; a few dozen tiny meshes
    mesh.castShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private place(
    mesh: THREE.InstancedMesh | null,
    spots: number[],
    lamps: readonly MarkLamp[],
    frame: FrameContext,
    seed: number,
    lit: boolean,
  ): void {
    if (!mesh) {
      return;
    }
    const { t, waves } = frame;
    for (let i = 0; i < spots.length; i += 2) {
      const x = spots[i];
      const z = spots[i + 1];
      const k = seed + i;
      EULER.set(Math.sin(t * 1.3 + k * 0.7) * ROLL, 0, Math.cos(t * 1.1 + k * 1.3) * ROLL);
      this.q.setFromEuler(EULER);
      this.m.compose(this.p.set(x, waves.height(x, z, t) - DRAFT, z), this.q, this.s);
      mesh.setMatrixAt(i / 2, this.m);
      const lamp = lamps[i / 2];
      if (lamp) {
        this.placeLamp(lamp, x, z, frame, lit);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // The lamp rides on top of the rocking mark; dark between its flashes and beyond the fog.
  private placeLamp(lamp: MarkLamp, x: number, z: number, frame: FrameContext, lit: boolean): void {
    const sprite = lamp.sprite;
    const on = lit ? lightIntensity(lamp.character, frame.t, lamp.offset) : 0;
    sprite.visible = on > 0.02 && Math.hypot(x - frame.focusX, z - frame.focusY) < VIEW_RADIUS;
    if (sprite.visible) {
      sprite.position.set(0, lamp.top, 0).applyMatrix4(this.m);
      sprite.scale.setScalar(LAMP_SIZE * (0.55 + 0.45 * on));
    }
  }
}
