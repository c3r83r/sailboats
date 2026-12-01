import { CLICK_SLOP_PX, ClickOrDrag, DelayedClicks, TAP_SLOP_PX } from './map-gestures';

describe('ClickOrDrag (2D map)', () => {
  it('is a click while the pointer stays put, with its button and Shift', () => {
    const g = new ClickOrDrag();
    g.down(100, 100, 0, false);
    expect(g.move(102, 101)).toBe(false);
    expect(g.up()).toEqual({ button: 0, shift: false });

    g.down(100, 100, 2, false);
    expect(g.up()).toEqual({ button: 2, shift: false }); // right click
    g.down(100, 100, 0, true);
    expect(g.up()).toEqual({ button: 0, shift: true });
    g.down(100, 100, 0, false);
    expect(g.up(true)).toEqual({ button: 0, shift: true }); // Shift pressed before letting go
  });

  it('turns into a drag (a pan) once it moves far enough, and stays one', () => {
    const g = new ClickOrDrag();
    g.down(100, 100, 0, false);
    expect(g.dragging).toBe(false);
    expect(g.move(100 + CLICK_SLOP_PX, 100)).toBe(true);
    expect(g.dragging).toBe(true);
    expect(g.move(100, 100)).toBe(true); // back where it started: still a drag
    expect(g.up()).toBeNull();
    expect(g.dragging).toBe(false);
  });

  it('gives a finger more room before a tap turns into a pan', () => {
    const g = new ClickOrDrag();
    g.down(100, 100, 0, false, TAP_SLOP_PX);
    expect(g.move(100 + CLICK_SLOP_PX + 1, 100)).toBe(false);
    expect(g.up()).toEqual({ button: 0, shift: false });
    g.down(100, 100, 0, false, TAP_SLOP_PX);
    expect(g.move(100 + TAP_SLOP_PX, 100)).toBe(true);
  });

  it('is nothing without a press, or after a reset (window lost focus)', () => {
    const g = new ClickOrDrag();
    expect(g.move(10, 10)).toBe(false);
    expect(g.up()).toBeNull();
    g.down(0, 0, 0, false);
    g.reset();
    expect(g.up()).toBeNull();
  });
});

describe('DelayedClicks (2D map)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('lets a click through after the double-click window', () => {
    const out: number[][] = [];
    const clicks = new DelayedClicks<number>(300, (items) => out.push(items));
    clicks.push(1);
    jest.advanceTimersByTime(299);
    expect(out).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(out).toEqual([[1]]);
    expect(clicks.pending).toBe(0);
  });

  it('drops the clicks of a double-click', () => {
    const out: number[][] = [];
    const clicks = new DelayedClicks<number>(300, (items) => out.push(items));
    clicks.push(1);
    jest.advanceTimersByTime(120);
    clicks.push(2);
    clicks.cancel(); // the dblclick event
    jest.advanceTimersByTime(1000);
    expect(out).toEqual([]);
  });

  it('keeps separate quick clicks (no double-click) and sends them together', () => {
    const out: number[][] = [];
    const clicks = new DelayedClicks<number>(300, (items) => out.push(items));
    clicks.push(1);
    jest.advanceTimersByTime(200);
    clicks.push(2);
    jest.advanceTimersByTime(100);
    expect(out).toEqual([[1, 2]]);
    clicks.push(3);
    jest.advanceTimersByTime(300);
    expect(out).toEqual([[1, 2], [3]]);
  });
});
