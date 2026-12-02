import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { NEVER, of, throwError } from 'rxjs';
import { AppComponent } from './app.component';
import { AuthService } from './core/services/auth.service';
import { PublicStatsService } from './core/services/public-stats.service';
import { SimulationWsService } from './core/services/simulation-ws.service';
import { SimulationActions } from './store/simulation/simulation.actions';
import { HelmControlState, Mark } from './store/simulation/simulation.models';
import { simulationFeatureKey, simulationReducer } from './store/simulation/simulation.reducer';

// The 3D view (three.js examples are ES modules jest does not transform) is
// not needed here: the shell is built without its template.
jest.mock('./features/simulation/components/scene-3d/scene-3d.component', () => ({ Scene3dComponent: class {} }));

/** The game shell's mark keys: B / Shift+B / N / Shift+N, once per press, on any vessel. */
describe('AppComponent: mark keys', () => {
  const ME = 'user-1';
  const mark = (id: string, x: number, y: number, shared: boolean, ownerId = ME): Mark => ({
    id,
    ownerId,
    ownerName: ownerId === ME ? 'Ala' : 'Ola',
    x,
    y,
    number: 1,
    shared,
  });
  // The boat sits at (5, 5).
  const myPrivate = mark('mine', 6, 5, false);
  const myShared = mark('my-shared', 5, 7.5, true);
  const theirs = mark('theirs', 5.2, 5, true, 'user-2');

  let app: AppComponent;
  let dispatched: Action[];

  beforeEach(() => {
    jest.useFakeTimers(); // the helm loop never ticks on its own here
    const state = {
      ...simulationReducer(undefined, { type: '@@init' }),
      playerBoatId: ME,
      boats: [{ boatId: ME, x: 5, y: 5, heading: 0, speed: 0, rudder: 0, sailTrim: 0 }],
      sharedMarks: [theirs, myShared],
      myMarks: [myPrivate],
    };
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({ initialState: { [simulationFeatureKey]: state } }),
        { provide: AuthService, useValue: { refresh: () => throwError(() => new Error('no session')), token: null } },
        { provide: PublicStatsService, useValue: { stats$: of(null), refresh: () => undefined } },
        { provide: SimulationWsService, useValue: { status$: () => NEVER, isOpen: false } },
      ],
    });
    const store = TestBed.inject(MockStore);
    dispatched = [];
    jest.spyOn(store, 'dispatch').mockImplementation((action: Action) => {
      dispatched.push(action);
    });
    app = TestBed.runInInjectionContext(() => new AppComponent());
    app.ngOnInit();
    app.started = true;
  });

  afterEach(() => {
    app.ngOnDestroy();
    jest.useRealTimers();
  });

  const down = (code: string, init: KeyboardEventInit = {}) =>
    app.onKeyDown(new KeyboardEvent('keydown', { code, key: code.replace(/^Key/, '').toLowerCase(), ...init }));
  const up = (code: string) => app.onKeyUp(new KeyboardEvent('keyup', { code, key: code.replace(/^Key/, '').toLowerCase() }));
  const pressed = () => (app as unknown as { pressed: Set<string> }).pressed;

  it('B drops a private mark over the side, Shift+B a shared one, once per press', () => {
    down('KeyB');
    down('KeyB', { repeat: true });
    down('KeyB', { repeat: true });
    up('KeyB');
    down('KeyB', { shiftKey: true });
    expect(dispatched).toEqual([SimulationActions.placeMark({ shared: false }), SimulationActions.placeMark({ shared: true })]);
  });

  it('takes a held Shift into account even when the event does not carry it', () => {
    down('ShiftLeft', { key: 'Shift' });
    down('KeyB');
    up('ShiftLeft');
    down('KeyB');
    expect(dispatched).toEqual([SimulationActions.placeMark({ shared: true }), SimulationActions.placeMark({ shared: false })]);
  });

  it('N removes our own nearest mark (not someone else\'s nearer one), Shift+N all our private ones', () => {
    down('KeyN');
    up('KeyN');
    down('KeyN', { shiftKey: true });
    expect(dispatched).toEqual([SimulationActions.removeMark({ id: 'mine' }), SimulationActions.clearMarks({ shared: false })]);
  });

  it('N with none of our marks in reach does nothing', () => {
    TestBed.inject(MockStore).setState({
      [simulationFeatureKey]: {
        ...simulationReducer(undefined, { type: '@@init' }),
        playerBoatId: ME,
        boats: [{ boatId: ME, x: 50, y: 50, heading: 0, speed: 0, rudder: 0, sailTrim: 0 }],
        sharedMarks: [theirs, myShared],
        myMarks: [myPrivate],
      },
    });
    dispatched.length = 0;
    down('KeyN');
    expect(dispatched.filter((a) => a.type === SimulationActions.removeMark.type)).toEqual([]);
  });

  it('leaves the reefing keys alone and stays quiet while an overlay is open', () => {
    down('ShiftLeft', { key: 'Shift' });
    down('KeyG', { shiftKey: true });
    down('KeyF', { shiftKey: true });
    expect(pressed().has('g')).toBe(true);
    expect(pressed().has('f')).toBe(true);
    expect(pressed().has('shift')).toBe(true);
    expect(dispatched).toEqual([]);

    app.openLakeBrowser();
    down('KeyB');
    down('KeyN');
    expect(dispatched).toEqual([]);
  });

  it('a click on the 2D map and a right click on our mark go to the store too', () => {
    app.onPlaceMark({ shared: true, x: 3.5, y: 2 });
    app.onRemoveMark('mine');
    expect(dispatched).toEqual([
      SimulationActions.placeMark({ shared: true, x: 3.5, y: 2 }),
      SimulationActions.removeMark({ id: 'mine' }),
    ]);
  });
});

