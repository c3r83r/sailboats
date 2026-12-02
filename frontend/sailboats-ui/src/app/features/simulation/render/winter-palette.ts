// Winter colours shared by the 2D canvas and the 3D scene (no three.js): snow
// over the land (sRGB bytes in, sRGB bytes out), and the ice of a frozen lake.

/** Fresh snow (sRGB 0..255), faintly blue in the shade. */
export const SNOW_RGB: readonly [number, number, number] = [240, 245, 250];
const SNOW_SHADE: readonly [number, number, number] = [214, 224, 236];
/** Pale blue-white lake ice, darker clear ("black") ice, and wind-blown snow on it (CSS colours). */
export const ICE_COLOR = '#cfe3ee';
export const ICE_DARK = '#9fbccd';
export const ICE_SNOW = '#f3f7fb';
export const ICE_CRACK = 'rgba(70, 104, 128, 0.55)';

/**
 * A land colour under snow: open ground, sand and grass disappear under a
 * white cover; the darker a colour (forest, rock), the more of it still shows
 * through - snow-dusted conifers and grey crags rather than a blank sheet.
 * Writes sRGB bytes into `out` (and returns it).
 */
export function snowOver(r: number, g: number, b: number, out: number[] | Uint8ClampedArray, o = 0): number[] | Uint8ClampedArray {
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  // Light ground: almost all snow; dark forest: a third of it shows through.
  const cover = 0.62 + 0.33 * Math.min(1, Math.max(0, (lum - 0.25) / 0.45));
  // Dark things under snow look cold: shade them blue-grey before mixing.
  const shade = 1 - cover;
  const grey = (r + g + b) / 3;
  out[o] = Math.round(SNOW_RGB[0] * cover + (r * 0.55 + grey * 0.25 + SNOW_SHADE[0] * 0.2) * shade);
  out[o + 1] = Math.round(SNOW_RGB[1] * cover + (g * 0.55 + grey * 0.25 + SNOW_SHADE[1] * 0.2) * shade);
  out[o + 2] = Math.round(SNOW_RGB[2] * cover + (b * 0.55 + grey * 0.25 + SNOW_SHADE[2] * 0.2) * shade);
  return out;
}

/** A whole sRGB land table (r, g, b per entry) under snow, as a new table. */
export function snowTable(land: ArrayLike<number>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(land.length);
  for (let k = 0; k + 2 < land.length; k += 3) {
    snowOver(land[k], land[k + 1], land[k + 2], out, k);
  }
  return out;
}
