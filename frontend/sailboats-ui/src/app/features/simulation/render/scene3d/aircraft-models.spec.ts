import * as THREE from 'three';
import { Airfield } from '../../../../store/simulation/simulation.models';
import { AircraftKind, VESSELS, VESSEL_ORDER } from '../../vessels/vessel-catalog';
import { AirfieldLayer } from './airfield-layer';
import { AircraftDriver, AircraftKit } from './aircraft-models';
import { BoatVisual, RigParams, VESSEL_FRAMING, createRigParams, vesselWorldLength } from './boat-visual';
import { BoatModelFactory } from './boat-model-factory';
import { ModelResources } from './model-resources';
import { FrameContext } from './scene-types';
import { TerrainRelief } from './terrain-mesh';

const KINDS = VESSEL_ORDER.filter((id) => !!VESSELS[id].air) as AircraftKind[];
const parts = (v: BoatVisual) => v.driver as unknown as AircraftDriver;

function params(over: Partial<RigParams> = {}): RigParams {
  return Object.assign(createRigParams(), { dt: 1 / 30, t: 0 }, over);
}

function run(visual: BoatVisual, p: RigParams, seconds: number): void {
  for (let t = 0; t < seconds; t += p.dt) {
    p.t += p.dt;
    visual.driver?.update(p);
  }
}

function box(o: THREE.Object3D): THREE.Box3 {
  o.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(o);
}

describe('aircraft models', () => {
  beforeAll(() => {
    // No 2D canvas in jsdom: the envelope design is painted in the browser only.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('builds every aircraft on floats at its catalogue size, its span reaching past the hull', () => {
    const factory = new BoatModelFactory();
    for (const kind of KINDS) {
      const visual = factory.createBoat('a-' + kind, false, kind);
      expect(visual.vessel).toBe(kind);
      const hull = box(visual.hull);
      expect((hull.max.x - hull.min.x) / vesselWorldLength(kind)).toBeGreaterThan(0.85);
      expect(hull.min.y).toBeGreaterThanOrEqual(-0.01); // floats / skids / basket on the surface
      run(visual, params({ airFlying: true, airPower: 1, airWing: 1 }), 0.5);
      // Rotor, wing, canopy or envelope reach out to the catalogue span (scaled like the lengths).
      const all = box(visual.group);
      const across = all.max.z - all.min.z;
      const span = (VESSELS[kind].span ?? 0) * (vesselWorldLength(kind) / VESSELS[kind].length);
      expect(across / span).toBeGreaterThan(0.85);
      expect(across / span).toBeLessThan(1.25);
      expect(visual.cannonPivots).toEqual([]);
      expect(VESSEL_FRAMING[kind].radius).toBeGreaterThan(1);
      visual.dispose();
    }
    factory.dispose();
  });

  it('spins the rotor and the propellers with the power, a blurred disc at speed', () => {
    const factory = new BoatModelFactory();
    for (const kind of ['helicopter', 'floatplane', 'paramotor'] as AircraftKind[]) {
      const visual = factory.createBoat('s-' + kind, false, kind);
      const d = parts(visual);
      run(visual, params({ airPower: 0 }), 0.5);
      const spinner = (d.rotor ?? d.prop)!;
      const still = spinner.rotation.y + spinner.rotation.x;
      expect(d.disc?.visible).toBe(false);
      run(visual, params({ airPower: 1 }), 0.3);
      expect(spinner.rotation.y + spinner.rotation.x).not.toBeCloseTo(still, 3);
      expect(d.disc?.visible).toBe(true);
      expect((d.disc?.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThan(0.1);
      visual.dispose();
    }
    factory.dispose();
  });

  it('lays the paraglider wing out behind the pilot on the ground and swings it overhead to fly', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('pg', false, 'paraglider');
    const d = parts(visual);
    run(visual, params({ airWing: 0 }), 2);
    expect(d.canopy!.rotation.z).toBeGreaterThan(1.3);
    const lying = box(d.canopy!);
    run(visual, params({ airFlying: true, airWing: 1 }), 3);
    expect(d.canopy!.rotation.z).toBeLessThan(0.05);
    const flying = box(d.canopy!);
    expect(flying.max.y).toBeGreaterThan(lying.max.y + 0.5);
    // The lines follow the canopy up.
    const lines = d.lines!.getAttribute('position') as THREE.BufferAttribute;
    let top = 0;
    for (let i = 0; i < lines.count; i++) {
      top = Math.max(top, lines.getY(i));
    }
    expect(top).toBeGreaterThan(1.5);
    visual.dispose();
    factory.dispose();
  });

  it('lights the balloon burner while it burns and rings the water under a craft afloat', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('bal', false, 'balloon');
    const d = parts(visual);
    run(visual, params({ airPower: 0 }), 0.2);
    expect(d.flame!.visible).toBe(false);
    run(visual, params({ airPower: 1 }), 0.2);
    expect(d.flame!.visible).toBe(true);
    expect(d.ripple!.visible).toBe(false);
    run(visual, params({ airAfloat: true }), 0.5);
    expect(d.ripple!.visible).toBe(true);
    run(visual, params({ airAfloat: true, sunk: true }), 0.2);
    expect(d.ripple!.visible).toBe(false);
    expect(d.flame!.visible).toBe(false);
    visual.dispose();
    factory.dispose();
  });

  it('frees what each craft owns and hands the envelope design back', () => {
    const res = new ModelResources();
    const kit = new AircraftKit(res, 'balloon');
    const a = kit.create('one', false);
    const b = kit.create('one', true);
    expect(res.sharedTextureCount).toBe(1);
    const owned = parts(a).owned.map((o) => jest.spyOn(o, 'dispose'));
    a.dispose();
    owned.forEach((s) => expect(s).toHaveBeenCalled());
    b.dispose();
    expect(res.sharedTextureCount).toBe(1); // idle, kept for a while
    res.dispose();
  });

  it('keeps every aircraft finite through broken parameters', () => {
    const factory = new BoatModelFactory();
    for (const kind of KINDS) {
      const visual = factory.createBoat('n-' + kind, true, kind);
      run(visual, params({ airPower: Number.NaN, airWing: Number.NaN, heelRad: Number.NaN, dt: 1 / 30 }), 0.3);
      visual.group.updateMatrixWorld(true);
      visual.group.traverse((o) => {
        for (const v of o.matrixWorld.elements) {
          expect(Number.isFinite(v)).toBe(true);
        }
      });
      visual.dispose();
    }
    factory.dispose();
  });
});