/** The keelboat outboard lever on R / V: full astern, half astern, neutral, half and full ahead. */
describe('AppComponent: outboard lever keys', () => {
  const ME = 'user-1';
  let app: AppComponent;
  let dispatched: Action[];

  beforeEach(() => {
    jest.useFakeTimers();
    const state = {
      ...simulationReducer(undefined, { type: '@@init' }),
      playerBoatId: ME,
      boats: [{ boatId: ME, x: 5, y: 5, heading: 0, speed: 0, rudder: 0, sailTrim: 0, vessel: 'sloop' }],
    };
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({ initialState: { [simulationFeatureKey]: state } }),
        { provide: AuthService, useValue: { refresh: () => throwError(() => new Error('no session')), token: null } },
        { provide: PublicStatsService, useValue: { stats$: of(null), refresh: () => undefined } },
        { provide: SimulationWsService, useValue: { status$: () => NEVER, isOpen: false } },
      ],
    });
    const store = TestBed.inject(MockStore);
    dispatched = [];
    jest.spyOn(store, 'dispatch').mockImplementation((action: Action) => {
      dispatched.push(action);
    });
    app = TestBed.runInInjectionContext(() => new AppComponent());
    app.ngOnInit();
    app.started = true;
  });

  afterEach(() => {
    app.ngOnDestroy();
    jest.useRealTimers();
  });

  const tap = (code: string, init: KeyboardEventInit = {}) => {
    const key = code.replace(/^Key/, '').toLowerCase();
    app.onKeyDown(new KeyboardEvent('keydown', { code, key, ...init }));
    app.onKeyUp(new KeyboardEvent('keyup', { code, key }));
  };
  const sentThrottles = () =>
    dispatched
      .filter((a): a is ReturnType<typeof SimulationActions.controlsChanged> => a.type === SimulationActions.controlsChanged.type)
      .map((a) => a.controls.throttle);

  it('V from neutral gives half astern, then full astern; R brings the lever back up to full ahead', () => {
    const lever: number[] = [];
    for (const code of ['KeyV', 'KeyV', 'KeyV', 'KeyR', 'KeyR', 'KeyR', 'KeyR', 'KeyR']) {
      tap(code);
      lever.push(app.controls.throttle ?? 0);
    }
    expect(lever).toEqual([-0.5, -1, -1, -0.5, 0, 0.5, 1, 1]);
    // Every new notch goes to the server at once.
    expect(sentThrottles()).toEqual([-0.5, -1, -0.5, 0, 0.5, 1]);
  });

  it('a held key moves the lever one notch only', () => {
    tap('KeyV');
    tap('KeyV', { repeat: true });
    tap('KeyV', { repeat: true });
    expect(app.controls.throttle).toBe(-0.5);
  });

  it('P does not start an outboard that is not lowered into the water', () => {
    tap('KeyP');
    expect(app.controls.engineOn).toBeFalsy();
  });

  it('astern the deck explains the reversed rudder once the boat makes sternway', () => {
    app.controls = { ...app.controls, anchored: false, engineDown: true, engineOn: true };
    tap('KeyV');
    expect(app.vesselHint).toContain('najpierw hamuje');
    app.playerReversing = true;
    expect(app.vesselHint).toContain('D kieruje rufę w prawo, A w lewo');
    tap('KeyR');
    expect(app.vesselHint).toBe('Silnik pracuje na luzie — R: naprzód, V: wsteczny.');
  });
});

