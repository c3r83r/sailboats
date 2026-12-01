import * as THREE from 'three';

/** Emissive tint marking the player's own hull. */
export const PLAYER_HULL_GLOW = '#3a2e00';

/** Shared textures nobody holds any more are kept for a while (riders drift in and out of view); at most this many. */
export const MAX_IDLE_SHARED_TEXTURES = 8;

/** A texture shared by key and the number of boats holding it. */
interface SharedTexture {
  readonly texture: THREE.Texture;
  users: number;
}

/**
 * Registry of the shared (per vessel class) geometries, materials and
 * textures, freed together by {@link dispose}. Also keeps the per-quality
 * material tuning: on the PBR levels each standard material takes its own
 * environment-reflection strength (varnish vs canvas vs metal); on low there
 * is no environment map, so the value is moot and the look stays as it was.
 * Textures shared by key (one per sail or kite design, however many riders
 * fly it) are counted: built on first use, freed once no boat holds them.
 */
export class ModelResources {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly envIntensity = new Map<THREE.Material, number>();
  private readonly shared = new Map<string, SharedTexture>();
  /** Keys of the shared textures nobody holds, oldest first. */
  private readonly idle: string[] = [];
  private pbr = false;

  geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  /** Registers a shared material; `pbrEnv` is its environment-reflection strength on medium/high. */
  mat<T extends THREE.Material>(m: T, pbrEnv = 1): T {
    this.materials.push(m);
    this.envIntensity.set(m, pbrEnv);
    this.applyTo(m, pbrEnv);
    return m;
  }

  tex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  /**
   * The texture shared under `key` (e.g. one sail design), built by `make`
   * the first time anyone asks for it; every boat holding it hands it back
   * with {@link releaseShared}.
   */
  sharedTexture(key: string, make: () => THREE.Texture): THREE.Texture {
    let entry = this.shared.get(key);
    if (!entry) {
      entry = { texture: make(), users: 0 };
      this.shared.set(key, entry);
    } else if (entry.users === 0) {
      const at = this.idle.indexOf(key);
      if (at >= 0) {
        this.idle.splice(at, 1);
      }
    }
    entry.users++;
    return entry.texture;
  }

  /**
   * One boat less holds the shared texture `key`. Once nobody does it waits
   * among the last few idle ones (a rider coming back into view finds it),
   * then is freed.
   */
  releaseShared(key: string): void {
    const entry = this.shared.get(key);
    if (!entry || entry.users === 0) {
      return;
    }
    entry.users--;
    if (entry.users > 0) {
      return;
    }
    this.idle.push(key);
    while (this.idle.length > MAX_IDLE_SHARED_TEXTURES) {
      const oldest = this.idle.shift() as string;
      this.shared.get(oldest)?.texture.dispose();
      this.shared.delete(oldest);
    }
  }

  /** Shared textures alive: held by boats, or idle. */
  get sharedTextureCount(): number {
    return this.shared.size;
  }

  /** Tunes a material a boat owns itself (not registered; the boat frees it). */
  styleOwned<T extends THREE.Material>(m: T, pbrEnv: number): T {
    this.applyTo(m, pbrEnv);
    return m;
  }

  setPbr(pbr: boolean): void {
    this.pbr = pbr;
    for (const [m, env] of this.envIntensity) {
      this.applyTo(m, env);
    }
  }

  /** The player's hull: same geometry, standard materials cloned with a warm glow. */
  glowHull(template: THREE.Group): THREE.Group {
    const hull = template.clone();
    const swapped = new Map<THREE.Material, THREE.Material>();
    hull.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) {
        return;
      }
      const m = mesh.material as THREE.MeshStandardMaterial;
      if (!m || !m.isMeshStandardMaterial) {
        return;
      }
      let glow = swapped.get(m);
      if (!glow) {
        const clone = m.clone();
        clone.emissive.set(PLAYER_HULL_GLOW);
        glow = this.mat(clone, this.envIntensity.get(m) ?? 1);
        swapped.set(m, glow);
      }
      mesh.material = glow;
    });
    return hull;
  }

  dispose(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.shared.forEach((s) => s.texture.dispose());
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.shared.clear();
    this.idle.length = 0;
    this.envIntensity.clear();
  }

  private applyTo(m: THREE.Material, env: number): void {
    const std = m as THREE.MeshStandardMaterial;
    if (std.isMeshStandardMaterial) {
      std.envMapIntensity = this.pbr ? env : 1;
    }
  }
}
