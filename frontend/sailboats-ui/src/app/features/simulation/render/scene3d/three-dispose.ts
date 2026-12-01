import * as THREE from 'three';

/** Disposes a material plus every texture referenced by it (maps and shader uniforms). */
export function disposeMaterial(material: THREE.Material | THREE.Material[] | null | undefined): void {
  if (!material) {
    return;
  }
  const list = Array.isArray(material) ? material : [material];
  for (const m of list) {
    for (const value of Object.values(m)) {
      if ((value as THREE.Texture | null)?.isTexture) {
        (value as THREE.Texture).dispose();
      }
    }
    const uniforms = (m as THREE.ShaderMaterial).uniforms;
    if (uniforms) {
      for (const u of Object.values(uniforms)) {
        if ((u?.value as THREE.Texture | null)?.isTexture) {
          (u.value as THREE.Texture).dispose();
        }
      }
    }
    m.dispose();
  }
}

/**
 * Frees every geometry, material and texture under `root`. Safe on shared
 * resources (three.js ignores a second dispose), so it can be used as a final
 * sweep of the whole scene on destroy.
 */
export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const withGeo = obj as THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    withGeo.geometry?.dispose();
    disposeMaterial(withGeo.material);
  });
}