/** The new vessels at the helm: the motor yacht's lever stays where it is put; inboards start with P alone. */
describe('AppComponent: motor yacht lever and inboard engines', () => {
  const ME = 'user-1';
  let app: AppComponent;

  const start = (vessel: string) => {
    jest.useFakeTimers();
    const state = {
      ...simulationReducer(undefined, { type: '@@init' }),
      playerBoatId: ME,
      boats: [{ boatId: ME, x: 5, y: 5, heading: 0, speed: 0, rudder: 0, sailTrim: 0, vessel }],
    };
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({ initialState: { [simulationFeatureKey]: state } }),
        { provide: AuthService, useValue: { refresh: () => throwError(() => new Error('no session')), token: null } },
        { provide: PublicStatsService, useValue: { stats$: of(null), refresh: () => undefined } },
        { provide: SimulationWsService, useValue: { status$: () => NEVER, isOpen: false } },
      ],
    });
    jest.spyOn(TestBed.inject(MockStore), 'dispatch').mockImplementation(() => undefined);
    app = TestBed.runInInjectionContext(() => new AppComponent());
    app.ngOnInit();
    app.started = true;
  };

  afterEach(() => {
    app.ngOnDestroy();
    jest.useRealTimers();
  });

  const key = (type: 'keydown' | 'keyup', code: string) => {
    const k = code.replace(/^Key/, '').toLowerCase();
    if (type === 'keydown') {
      app.onKeyDown(new KeyboardEvent(type, { code, key: k }));
    } else {
      app.onKeyUp(new KeyboardEvent(type, { code, key: k }));
    }
  };

  it('motor yacht: W pushes the lever ahead and it stays there; X brings it to neutral, S pulls it astern', () => {
    start('motoryacht');
    expect(app.vessel.id).toBe('motoryacht');
    key('keydown', 'KeyW');
    jest.advanceTimersByTime(1000);
    key('keyup', 'KeyW');
    const lever = app.controls.throttle ?? 0;
    expect(lever).toBeGreaterThan(0.4);
    expect(app.controls.anchored).toBe(false);
    jest.advanceTimersByTime(1000);
    expect(app.controls.throttle).toBeCloseTo(lever, 9);
    key('keydown', 'KeyX');
    key('keyup', 'KeyX');
    expect(app.controls.throttle).toBe(0);
    key('keydown', 'KeyS');
    jest.advanceTimersByTime(1000);
    key('keyup', 'KeyS');
    expect(app.controls.throttle).toBeLessThan(-0.4);
    expect(app.controls.sailTrim).toBe(0);
  });

  it('cruising cat: P starts the inboards without lowering anything, R/V move the lever', () => {
    start('luxcat');
    for (const code of ['KeyO', 'KeyP', 'KeyR']) {
      key('keydown', code);
      key('keyup', code);
    }
    expect(app.controls.engineDown).toBeFalsy();
    expect(app.controls.engineOn).toBe(true);
    expect(app.controls.throttle).toBe(0.5);
  });
});

