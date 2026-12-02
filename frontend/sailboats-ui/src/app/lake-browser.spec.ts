import { AsyncPipe, CommonModule } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { Store, provideStore } from '@ngrx/store';
import { NEVER, of, throwError } from 'rxjs';
import { AppComponent } from './app.component';
import { AuthService } from './core/services/auth.service';
import { PublicStatsService } from './core/services/public-stats.service';
import { SimulationWsService } from './core/services/simulation-ws.service';
import { LAKE_SIZE_COLUMNS } from './store/simulation/lake-sizes';
import { SimulationActions } from './store/simulation/simulation.actions';
import { LakeSize, LakeSummary } from './store/simulation/simulation.models';
import { simulationFeatureKey, simulationReducer } from './store/simulation/simulation.reducer';

// The 3D view (three.js ES modules) is not part of this test: its element is stubbed below.
jest.mock('./features/simulation/components/scene-3d/scene-3d.component', () => ({ Scene3dComponent: class {} }));

const ALL_SIZES: LakeSize[] = ['SMALL', 'MEDIUM', 'LARGE', 'MEGA', 'GIGA'];

describe('lake sizes', () => {
  it('has one column per size, smallest first, each with a label and a hint', () => {
    expect(LAKE_SIZE_COLUMNS.map((c) => c.size)).toEqual(ALL_SIZES);
    expect(new Set(LAKE_SIZE_COLUMNS.map((c) => c.label)).size).toBe(ALL_SIZES.length);
    for (const c of LAKE_SIZE_COLUMNS) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.hint.length).toBeGreaterThan(0);
    }
  });
});

