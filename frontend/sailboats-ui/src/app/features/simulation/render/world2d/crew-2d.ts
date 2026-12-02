import { crewSeats } from '../../crew/crew';
import { vesselOf } from '../../vessels/vessel-catalog';

/**
 * Crew on deck in the 2D chart: a head (life-jacket yellow) at each seat in
 * use, in boarding order. `x` / `y` is the hull centre on screen, `ppu` the
 * pixels per world unit the hull is drawn with.
 */
export function drawCrew2D(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  headingDeg: number,
  ppu: number,
  vessel: string | undefined,
  count: number,
): void {
  const seats = crewSeats(vessel, count);
  if (!seats.length) {
    return;
  }
  const spec = vesselOf(vessel);
  const h = (headingDeg * Math.PI) / 180;
  const cos = Math.cos(h);
  const sin = Math.sin(h);
  const r = Math.max(1.6, 0.07 * ppu);
  ctx.save();
  ctx.fillStyle = '#ffcf4a';
  ctx.strokeStyle = 'rgba(20, 24, 30, 0.85)';
  ctx.lineWidth = Math.max(0.8, r * 0.35);
  for (const [along, across] of seats) {
    // Bow along local +x, starboard along local +y (as the hull sprites).
    const ax = (along * spec.length * ppu) / 2;
    const ay = (across * spec.beam * ppu) / 2;
    ctx.beginPath();
    ctx.arc(x + cos * ax - sin * ay, y + sin * ax + cos * ay, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
