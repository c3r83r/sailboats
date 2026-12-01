// Mouse on the 2D map: tells a click (drop / remove a mark) from a drag (pan
// the view), and holds clicks back for the double-click window. No Angular,
// no DOM: the canvas feeds it pointer positions.

/** A press that moves less than this (px) is a click, not a drag; a finger gets more room. */
export const CLICK_SLOP_PX = 5;
export const TAP_SLOP_PX = 10;

/** A press that ended without moving: which button, Shift held. */
export interface MapClick {
  button: number;
  shift: boolean;
}

/** One press on the map: a click until the pointer moves far enough to make it a drag. */
export class ClickOrDrag {
  private press: { x: number; y: number; button: number; shift: boolean; slop: number } | null = null;
  private drag = false;

  /** True once the press has turned into a drag. */
  get dragging(): boolean {
    return this.drag;
  }

  /** A press at (x, y); `slopPx` is how far it may wander and still be a click. */
  down(x: number, y: number, button: number, shift: boolean, slopPx = CLICK_SLOP_PX): void {
    this.press = { x, y, button, shift, slop: slopPx };
    this.drag = false;
  }

  /** The pointer moved: true while the press is a drag (from the first move past the slop on). */
  move(x: number, y: number): boolean {
    const p = this.press;
    if (p && !this.drag && Math.hypot(x - p.x, y - p.y) >= p.slop) {
      this.drag = true;
    }
    return this.drag;
  }

  /** The press ended: the click it was, or null after a drag (or without a press). */
  up(shift = false): MapClick | null {
    const p = this.press;
    const dragged = this.drag;
    this.reset();
    return p && !dragged ? { button: p.button, shift: p.shift || shift } : null;
  }

  reset(): void {
    this.press = null;
    this.drag = false;
  }
}

/**
 * Clicks that drop marks wait `delayMs` before they go out, so the second
 * click of a double-click (which recentres the view) can call them off:
 * {@link cancel} drops everything still waiting. Separate clicks in a row all
 * go out together when the first one's wait is over.
 */
export class DelayedClicks<T> {
  private queued: T[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly delayMs: number,
    private readonly flush: (items: T[]) => void,
  ) {}

  get pending(): number {
    return this.queued.length;
  }

  push(item: T): void {
    this.queued.push(item);
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        const items = this.queued;
        this.queued = [];
        if (items.length) {
          this.flush(items);
        }
      }, this.delayMs);
    }
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queued = [];
  }
}