// The real lake browser (AppComponent's template) with the game views stubbed out.
describe('lake browser', () => {
  const lake = (id: string, size: LakeSize, capacity: number): LakeSummary => ({
    id,
    name: `Akwen ${id}`,
    size,
    boats: 1,
    capacity,
    bots: true,
  });

  beforeEach(async () => {
    TestBed.overrideComponent(AppComponent, {
      set: { imports: [CommonModule, AsyncPipe, FormsModule], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideStore({ [simulationFeatureKey]: simulationReducer }),
        {
          provide: AuthService,
          useValue: { refresh: () => throwError(() => new Error('no session')), token: null, logout: () => of(undefined) },
        },
        { provide: PublicStatsService, useValue: { stats$: NEVER, refresh: () => undefined } },
        { provide: SimulationWsService, useValue: { status$: () => NEVER, isOpen: false, disconnect: () => undefined } },
      ],
    }).compileComponents();
  });

  it('lists all five sizes with their lakes and creates a giga lake', () => {
    const store = TestBed.inject(Store);
    store.dispatch(
      SimulationActions.snapshotReceived({
        snapshot: {
          serverTime: 1,
          windDirection: 90,
          windStrength: 5,
          boats: [],
          lakes: [lake('s', 'SMALL', 5), lake('m', 'MEDIUM', 15), lake('l', 'LARGE', 30), lake('mg', 'MEGA', 40), lake('g', 'GIGA', 60)],
        },
      }),
    );
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    app.showLakeBrowser = true;
    fixture.detectChanges();

    const cols = Array.from(fixture.nativeElement.querySelectorAll('.browser-col')) as HTMLElement[];
    expect(cols.map((c) => c.querySelector('h3')?.textContent?.trim())).toEqual(['Małe', 'Średnie', 'Duże', 'Mega', 'Giga']);
    expect(cols[3].textContent).toContain('Akwen mg');
    expect(cols[3].textContent).toContain('1/40');
    expect(cols[4].textContent).toContain('Akwen g');
    expect(cols[4].textContent).toContain('1/60');
    expect(cols[4].querySelector('h3')?.getAttribute('title')).toContain('12,6');

    // "+ Nowy" under Giga opens the create panel for a giga lake.
    (cols[4].querySelector('.new-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
    const panel = fixture.nativeElement.querySelector('.browser-card.create') as HTMLElement;
    expect(panel.querySelector('h2')?.textContent).toContain('Giga');
    expect(panel.textContent).toContain('archipelag');
    const dispatch = jest.spyOn(store, 'dispatch');
    app.createLake();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: SimulationActions.createLake.type, size: 'GIGA' }));
    fixture.destroy();
  });

  it('chooses the season of a new lake (summer by default) and marks winter lakes in the list', () => {
    const store = TestBed.inject(Store);
    store.dispatch(
      SimulationActions.snapshotReceived({
        snapshot: {
          serverTime: 1,
          windDirection: 90,
          windStrength: 5,
          boats: [],
          lakes: [lake('s', 'SMALL', 5), { ...lake('w', 'SMALL', 5), name: 'Mroźny', season: 'winter' }],
        },
      }),
    );
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    app.showLakeBrowser = true;
    fixture.detectChanges();
    const items = Array.from(fixture.nativeElement.querySelectorAll('.lake-list li')) as HTMLElement[];
    const winter = items.find((li) => li.textContent?.includes('Mroźny')) as HTMLElement;
    expect(winter.classList).toContain('winter');
    expect(winter.textContent).toContain('❄️ zima');
    expect(items.find((li) => li.textContent?.includes('Akwen s'))?.textContent).not.toContain('zima');

    app.openCreatePanel('SMALL');
    fixture.detectChanges();
    const seasons = Array.from(fixture.nativeElement.querySelectorAll('.create-season button')) as HTMLButtonElement[];
    expect(seasons.map((b) => b.textContent?.trim())).toEqual(['☀️ Lato', '❄️ Zima']);
    expect(seasons[0].classList).toContain('active');
    const dispatch = jest.spyOn(store, 'dispatch');
    const lastCreate = () =>
      dispatch.mock.calls
        .map((c) => c[0] as { type: string })
        .filter((a) => a.type === SimulationActions.createLake.type)
        .pop();
    app.createLake();
    expect(lastCreate()).toEqual(expect.objectContaining({ season: 'summer' }));

    app.openLakeBrowser();
    app.openCreatePanel('SMALL');
    app.createWeatherMode = 'fixed';
    app.createWeatherRegime = 'thunderstorm';
    fixture.detectChanges();
    (Array.from(fixture.nativeElement.querySelectorAll('.create-season button')) as HTMLButtonElement[])[1].click();
    fixture.detectChanges();
    const panel = fixture.nativeElement.querySelector('.browser-card.create') as HTMLElement;
    expect(panel.textContent).toContain('Zamarznięte jezioro');
    // No thunderstorms to fix in winter: heavy snow showers instead.
    expect(app.createWeatherRegime).toBe('showers');
    expect(app.weatherRegimeOptions.map((o) => o.value)).not.toContain('thunderstorm');
    expect(panel.textContent).toContain('Przelotny śnieg');
    app.createLake();
    expect(lastCreate()).toEqual(expect.objectContaining({ season: 'winter', weather: { mode: 'fixed', regime: 'showers' } }));
    fixture.destroy();
  });

  it('just in: picks the lake, then the craft of its season, and only then launches the boat', () => {
    const store = TestBed.inject(Store);
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    store.dispatch(
      SimulationActions.snapshotReceived({
        snapshot: {
          serverTime: 1,
          windDirection: 0,
          windStrength: 0,
          boats: [],
          lobby: true,
          lakes: [lake('s', 'SMALL', 5), { ...lake('w', 'SMALL', 5), name: 'Mroźny', season: 'winter' }],
        },
      }),
    );
    fixture.detectChanges();
    expect(app.onboarding).toBe('lake');
    expect(app.showLakeBrowser).toBe(true);
    // The lake has to be chosen: the browser stays.
    app.closeLakeBrowser();
    expect(app.showLakeBrowser).toBe(true);
    const dispatch = jest.spyOn(store, 'dispatch');
    // Step 1: the frozen lake. Nothing is sent yet; the picker offers the ice craft.
    app.joinLake('w');
    fixture.detectChanges();
    expect(dispatch).not.toHaveBeenCalled();
    expect(app.onboarding).toBe('vessel');
    expect(app.showVesselPicker).toBe(true);
    expect(app.vesselOptions.every((v) => v.ice)).toBe(true);
    // Back to the lakes and on to a summer lake instead.
    app.closeVesselPicker();
    expect(app.onboarding).toBe('lake');
    app.joinLake('s');
    expect(app.vesselOptions.some((v) => v.id === 'omega')).toBe(true);
    // Step 2: the craft first (remembered by the server), then the lake - the boat is launched with it.
    app.chooseVessel('omega');
    const types = dispatch.mock.calls.map((c) => (c[0] as { type: string }).type);
    expect(types.indexOf(SimulationActions.chooseVessel.type)).toBeGreaterThanOrEqual(0);
    expect(types.indexOf(SimulationActions.chooseVessel.type)).toBeLessThan(types.indexOf(SimulationActions.joinLake.type));
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: SimulationActions.joinLake.type, lakeId: 's' }));
    expect(app.onboarding).toBeNull();
    expect(app.showVesselPicker).toBe(false);
    // Out on the water: every card offers "Tutaj" (in place) and "W porcie".
    dispatch.mockClear();
    app.openVesselPicker();
    fixture.detectChanges();
    const cards = Array.from(fixture.nativeElement.querySelectorAll('.vessel-option')) as HTMLElement[];
    const current = cards.find((c) => c.classList.contains('current'))!;
    const other = cards.find((c) => !c.classList.contains('current'))!;
    const labels = (c: HTMLElement) => (Array.from(c.querySelectorAll('.vo-go')) as HTMLButtonElement[]).map((b) => b.textContent?.trim());
    expect(labels(other)).toEqual(['Tutaj', 'W porcie']);
    expect(labels(current)).toEqual(['Tutaj', 'Do portu']);
    expect((current.querySelector('.vo-go') as HTMLButtonElement).disabled).toBe(true); // already that craft
    app.chooseVessel('omega', true);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: SimulationActions.chooseVessel.type, vessel: 'omega', here: true }));
    dispatch.mockClear();
    app.chooseVessel(app.playerVessel, true); // the same craft in place: nothing to do
    expect(dispatch).not.toHaveBeenCalled();
    app.chooseVessel(app.playerVessel, false); // the same craft from the harbour button: back to port
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: SimulationActions.chooseVessel.type, vessel: app.playerVessel, here: false }),
    );
    fixture.destroy();
  });

  it('steers the launched boat with the keyboard right after the onboarding, without a reload', () => {
    jest.useFakeTimers();
    try {
      const store = TestBed.inject(Store);
      const fixture = TestBed.createComponent(AppComponent);
      const app = fixture.componentInstance;
      fixture.detectChanges();
      app.started = true; // logged in
      store.dispatch(
        SimulationActions.snapshotReceived({
          snapshot: { serverTime: 1, windDirection: 0, windStrength: 0, boats: [], lobby: true, lakes: [lake('s', 'SMALL', 5)] },
        }),
      );
      fixture.detectChanges();
      app.joinLake('s');
      fixture.detectChanges();
      app.chooseVessel('omega');
      fixture.detectChanges();
      // The server launches the boat: ordinary frames with our boat in them.
      for (let t = 0; t < 3; t++) {
        store.dispatch(
          SimulationActions.snapshotReceived({
            snapshot: {
              serverTime: 2 + t,
              windDirection: 90,
              windStrength: 2,
              yourBoatId: 'me',
              boats: [{ boatId: 'me', x: 5, y: 5, heading: 0, speed: 0.5, rudder: 0, sailTrim: 0, anchored: false, vessel: 'omega' }],
            },
          }),
        );
        fixture.detectChanges();
        jest.advanceTimersByTime(50);
      }
      expect(app.keyboardEnabled).toBe(true);
      // The game took the keyboard when the picker closed (not left where the pickers had it)...
      const area = fixture.nativeElement.querySelector('section.content') as HTMLElement;
      expect(document.activeElement).toBe(area);
      // ...and takes it back on a press in the game area, which the 3D view cancels for its drag.
      area.blur();
      area.querySelector('aside')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(document.activeElement).toBe(area);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd' }));
      jest.advanceTimersByTime(400);
      expect(app.controls.rudder).toBeGreaterThan(0);
      fixture.destroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('offers only the ice craft on a frozen lake', () => {
    const store = TestBed.inject(Store);
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    const names = () => {
      app.openVesselPicker();
      fixture.detectChanges();
      const out = (Array.from(fixture.nativeElement.querySelectorAll('.vessel-option .vo-name')) as HTMLElement[]).map((e) => e.textContent?.trim());
      app.closeVesselPicker();
      fixture.detectChanges();
      return out;
    };
    expect(names()).toEqual([
      'Jacht',
      'Dwumasztowiec',
      'Omega',
      'Windsurfing',
      'Kitesurfing',
      'Skuter wodny',
      'Surfing',
      'Foilsurfing',
      'Katamaran',
      'Katamaran luksusowy',
      'Trimaran oceaniczny',
      'Luksusowa motorówka',
    ]);
    store.dispatch(
      SimulationActions.snapshotReceived({
        snapshot: {
          serverTime: 2,
          windDirection: 90,
          windStrength: 5,
          season: 'winter',
          yourBoatId: 'user-1',
          boats: [{ boatId: 'user-1', x: 5, y: 5, heading: 0, speed: 0, rudder: 0, sailTrim: 0, vessel: 'iceboat_duo' }],
        },
      }),
    );
    fixture.detectChanges();
    expect(app.winter).toBe(true);
    expect(names()).toEqual(['Bojer DN', 'Bojer dwuosobowy', 'Bojer klasyczny', 'Windsurfing na łyżwach', 'Kite na łyżwach']);
    expect(app.vessel.iceboat).toBe(true);
    // Back on open water (no season in the frame = summer): the summer craft again.
    store.dispatch(SimulationActions.snapshotReceived({ snapshot: { serverTime: 3, windDirection: 90, windStrength: 5, boats: [] } }));
    fixture.detectChanges();
    expect(names()).toContain('Jacht');
    fixture.destroy();
  });
});