/** The pump key: P on every craft that pumps (Space too on the windfoil and the wingfoil), in rhythm. */
describe('AppComponent: the pump key', () => {
  const ME = 'user-1';
  let app: AppComponent;
  type Inside = {
    pumpUntil: number;
    pumpTracker: { strokes: number };
    pressed: Set<string>;
    controls: HelmControlState;
    withPumpKey(c: HelmControlState): HelmControlState;
  };
  const inside = () => app as unknown as Inside;

  const start = (vessel: string) => {
    jest.useFakeTimers();
    const state = {
      ...simulationReducer(undefined, { type: '@@init' }),
      playerBoatId: ME,
      boats: [{ boatId: ME, x: 5, y: 5, heading: 0, speed: 0.3, rudder: 0, sailTrim: 0, vessel }],
    };
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({ initialState: { [simulationFeatureKey]: state } }),
        { provide: AuthService, useValue: { refresh: () => throwError(() => new Error('no session')), token: null } },
        { provide: PublicStatsService, useValue: { stats$: of(null), refresh: () => undefined } },
        { provide: SimulationWsService, useValue: { status$: () => NEVER, isOpen: false } },
      ],
    });
    jest.spyOn(TestBed.inject(MockStore), 'dispatch').mockImplementation(() => undefined);
    app = TestBed.runInInjectionContext(() => new AppComponent());
    app.ngOnInit();
    app.started = true;
  };

  afterEach(() => {
    app.ngOnDestroy();
    jest.useRealTimers();
  });

  const down = (code: string, init: KeyboardEventInit = {}) =>
    app.onKeyDown(new KeyboardEvent('keydown', { code, key: code === 'Space' ? ' ' : code.replace(/^Key/, '').toLowerCase(), ...init }));
  const up = (code: string) => app.onKeyUp(new KeyboardEvent('keyup', { code, key: code.replace(/^Key/, '').toLowerCase() }));
  const pump = (init: KeyboardEventInit = {}) => down('KeyP', init);
  const lift = () => inside().withPumpKey(inside().controls).lift ?? 0;

  it('Moth: P is a stroke once per press, sent as the lift for a tap, timed on the deck; Shift no longer pumps', () => {
    start('moth');
    // The main up: pumping it helps before the take-off, so the deck shows the metronome.
    inside().controls = { ...inside().controls, main: { ...inside().controls.main, deploy: 1 } };
    pump();
    expect(app.pumpDeck).toEqual({ rhythm: { beat: 1, band: 0.25 }, key: 'P', strokes: 1, verdict: 'start' });
    expect(lift()).toBe(1);
    pump({ repeat: true });
    expect(app.pumpDeck!.strokes).toBe(1);
    // Shift (tapped in rhythm it sets off the system's sticky keys) is no stroke; Shift+G still reefs.
    down('ShiftLeft', { key: 'Shift' });
    expect(app.pumpDeck!.strokes).toBe(1);
    down('KeyG', { shiftKey: true });
    expect(inside().pressed.has('g') && inside().pressed.has('shift')).toBe(true);
    up('KeyG');
    up('KeyP');
    jest.advanceTimersByTime(300);
    expect(lift()).toBe(0);
    jest.advanceTimersByTime(700); // one beat after the first stroke
    pump();
    expect(app.pumpDeck).toEqual({ rhythm: { beat: 1, band: 0.25 }, key: 'P', strokes: 2, verdict: 'ideal' });
    up('KeyP');
    jest.advanceTimersByTime(300);
    pump();
    expect(app.pumpDeck!.verdict).toBe('fast');
  });

  it('the Ultim is far too big: P is no stroke there (it starts her engine instead)', () => {
    start('foiltri');
    pump();
    expect(inside().pumpUntil).toBe(0);
    expect(lift()).toBe(0);
    expect(app.pumpDeck).toBeNull();
  });

  it('windfoil: Space pumps as well; kitefoil: Space stays the jump and P pumps the board', () => {
    start('windfoil');
    down('Space');
    expect(inside().pumpTracker.strokes).toBe(1); // timed on the deck
    expect(inside().pumpUntil).toBe(0); // and sent as the jump key, as before
    pump();
    expect(inside().pumpTracker.strokes).toBe(2);
    expect(lift()).toBe(1);
    app.ngOnDestroy();
    TestBed.resetTestingModule();
    start('kitefoil');
    down('Space');
    expect(inside().pumpTracker.strokes).toBe(0); // the jump
    pump();
    expect(inside().pumpTracker.strokes).toBe(1);
    expect(lift()).toBe(1);
    expect(inside().pumpUntil).toBeGreaterThan(0);
  });

  it('says so when the window loses the keyboard focus, and forgets the held keys', () => {
    start('moth');
    down('KeyW');
    expect(inside().pressed.has('w')).toBe(true);
    window.dispatchEvent(new Event('blur'));
    app.onBlur(); // the listener is the component's (HostListener): call it as Angular would
    expect(app.pageFocused).toBe(false);
    expect(inside().pressed.size).toBe(0);
    app.onFocus();
    expect(app.pageFocused).toBe(true);
  });
});