describe('landing sites in 3D', () => {
  const relief = { yAt: (x: number) => (x > 25 ? 0.4 : -0.5) } as unknown as TerrainRelief;
  const sites: Airfield[] = [
    { id: 'heli-1', kind: 'helipad', x: 30, y: 10, heading: 0, size: 1.6 },
    { id: 'field-1', kind: 'field', x: 40, y: 12, heading: 0, size: 3 },
    { id: 'launch-1', kind: 'launch', x: 34, y: 20, heading: 135, size: 2 },
    { id: 'sea-1', kind: 'seaplane', x: 24, y: 8, heading: 180, size: 1.3 },
  ];

  it('builds the four kinds on the relief and turns the windsocks with the wind', () => {
    const scene = new THREE.Scene();
    const layer = new AirfieldLayer(scene);
    layer.build(sites, relief);
    expect(layer.siteCount).toBe(4);
    const pad = scene.getObjectByName('helipad:heli-1')!;
    const padBox = box(pad);
    expect(padBox.max.y).toBeGreaterThan(0.4); // on the ground, not in it
    layer.update({ windDirection: 90, t: 0 } as FrameContext);
    expect(layer.socks.length).toBe(4);
    expect(layer.socks[0].rotation.y).toBeCloseTo(-Math.PI / 2, 5); // streaming toward +y (scene +z)
    // A new map rebuilds; leaving it clears.
    layer.build(sites.slice(0, 1), relief);
    expect(layer.siteCount).toBe(1);
    layer.clear();
    expect(layer.siteCount).toBe(0);
    layer.dispose();
    expect(scene.getObjectByName('airfields')).toBeUndefined();
  });
});
