import * as THREE from 'three';

/** Sets a three.js colour from an sRGB 0..1 triplet (three works in linear). */
export function setSrgb(target: THREE.Color, rgb: readonly number[]): THREE.Color {
  return target.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
}
