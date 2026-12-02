import {
  ALTOCUMULUS_DECK,
  cellHash,
  CIRROCUMULUS_DECK,
  CloudKind,
  createDeckCloud,
  DeckCloud,
  DeckCloudSpec,
  fillLayout,
  FRACTUS_DECK,
  LAYOUT_PUFFS,
  placeDeckClouds,
  PUFF_STRIDE,
  STRATOCUMULUS_DECK,
  VOL_ANVIL,
  VOL_SELF,
} from './cloud-field';

const DECKS: readonly DeckCloudSpec[] = [STRATOCUMULUS_DECK, FRACTUS_DECK, ALTOCUMULUS_DECK, CIRROCUMULUS_DECK];
const RANGE = 120;

interface Placed {
  driftX?: number;
  driftZ?: number;
  cx?: number;
  cz?: number;
  range?: number;
}

function place(spec: DeckCloudSpec, cover: number, at: Placed = {}): DeckCloud[] {
  const pool = Array.from({ length: 4000 }, createDeckCloud);
  const n = placeDeckClouds(spec, cover, 1, at.driftX ?? 0, at.driftZ ?? 0, at.cx ?? 0, at.cz ?? 0, at.range ?? RANGE, pool);
  expect(n).toBeLessThan(pool.length);
  return pool.slice(0, n).map((c) => ({ ...c }));
}

function mean(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

interface Puff {
  dx: number;
  dz: number;
  h: number;
  width: number;
  height: number;
  vol: number;
}

function layout(kind: CloudKind, count: number, seed = 3): Puff[] {
  const l = new Float32Array(LAYOUT_PUFFS * PUFF_STRIDE);
  const n = fillLayout(kind, seed, count, l);
  return Array.from({ length: n }, (_, j) => {
    const o = j * PUFF_STRIDE;
    return { dx: l[o], dz: l[o + 1], h: l[o + 2], width: l[o + 3], height: l[o + 4], vol: l[o + 6] };
  });
}

describe('cloud field', () => {
  it("maps a deck's cover to how many clouds there are and how big, covering about that much of the sky", () => {
    for (const spec of DECKS) {
      expect(place(spec, 0)).toHaveLength(0);
      const skies = [0.1, 0.3, 0.6, 0.9].map((cover) => place(spec, cover));
      for (let i = 1; i < skies.length; i++) {
        expect(skies[i].length).toBeGreaterThan(skies[i - 1].length);
        expect(mean(skies[i].map((c) => c.r))).toBeGreaterThan(mean(skies[i - 1].map((c) => c.r)));
      }
      // Over a wide stretch of sky (hundreds of grid cells, so the count is not left to chance).
      const inner = 400;
      for (const cover of [0.2, 0.4, 0.7]) {
        const area = place(spec, cover, { range: inner + 30 })
          .filter((c) => Math.hypot(c.x, c.z) < inner)
          .reduce((s, c) => s + Math.PI * c.r * c.r * c.stretch, 0);
        const covered = area / (Math.PI * inner * inner);
        expect(covered).toBeGreaterThan(cover * 0.6);
        expect(covered).toBeLessThan(cover * 1.5);
      }
    }
  });

  it('keeps the clouds few and big: a thin deck is a scattering of separate clouds, not a pattern', () => {
    // Stratocumulus at a third of the sky: some dozens of rafts in a 120-unit (600 m) circle (a quarter of
    // them in view), each 10-20 units across - wider than the deck hangs above the camera, so overhead one
    // raft fills a good part of the view.
    const sc = place(STRATOCUMULUS_DECK, 0.35);
    expect(sc.length).toBeGreaterThan(40);
    expect(sc.length).toBeLessThan(140);
    expect(mean(sc.map((c) => c.r))).toBeGreaterThan(5);
    // Wide and flat-ish rafts.
    for (const c of sc) {
      expect(c.r).toBeGreaterThan(2.5 * c.depth);
    }
    // Altocumulus: a patch of separate rounded cloudlets; cirrocumulus: a few thin flat sheets, thinner for their
    // size. Each puff of either is shaded on its own.
    const ac = layout('altocumulus', 5);
    for (let i = 0; i < ac.length; i++) {
      for (let j = i + 1; j < ac.length; j++) {
        const apart = Math.hypot(ac[i].dx - ac[j].dx, ac[i].dz - ac[j].dz);
        expect(apart).toBeGreaterThan(0.35 * (ac[i].width + ac[j].width)); // they touch at most, never merge
      }
    }
    expect(CIRROCUMULUS_DECK.depth).toBeLessThan(0.7 * ALTOCUMULUS_DECK.depth);
    expect(mean(layout('cirrocumulus', 5).map((p) => p.width))).toBeGreaterThan(mean(ac.map((p) => p.width)));
    expect(layout('cirrocumulus', 5).every((p) => p.vol === VOL_SELF)).toBe(true);
    expect(ac.every((p) => p.vol === VOL_SELF)).toBe(true);
  });

  it('builds cumulus as flat-based domes and a cumulonimbus as a tower with its anvil downwind, most important puffs first', () => {
    const cu = layout('cumulus', 10);
    expect(Math.min(...cu.map((p) => p.h - p.height / 2))).toBeLessThan(0.05); // down to the flat base
    expect(Math.max(...cu.map((p) => p.h + p.height / 2))).toBeGreaterThan(0.9); // up to the top
    expect(Math.max(...cu.map((p) => Math.hypot(p.dx, p.dz) + p.width / 2))).toBeLessThan(1.2); // within its radius

    const cb = layout('cumulonimbus', 32);
    const anvil = cb.filter((p) => p.vol === VOL_ANVIL);
    const tower = cb.filter((p) => p.vol !== VOL_ANVIL);
    expect(anvil.length).toBeGreaterThan(8);
    expect(Math.min(...anvil.map((p) => p.h))).toBeGreaterThan(0.85);
    expect(Math.max(...tower.map((p) => p.h))).toBeLessThan(0.85);
    expect(mean(anvil.map((p) => p.dx))).toBeGreaterThan(0.3); // spreading downwind
    const reach = (ps: Puff[]) => Math.max(...ps.map((p) => Math.hypot(p.dx, p.dz) + p.width / 2));
    expect(reach(anvil)).toBeGreaterThan(1.3 * reach(tower));
    // Low quality's twelve puffs: already tower, anvil and base.
    const few = layout('cumulonimbus', 12);
    expect(few.some((p) => p.vol === VOL_ANVIL) && few.some((p) => p.h < 0.15)).toBe(true);
    // Fewer puffs keep the same shape: the first ones are the same whatever the count.
    expect(few).toEqual(cb.slice(0, 12));
    // The same seed, the same cloud (every player sees the same cell alike).
    expect(layout('congestus', 16, 99)).toEqual(layout('congestus', 16, 99));
    expect(layout('congestus', 16, 99)).not.toEqual(layout('congestus', 16, 98));
  });

  it('gives every grid cell its own cloud: no repeats, no mirrored sky', () => {
    const seen = new Set<number>();
    for (let i = -30; i <= 30; i++) {
      for (let j = -30; j <= 30; j++) {
        seen.add(cellHash(i, j, STRATOCUMULUS_DECK.salt));
        if (i !== 0 || j !== 0) {
          expect(cellHash(-i, -j, 11)).not.toBe(cellHash(i, j, 11));
        }
      }
    }
    expect(seen.size).toBe(61 * 61);
    expect(cellHash(4, 7, 11)).not.toBe(cellHash(4, 7, 23)); // every deck its own
  });

  it('keeps the clouds still in the drifting air: no reshuffling with cover, drift or the camera moving on', () => {
    for (const spec of DECKS) {
      const sky = place(spec, 0.3);
      expect(sky.length).toBeGreaterThan(0);
      expect(place(spec, 0.3)).toEqual(sky);

      // More cover: every cloud stays where it was (bigger), new ones join.
      const more = place(spec, 0.5);
      const bySeed = new Map(more.map((c) => [c.seed, c]));
      for (const c of sky) {
        const m = bySeed.get(c.seed);
        expect(m).toBeDefined();
        expect([m?.x, m?.z, m?.angle, m?.stretch]).toEqual([c.x, c.z, c.angle, c.stretch]);
        expect(m?.r).toBeGreaterThanOrEqual(c.r);
      }
      expect(more.length).toBeGreaterThan(sky.length);

      // The wind carries the whole deck along (the camera drifting with it sees the same sky).
      const drifted = place(spec, 0.3, { driftX: 7.5, driftZ: -3.25, cx: 7.5, cz: -3.25 });
      expect(drifted.map((c) => c.seed)).toEqual(sky.map((c) => c.seed));
      drifted.forEach((c, i) => {
        expect(c.x - 7.5).toBeCloseTo(sky[i].x, 9);
        expect(c.z + 3.25).toBeCloseTo(sky[i].z, 9);
      });

      // The camera moving on: the clouds both views share stay as they were.
      const moved = new Map(place(spec, 0.3, { cx: 30, cz: 10 }).map((c) => [c.seed, c]));
      const shared = sky.filter((c) => Math.hypot(c.x - 15, c.z - 5) < 60);
      expect(shared.length).toBeGreaterThan(0);
      for (const c of shared) {
        expect(moved.get(c.seed)).toEqual(c);
      }
    }
  });
});
