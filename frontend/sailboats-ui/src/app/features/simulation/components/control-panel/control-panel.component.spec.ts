import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoatState, HelmControlState } from '../../../../store/simulation/simulation.models';
import { BoardDeckInfo, EMPTY_BOARD_INFO, KITE_RIDE_ELEVATION, kiteParkingEdge, kiteWindowXY } from '../../helm/board-helm';
import { foilDeckInfo } from '../../helm/foil-helm';
import { PumpDeck } from '../../helm/pump-rhythm';
import { VESSELS } from '../../vessels/vessel-catalog';
import { throttleText } from '../../helm/jetski-helm';
import { ControlPanelComponent, PointOfSailLabel, SailStateLabel } from './control-panel.component';

const FOLD_KEY = 'sailboats.deckFolded';

function controls(extra: Partial<HelmControlState> = {}): HelmControlState {
  return {
    rudder: 0,
    sailTrim: 0.6,
    jib: { deploy: 1, sheet: 0.5, side: 1 },
    main: { deploy: 1, sheet: 0.55, side: 0 },
    anchored: false,
    ...extra,
  };
}

function deck(inputs: Partial<ControlPanelComponent> = {}): ComponentFixture<ControlPanelComponent> {
  const fixture = TestBed.createComponent(ControlPanelComponent);
  Object.assign(fixture.componentInstance, { controls: controls(), ...inputs });
  fixture.detectChanges();
  return fixture;
}

function root(fixture: ComponentFixture<ControlPanelComponent>): HTMLElement {
  return fixture.nativeElement as HTMLElement;
}

/** Card titles in display order (the small "· lewa burta" suffix is dropped). */
function cardTitles(fixture: ComponentFixture<ControlPanelComponent>): string[] {
  return Array.from(root(fixture).querySelectorAll('.card .ct')).map((el) => (el.firstChild?.textContent ?? '').trim());
}

function text(fixture: ComponentFixture<ControlPanelComponent>, selector: string): string {
  return (root(fixture).querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const KEELBOAT: Partial<ControlPanelComponent> = {
  vesselName: 'Jacht',
  hasJib: true,
  armed: true,
  engine: true,
  mainState: 'trim',
  jibState: 'trim',
  mainThrust: 0.9,
  jibThrust: 0.8,
  pointOfSail: 'beam',
  boatSpeed: 5.4,
  windStrength: 14,
  windDirection: 90,
};

const BOARD: Partial<ControlPanelComponent> = { hasJib: false, armed: false, engine: false, capsizeDeg: 50, pointOfSail: 'beam' };

function kiteInfo(extra: Partial<BoardDeckInfo> = {}): BoardDeckInfo {
  return { ...EMPTY_BOARD_INFO, kiteUp: true, rigDown: false, kiteAngle: -35, kiteElevation: 40, kiteHeading: 20, kitePower: 1, ...extra };
}

describe('ControlPanelComponent', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [ControlPanelComponent] });
  });

  describe('essentials', () => {
    it('shows speed, wind, heel, course and hull in one block', () => {
      const fixture = deck({ ...KEELBOAT, heel: -12, health: 64 });
      const labels = Array.from(root(fixture).querySelectorAll('.ess .lbl')).map((el) => el.textContent?.trim());
      expect(labels).toEqual(['Prędkość', 'Wiatr', 'Przechył', 'Kurs wzgl. wiatru', 'Kadłub']);
      expect(text(fixture, '.ess')).toContain('5.4kn');
      expect(text(fixture, '.ess')).toContain('14kn');
      expect(text(fixture, '.ess')).toContain('12°L');
      expect(text(fixture, '.course .txt')).toBe('PÓŁWIATR');
      expect(text(fixture, '.hull .num')).toBe('64%');
      const arrow = root(fixture).querySelector('.wind-arrow') as HTMLElement;
      expect(arrow.style.transform).toBe('rotate(0deg)'); // wind blowing down the screen
    });

    it('names every point of sail and sail state', () => {
      const courses: Record<PointOfSailLabel, string> = {
        irons: 'W LINII WIATRU',
        closehaul: 'OSTRY BAJDEWIND',
        close: 'BAJDEWIND',
        beam: 'PÓŁWIATR',
        broad: 'BAKSZTAG',
        deeprun: 'PEŁNY BAKSZTAG',
        run: 'FORDEWIND',
      };
      const fixture = deck(KEELBOAT);
      for (const [course, label] of Object.entries(courses)) {
        fixture.componentInstance.pointOfSail = course as PointOfSailLabel;
        fixture.detectChanges();
        expect(text(fixture, '.course .txt')).toBe(label);
        expect(root(fixture).querySelector('.course')?.classList.contains('warn')).toBe(course === 'irons');
      }
      const states: Record<SailStateLabel, string> = { down: 'ZWINIĘTY', luff: 'ŁOPOCZE', trim: 'CIĄGNIE', stall: 'PRZEBRANA', back: 'KONTRA' };
      for (const [state, label] of Object.entries(states)) {
        fixture.componentInstance.mainState = state as SailStateLabel;
        fixture.componentInstance.jibState = state as SailStateLabel;
        fixture.detectChanges();
        const badges = Array.from(root(fixture).querySelectorAll('.sail .badge')).map((el) => el.textContent?.trim());
        expect(badges).toEqual([label, label]);
      }
    });

    it('raises a heel warning chip only when the hull is hard pressed', () => {
      const fixture = deck({ ...KEELBOAT, heel: 10 });
      expect(root(fixture).querySelector('.heel-chip')).toBeNull();
      fixture.componentInstance.heel = 30;
      fixture.detectChanges();
      expect(text(fixture, '.heel-chip')).toContain('MOCNY PRZECHYŁ');
      fixture.componentInstance.heel = -48;
      fixture.detectChanges();
      // The chip stays short; the full wording is the tooltip and the line under the rudder.
      expect(text(fixture, '.heel-chip')).toBe('⚠ BURTA W WODZIE');
      expect(root(fixture).querySelector('.heel-chip')?.getAttribute('title')).toBe('BURTA W WODZIE — OSTRZY');
      expect(root(fixture).querySelector('.heel-chip')?.classList.contains('red')).toBe(true);
      expect(text(fixture, '.steer .hint')).toBe('Burta w wodzie — jacht sam ostrzy');
      // A board rider always leans against the rig: only the catapult angle warns.
      const board = deck({ ...BOARD, board: 'windsurf', heel: 30 });
      expect(root(board).querySelector('.heel-chip')).toBeNull();
      board.componentInstance.heel = 52;
      board.detectChanges();
      expect(text(board, '.heel-chip')).toContain('WYWROTKA!');
    });

    it('shows the status chips, planing included', () => {
      const fixture = deck({
        ...KEELBOAT,
        autoTrim: true,
        planing: true,
        repairing: true,
        controls: controls({ anchored: true, engineDown: true, engineOn: true, throttle: 1 }),
      });
      const chips = Array.from(root(fixture).querySelectorAll('.chip')).map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
      expect(chips.some((c) => c.includes('AUTO-TRYM'))).toBe(true);
      expect(chips.some((c) => c.includes('KOTWICA'))).toBe(true);
      expect(chips.some((c) => c.includes('SILNIK CAŁA'))).toBe(true);
      expect(chips).toContain('ŚLIZG');
      expect(chips.some((c) => c.includes('NAPRAWA W PORCIE'))).toBe(true);
    });
  });

  describe('per-vessel cards', () => {
    it('keelboat: rudder, both sails, outboard and guns', () => {
      const fixture = deck({ ...KEELBOAT, armedSide: 'port', cannonCharge: 0.4, cannonCooldown: 0.5, controls: controls({ engineDown: true, engineOn: true, throttle: 1 }) });
      expect(cardTitles(fixture)).toEqual(['Ster', 'Grot', 'Fok', 'Silnik', 'Działa']);
      const meters = Array.from(root(fixture).querySelectorAll('.m .ml')).map((el) => el.textContent?.trim());
      expect(meters).toEqual(['Rozwinięcie', 'Talia', 'Napęd', 'Rozwinięcie', 'Szot P', 'Napęd', 'Gaz', 'Ładowanie', 'Przeładunek']);
      // The long throttle label has a full-width row of its own.
      const gas = root(fixture).querySelector('.engine .m') as HTMLElement;
      expect(gas.classList.contains('full')).toBe(true);
      expect(gas.querySelector('em')?.textContent).toBe('CAŁA NAPRZÓD');
      expect(text(fixture, '.cannons .ct')).toBe('Działa · lewa burta');
      expect(text(fixture, '.cannons .badge')).toBe('ŁADOWANIE');
      expect(text(fixture, '.cannons .ms')).toContain('czekaj');
      expect(root(fixture).querySelector('.scooter')).toBeNull();
    });

    it('keelboat astern: the outboard gauge in red, WSTECZ on the chip, the rudder working the other way round', () => {
      const engineOn = { engineDown: true, engineOn: true };
      const fixture = deck({ ...KEELBOAT, astern: true, controls: controls({ ...engineOn, throttle: -1, rudder: 0.5 }) });
      const gas = () => root(fixture).querySelector('.engine .m') as HTMLElement;
      const fill = () => gas().querySelector('.fill') as HTMLElement;
      const chips = () => Array.from(root(fixture).querySelectorAll('.chip')).map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
      expect(gas().querySelector('em')?.textContent).toBe('CAŁA WSTECZ');
      expect(fill().classList.contains('back')).toBe(true);
      expect(fill().style.width).toBe('100%');
      expect(chips().some((c) => c.includes('SILNIK WSTECZ'))).toBe(true);
      expect(text(fixture, '.engine .hint')).toBe('R/V gaz: naprzód / wstecz · P: zgaś · O: podnieś');
      // Making sternway: the stern goes where the rudder points, and the deck says so.
      expect(text(fixture, '.steer .hint')).toBe('Wstecz: rufa w prawo');
      expect(root(fixture).querySelector('.steer .hint')?.classList.contains('keep')).toBe(true);
      expect(text(fixture, '.ess .lbl')).toBe('Prędkość wstecz');

      fixture.componentInstance.controls = controls({ ...engineOn, throttle: -0.5, rudder: -0.5 });
      fixture.detectChanges();
      expect(gas().querySelector('em')?.textContent).toBe('PÓŁ WSTECZ');
      expect(fill().style.width).toBe('50%');
      expect(text(fixture, '.steer .hint')).toBe('Wstecz: rufa w lewo');

      // Ahead again: the usual gauge, wording and rudder.
      fixture.componentInstance.astern = false;
      fixture.componentInstance.controls = controls({ ...engineOn, throttle: 0.5, rudder: 0.5 });
      fixture.detectChanges();
      expect(gas().querySelector('em')?.textContent).toBe('PÓŁ NAPRZÓD');
      expect(fill().classList.contains('back')).toBe(false);
      expect(fill().style.width).toBe('50%');
      expect(chips().some((c) => c.includes('SILNIK PÓŁ'))).toBe(true);
      expect(text(fixture, '.steer .hint')).toBe('Skręt w prawo');
      expect(text(fixture, '.ess .lbl')).toBe('Prędkość');

      // Stopped, the lever astern shows no gauge.
      fixture.componentInstance.controls = controls({ engineDown: true, engineOn: false, throttle: -1 });
      fixture.detectChanges();
      expect(fill().style.width).toBe('0%');
      expect(fill().classList.contains('back')).toBe(false);
    });

    it('fills each meter to its value and says it in text', () => {
      const fixture = deck({ ...KEELBOAT, mainThrust: 0.92, controls: controls({ main: { deploy: 0.75, sheet: 0.55, side: 0 } }) });
      const sail = root(fixture).querySelector('.sail') as HTMLElement;
      const fills = Array.from(sail.querySelectorAll('.fill')) as HTMLElement[];
      expect(fills.map((f) => f.style.width)).toEqual(['75%', '55.00000000000001%', '92%']);
      expect(Array.from(sail.querySelectorAll('em')).map((e) => e.textContent)).toEqual(['75%', '55%', '92%']);
      const bar = sail.querySelector('.bar') as HTMLElement;
      expect(bar.getAttribute('role')).toBe('meter');
      expect(bar.getAttribute('aria-label')).toBe('Grot: Rozwinięcie');
      expect(bar.getAttribute('aria-valuenow')).toBe('75');
      expect(bar.getAttribute('aria-valuetext')).toBe('75%');
      // The jib's meters say whose they are, too.
      const jib = root(fixture).querySelectorAll('.sail')[1] as HTMLElement;
      expect(Array.from(jib.querySelectorAll('.bar')).map((b) => b.getAttribute('aria-label'))).toEqual(['Fok: Rozwinięcie', 'Fok: Szot P', 'Fok: Napęd']);
    });

    it('a backed jib shows its negative drive', () => {
      const fixture = deck({ ...KEELBOAT, jibState: 'back', jibThrust: -0.3 });
      const jib = root(fixture).querySelectorAll('.sail')[1] as HTMLElement;
      const drive = jib.querySelectorAll('.m')[2] as HTMLElement;
      expect(drive.querySelector('em')?.textContent).toBe('-30%');
      expect((drive.querySelector('.fill') as HTMLElement).style.width).toBe('30%');
      expect(drive.querySelector('.fill')?.classList.contains('back')).toBe(true);
    });

    it('over-steering is flagged next to the rudder angle', () => {
      const fixture = deck({ ...KEELBOAT, rudderBraking: true, controls: controls({ rudder: 0.9 }) });
      expect(text(fixture, '.steer .meta')).toBe('54° P · hamuje');
      expect(text(fixture, '.steer .hint')).toBe('Za duży kąt — ster hamuje');
    });

    it('windsurf: board, rig with rake, jumps - no sails, jib, engine or guns', () => {
      const fixture = deck({
        ...BOARD,
        board: 'windsurf',
        vesselName: 'Windsurfing',
        mainState: 'trim',
        mainThrust: 0.7,
        controls: controls({ rake: 0.5 }),
        boardInfo: { ...EMPTY_BOARD_INFO, rigDown: false, ramp: 0.6, lastJumpHeight: 1.4, lastJumpAir: 0.9, bestJump: 2.1 },
      });
      expect(cardTitles(fixture)).toEqual(['Deska', 'Pędnik', 'Skoki']);
      expect(text(fixture, '.rig .badge')).toBe('CIĄGNIE');
      expect(text(fixture, '.rig .hint')).toContain('Maszt na rufę');
      const rake = root(fixture).querySelector('.rake .tfill') as HTMLElement;
      expect(rake.style.left).toBe('50%');
      expect(rake.style.width).toBe('25%');
      expect(text(fixture, '.jump')).toContain('rekord 2.1 m');
      expect(text(fixture, '.jump .last .ml')).toBe('Ostatni skok');
      expect(text(fixture, '.jump .last strong')).toBe('1.4 m · 0.9 s lotu');
      expect(text(fixture, '.jump .ms')).toContain('Fala');
    });

    it('foil: the pump metronome on the foil card while pumping helps; the kitefoil keeps its jumps', () => {
      const still = { boatId: 'b', x: 0, y: 0, heading: 0, speed: 0.3, rudder: 0, sailTrim: 0 } as BoatState;
      const pump: PumpDeck = { rhythm: VESSELS.wingfoil.pump!, key: 'Shift', strokes: 2, verdict: 'bitFast' };
      const fixture = deck({
        ...BOARD,
        board: 'wing',
        foil: foilDeckInfo(VESSELS.wingfoil, still),
        pump,
        boardInfo: { ...EMPTY_BOARD_INFO, rigDown: false },
      });
      expect(text(fixture, '.foil app-pump-beat .cue')).toBe('Shift co 0,6 s');
      expect(text(fixture, '.foil .verdict')).toBe('trochę za szybko');
      expect(text(fixture, '.foil .hint')).toContain('Pompuj w rytm wskaźnika (Shift, co 0,6 s)');
      expect(cardTitles(fixture)).not.toContain('Skoki'); // Space pumps the wing too
      fixture.componentInstance.pump = null;
      fixture.detectChanges();
      expect(root(fixture).querySelector('app-pump-beat')).toBeNull();
      const kite = deck({ ...BOARD, board: 'kite', foil: foilDeckInfo(VESSELS.kitefoil, still), boardInfo: kiteInfo() });
      expect(cardTitles(kite)).toContain('Skoki');
    });

    it('a board in the water or on foot says so', () => {
      const fixture = deck({ ...BOARD, board: 'windsurf', boardInfo: { ...EMPTY_BOARD_INFO, rigDown: true } });
      expect(text(fixture, '.chips')).toContain('PĘDNIK W WODZIE');
      expect(text(fixture, '.rig .badge')).toBe('W WODZIE');
      fixture.componentInstance.boardInfo = { ...EMPTY_BOARD_INFO, rigDown: true, walking: true, ashore: true };
      fixture.detectChanges();
      expect(text(fixture, '.chips')).toContain('NA PLAŻY');
      expect(text(fixture, '.steer .hint')).toBe('Pieszo: A/D obrót, W/S krok');
    });

    it('kite: the wind window with the kite, its heading, the target and the bar', () => {
      const fixture = deck({
        ...BOARD,
        board: 'kite',
        capsizeDeg: 55,
        vesselName: 'Kitesurfing',
        controls: controls({ bar: 0.6, kiteSteer: -0.5, kiteAuto: true, kitePos: -0.4 }),
        boardInfo: kiteInfo({ travelSide: -1, edge: 0.5 }),
      });
      expect(cardTitles(fixture)).toEqual(['Deska', 'Latawiec', 'Skoki']);
      const svg = root(fixture).querySelector('svg.window') as SVGElement;
      expect(svg.getAttribute('aria-label')).toContain('Okno wiatrowe');
      expect(Array.from(svg.querySelectorAll('.w-lbl')).map((t) => t.textContent)).toEqual(['9', '10', '11', '12', '1', '2', '3']);
      expect(svg.querySelector('.w-travel')?.textContent).toBe('◀ jazda');
      expect(svg.querySelector('.w-target')).not.toBeNull();
      expect(svg.querySelector('.w-nose')).not.toBeNull();
      // Left of the centre line and well inside the 200 x 116 drawing.
      const dot = svg.querySelector('.w-kite') as SVGElement;
      const x = Number(dot.getAttribute('cx'));
      const y = Number(dot.getAttribute('cy'));
      expect(x).toBeGreaterThan(22);
      expect(x).toBeLessThan(100);
      expect(y).toBeGreaterThan(22);
      expect(y).toBeLessThan(100);
      expect(text(fixture, '.kite .badge')).toBe('CIĄGNIE');
      expect(root(fixture).querySelector('.tilt .end.l')?.classList.contains('on')).toBe(true);
      expect((root(fixture).querySelector('.tbar') as HTMLElement).style.transform).toBe('rotate(-7deg)');
      expect(Array.from(root(fixture).querySelectorAll('.kite .m em')).map((e) => e.textContent)).toEqual(['60%', '100%']);
      expect(text(fixture, '.jump .ms')).toContain('Krawędź');
    });

    it('kite: every clock mark stays inside the drawing, clear of a kite parked on the edge', () => {
      const fixture = deck({ ...BOARD, board: 'kite', boardInfo: kiteInfo() });
      for (const mark of fixture.componentInstance.clockMarks) {
        expect(mark.x).toBeGreaterThanOrEqual(6);
        expect(mark.x).toBeLessThanOrEqual(194);
        expect(mark.y).toBeGreaterThanOrEqual(10);
        expect(mark.y).toBeLessThanOrEqual(105);
      }
      // 10 o'clock, on the window edge: the dot (r 6.5) ends before the label's ring.
      fixture.componentInstance.boardInfo = kiteInfo({ kiteAngle: -90, kiteElevation: 30 });
      fixture.detectChanges();
      const dot = root(fixture).querySelector('.w-kite') as SVGElement;
      const fromCentre = Math.hypot(Number(dot.getAttribute('cx')) - 100, Number(dot.getAttribute('cy')) - 100);
      expect(fromCentre).toBeCloseTo(78, 0);
      expect(fromCentre + 6.5).toBeLessThan(93 - 7);
    });

    it('kite: the target ring sits where the autopilot parks it - at the edge of the turned window', () => {
      const kitePos = 0.4;
      const windowShift = -20; // riding to the right: the apparent wind turns the window left
      const fixture = deck({
        ...BOARD,
        board: 'kite',
        controls: controls({ kiteAuto: true, kitePos, bar: 0.6 }),
        boardInfo: kiteInfo({ windowShift }),
      });
      const ring = root(fixture).querySelector('.w-target') as SVGElement;
      const at = (azimuth: number, elevation: number) => {
        const p = kiteWindowXY(azimuth, elevation);
        return { x: 100 + p.x * 78, y: 100 - p.y * 78 };
      };
      const parked = at(windowShift + kiteParkingEdge(0.6), KITE_RIDE_ELEVATION); // 51.6 deg off the true downwind
      expect(Number(ring.getAttribute('cx'))).toBeCloseTo(parked.x, 3);
      expect(Number(ring.getAttribute('cy'))).toBeCloseTo(parked.y, 3);
      // The bar pulled in parks it deeper in the window.
      fixture.componentInstance.controls = controls({ kiteAuto: true, kitePos, bar: 1 });
      fixture.detectChanges();
      expect(Number(ring.getAttribute('cx'))).toBeLessThan(parked.x - 3);
      // The power zone itself turns with the whole shift.
      expect(fixture.componentInstance.powerCentreX).toBeCloseTo(100 + Math.sin((windowShift * Math.PI) / 180) * 78, 3);

      // Z (or a jump): straight up, whatever the shift.
      fixture.componentInstance.controls = controls({ kiteAuto: false, zenith: true, kitePos });
      fixture.detectChanges();
      expect(Number(ring.getAttribute('cy'))).toBeCloseTo(22, 3);
      // Steering by hand: no target to show.
      fixture.componentInstance.controls = controls({ kiteAuto: false, zenith: false, kitePos });
      fixture.detectChanges();
      expect(root(fixture).querySelector('.w-target')).toBeNull();
    });

    it('kite: the hint describes the new flight model', () => {
      const fixture = deck({ ...BOARD, board: 'kite', boardInfo: kiteInfo({ kitePower: 1, sideMatch: 1 }) });
      expect(text(fixture, '.kite .hint')).toBe('Q/E skręca latawiec: leci tam, gdzie ma nos (trzymane = pętla) · W/S moc · T autopilot');
      expect(root(fixture).querySelector('.tilt')?.getAttribute('aria-label')).toBe('Bar poziomo — latawiec leci prosto, na krawędzi okna stoi');
      fixture.componentInstance.controls = controls({ kiteSteer: 0.8 });
      fixture.detectChanges();
      expect(root(fixture).querySelector('.tilt')?.getAttribute('aria-label')).toBe('Bar: ciągniesz prawą stronę — latawiec skręca w prawo');
    });

    it('kite down: slack line, no heading tick, the relaunch hint', () => {
      const fixture = deck({ ...BOARD, board: 'kite', boardInfo: { ...EMPTY_BOARD_INFO, rigDown: true } });
      expect(text(fixture, '.kite .badge')).toBe('W WODZIE');
      expect(root(fixture).querySelector('.w-nose')).toBeNull();
      expect(root(fixture).querySelector('.w-line')?.classList.contains('slack')).toBe(true);
      expect(text(fixture, '.kite .hint')).toBe('G: postaw latawiec z wody');
      expect(text(fixture, '.chips')).toContain('LATAWIEC W WODZIE');
    });

    it('a landing verdict replaces the jump hint', () => {
      const fixture = deck({ ...BOARD, board: 'kite', boardInfo: kiteInfo({ landing: 'clean' }) });
      const verdict = root(fixture).querySelector('.jump .landing') as HTMLElement;
      expect(verdict.textContent).toBe('Czyste lądowanie!');
      expect(verdict.classList.contains('keep')).toBe(true); // survives the dense layout
      expect(root(fixture).querySelectorAll('.jump .hint').length).toBe(1);
    });

    it('jet ski: the scooter card only - no course, heel, sails, outboard or guns', () => {
      const fixture = deck({
        motor: true,
        planing: true,
        vesselName: 'Skuter wodny',
        // Even if the shell left the keelboat flags on, a jet ski shows none of it.
        hasJib: true,
        armed: true,
        engine: true,
        heel: 30,
        controls: controls({ throttle: 0.6, rudder: -0.45, anchored: true }),
      });
      expect(cardTitles(fixture)).toEqual(['Skuter']);
      expect(root(fixture).querySelector('.course')).toBeNull();
      const labels = Array.from(root(fixture).querySelectorAll('.ess .lbl')).map((el) => el.textContent?.trim());
      expect(labels).toEqual(['Prędkość', 'Wiatr', 'Kadłub']);
      expect(root(fixture).querySelector('.track.heel')).toBeNull();
      expect(root(fixture).querySelector('.heel-chip')).toBeNull();
      expect(root(fixture).querySelector('.steer')).toBeNull();
      expect(text(fixture, '.chips')).toContain('ŚLIZG');
      expect(text(fixture, '.chips')).toContain('KOTWICA');
      expect(text(fixture, '.chips')).not.toContain('SILNIK');
      expect(text(fixture, '.scooter .badge')).toBe('PÓŁ');
      expect(text(fixture, '.scooter .throttle .meta')).toBe('+60%');
      expect(text(fixture, '.scooter .bars .ml')).toBe('Kierownica');
      expect(text(fixture, '.scooter .bars .meta')).toBe('45% w lewo');
      const bars = root(fixture).querySelector('.scooter .bars .tfill') as HTMLElement;
      expect(bars.style.left).toBe('27.5%');
      expect(bars.style.width).toBe('22.5%');
      expect(text(fixture, '.scooter .hint')).toBe('W gaz · S hamulec / wsteczny · A/D kierownica (skręca tylko pod gazem) · K kotwica');
    });

    it('jet ski: the throttle gauge runs from full astern through neutral to full ahead', () => {
      const fixture = deck({ motor: true });
      // throttle, fill left, fill width, words, percentage, fill class, badge class
      const expected: [number, string, string, string, string, string, string][] = [
        [-1, '0%', '50%', 'WSTECZ', '-100%', 'rev', 'st-stall'],
        [-0.5, '25%', '25%', 'WSTECZ', '-50%', 'rev', 'st-stall'],
        [0, '50%', '0%', 'LUZ', '0%', 'fwd', 'st-down'],
        [0.2, '50%', '10%', 'WOLNO', '+20%', 'fwd', 'st-trim'],
        [0.5, '50%', '25%', 'PÓŁ', '+50%', 'fwd', 'st-trim'],
        [1, '50%', '50%', 'CAŁA NAPRZÓD', '+100%', 'fwd', 'st-trim'],
        [7, '50%', '50%', 'CAŁA NAPRZÓD', '+100%', 'fwd', 'st-trim'], // out of range: clamped
      ];
      for (const [throttle, left, width, label, pctText, dir, badge] of expected) {
        fixture.componentInstance.controls = controls({ throttle });
        fixture.detectChanges();
        const fill = root(fixture).querySelector('.throttle .tfill') as HTMLElement;
        expect(fill.style.left).toBe(left);
        expect(fill.style.width).toBe(width);
        expect(fill.classList.contains(dir)).toBe(true);
        expect(text(fixture, '.scooter .badge')).toBe(label);
        expect(root(fixture).querySelector('.scooter .badge')?.classList.contains(badge)).toBe(true);
        expect(text(fixture, '.throttle .meta')).toBe(pctText);
        expect(root(fixture).querySelector('.throttle .track')?.getAttribute('aria-valuetext')).toBe(label);
      }
      const gauge = root(fixture).querySelector('.throttle .track') as HTMLElement;
      expect(gauge.getAttribute('role')).toBe('meter');
      expect(gauge.getAttribute('aria-label')).toBe('Gaz skutera');
      expect(gauge.getAttribute('aria-valuemin')).toBe('-100');
      expect(gauge.getAttribute('aria-valuemax')).toBe('100');
      expect(gauge.getAttribute('aria-valuenow')).toBe('100');
      // The scale under the gauge says which side is which.
      expect(Array.from(root(fixture).querySelectorAll('.throttle .scale span')).map((s) => s.textContent)).toEqual(['wstecz', 'luz', 'naprzód']);
    });

    it('jet ski: the gauge words are the helm\'s own', () => {
      const fixture = deck({ motor: true });
      for (let t = -1; t <= 1.0001; t += 0.05) {
        fixture.componentInstance.controls = controls({ throttle: t });
        expect(fixture.componentInstance.motorThrottleLabel).toBe(throttleText(t));
      }
    });

    it('motor yacht: its own card - the lever and the wheel - and the speed in km/h as well', () => {
      const fixture = deck({ motor: true, motorKind: 'yacht', boatSpeed: 54, controls: controls({ throttle: 1, rudder: 0.3 }) });
      expect(cardTitles(fixture)).toEqual(['Motorówka']);
      expect(text(fixture, '.scooter .throttle .ml')).toBe('Manetka');
      expect(root(fixture).querySelector('.throttle .track')?.getAttribute('aria-label')).toBe('Manetka motorówki');
      expect(text(fixture, '.scooter .bars .ml')).toBe('Ster');
      expect(text(fixture, '.scooter .badge')).toBe('CAŁA NAPRZÓD');
      expect(text(fixture, '.ess .kmh')).toBe('100 km/h');
      expect(text(fixture, '.scooter .hint')).toContain('zostaje, gdzie ją ustawisz');
      // The jet ski keeps its card and shows no km/h.
      const ski = deck({ motor: true, boatSpeed: 20 });
      expect(cardTitles(ski)).toEqual(['Skuter']);
      expect(root(ski).querySelector('.kmh')).toBeNull();
    });

    it('inboard engines: nothing to lower - P starts them, R/V the lever', () => {
      const fixture = deck({ ...KEELBOAT, armed: false, inboard: true, controls: controls({ engineOn: false }) });
      expect(cardTitles(fixture)).toEqual(['Ster', 'Grot', 'Fok', 'Silniki']);
      expect(text(fixture, '.engine .badge')).toBe('WYŁĄCZONE');
      expect(text(fixture, '.engine .hint')).toBe('P: uruchom silniki');
      fixture.componentInstance.controls = controls({ engineOn: true, engineDown: true, throttle: -0.5 });
      fixture.detectChanges();
      expect(text(fixture, '.engine .badge')).toBe('PRACUJĄ');
      expect(text(fixture, '.engine .hint')).toBe('R/V manetka: naprzód / wstecz · P: zgaś');
      expect(root(fixture).querySelector('.engine .m em')?.textContent).toBe('PÓŁ WSTECZ');
    });

    it('multihulls: a chip while a hull flies, the heel warning well short of the capsize', () => {
      const fixture = deck({ ...KEELBOAT, armed: false, engine: false, capsizeDeg: 30, heelWarnDeg: 20, heel: 12, flying: 'KADŁUB W GÓRZE' });
      expect(text(fixture, '.chips')).toContain('KADŁUB W GÓRZE');
      expect(root(fixture).querySelector('.heel-chip')).toBeNull();
      fixture.componentInstance.heel = 21;
      fixture.detectChanges();
      expect(text(fixture, '.heel-chip')).toBe('⚠ MOCNY PRZECHYŁ');
      expect(root(fixture).querySelector('.heel-chip')?.classList.contains('amber')).toBe(true);
      fixture.componentInstance.heel = -27;
      fixture.detectChanges();
      expect(root(fixture).querySelector('.heel-chip')?.classList.contains('red')).toBe(true);
      fixture.componentInstance.heel = 31;
      fixture.detectChanges();
      expect(text(fixture, '.heel-chip')).toBe('⚠ WYWROTKA!');
      // No chip without a hull in the air.
      fixture.componentInstance.flying = null;
      fixture.detectChanges();
      expect(text(fixture, '.chips')).not.toContain('W GÓRZE');
    });

    it('renders an idle deck with missing optional controls', () => {
      const fixture = deck({ motor: true, controls: { rudder: 0, sailTrim: 0, jib: { deploy: 0, sheet: 0, side: 0 }, main: { deploy: 0, sheet: 0, side: 0 }, anchored: false } });
      expect(text(fixture, '.scooter .badge')).toBe('LUZ');
      expect(text(fixture, '.scooter .bars .meta')).toBe('na wprost');
    });
  });

  describe('context hint', () => {
    it('shows a long hint in full', () => {
      const hint =
        'W powietrzu! Trzymaj Spację — latawiec w zenicie niesie. Puść ją ok. 2 m nad wodą: latawiec skręci w stronę jazdy ' +
        '(Q/E wybiera stronę) i miękko wylądujesz. Pamiętaj, żeby przed lądowaniem przekierować latawiec w stronę jazdy, nie na szczycie skoku.';
      expect(hint.length).toBeGreaterThan(230);
      const fixture = deck({ ...BOARD, board: 'kite', boardInfo: kiteInfo(), vesselHint: hint });
      const p = root(fixture).querySelector('.vhint') as HTMLElement;
      expect(p.textContent).toBe(hint);
      // After the instruments, so they never jump when advice comes and goes.
      expect(p.parentElement?.lastElementChild).toBe(p);
      expect(p.previousElementSibling?.classList.contains('cards')).toBe(true);
    });

    it('keeps warnings when the card hints are dropped for room', () => {
      const fixture = deck({ ...KEELBOAT, controls: controls({ rudder: 0.3 }) });
      expect(root(fixture).querySelector('.steer .hint')?.classList.contains('keep')).toBe(false);
      fixture.componentInstance.rudderBraking = true;
      fixture.detectChanges();
      expect(root(fixture).querySelector('.steer .hint')?.classList.contains('keep')).toBe(true);
    });

    it('takes no room when there is nothing to say', () => {
      expect(root(deck(KEELBOAT)).querySelector('.vhint')).toBeNull();
    });
  });

  describe('folding', () => {
    function foldButton(fixture: ComponentFixture<ControlPanelComponent>): HTMLButtonElement {
      return root(fixture).querySelector('button.fold') as HTMLButtonElement;
    }

    it('folds to the essentials strip and remembers the choice', () => {
      const fixture = deck({ ...KEELBOAT, vesselHint: 'Flauta — uruchom silnik (P) i dodaj gazu (R).' });
      expect(root(fixture).querySelector('.cards')).not.toBeNull();
      expect(foldButton(fixture).getAttribute('aria-expanded')).toBe('true');

      foldButton(fixture).click();
      fixture.detectChanges();
      expect(root(fixture).querySelector('.cards')).toBeNull();
      expect(root(fixture).querySelector('.vhint')).toBeNull();
      expect(root(fixture).querySelectorAll('.card').length).toBe(0);
      expect(root(fixture).querySelector('.deck')?.classList.contains('folded')).toBe(true);
      expect(root(fixture).querySelectorAll('.ess .tile').length).toBe(5); // the strip stays
      expect(foldButton(fixture).getAttribute('aria-expanded')).toBe('false');
      expect(foldButton(fixture).getAttribute('aria-label')).toBe('Rozwiń panel sterowania');
      expect(localStorage.getItem(FOLD_KEY)).toBe('1');

      // A new deck (reload, 2D/3D switch) starts the way the player left it.
      const again = deck(KEELBOAT);
      expect(again.componentInstance.folded).toBe(true);
      expect(root(again).querySelector('.cards')).toBeNull();

      foldButton(again).click();
      again.detectChanges();
      expect(root(again).querySelector('.cards')).not.toBeNull();
      expect(localStorage.getItem(FOLD_KEY)).toBe('0');
    });

    it('never keeps the keyboard focus, so Space and the arrows stay with the game', () => {
      const fixture = deck(KEELBOAT);
      document.body.appendChild(root(fixture));
      const button = foldButton(fixture);
      expect(button.getAttribute('tabindex')).toBe('-1');
      expect(button.type).toBe('button');
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      button.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true); // a mouse press does not move the focus
      button.focus();
      expect(document.activeElement).toBe(button);
      button.click();
      expect(document.activeElement).not.toBe(button);
      // The fold button is the only focusable control of the deck.
      expect(root(fixture).querySelectorAll('button, a, input, select, textarea, [tabindex]').length).toBe(1);
      root(fixture).remove();
    });

    it('a folded jet ski deck is one row of three readouts', () => {
      localStorage.setItem(FOLD_KEY, '1');
      const fixture = deck({ motor: true, controls: controls({ throttle: 1 }) });
      expect(root(fixture).querySelector('.cards')).toBeNull();
      expect(Array.from(root(fixture).querySelectorAll('.ess .lbl')).map((el) => el.textContent?.trim())).toEqual(['Prędkość', 'Wiatr', 'Kadłub']);
    });

    it('a folded motor yacht deck still shows the speed in km/h', () => {
      localStorage.setItem(FOLD_KEY, '1');
      const fixture = deck({ motor: true, motorKind: 'yacht', boatSpeed: 54 });
      expect(text(fixture, '.ess .kmh')).toBe('100 km/h');
    });

    it('starts folded as the small-screen dock, unless the player chose otherwise', () => {
      const original = window.matchMedia;
      const listeners: ((e: MediaQueryListEvent) => void)[] = [];
      const small = {
        matches: true,
        addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.push(fn),
        removeEventListener: jest.fn(),
      };
      (window as unknown as { matchMedia: unknown }).matchMedia = jest.fn(() => small);
      try {
        // In the page layout the deck is not in the way: it stays open.
        expect(deck({ ...KEELBOAT, overlay: false }).componentInstance.folded).toBe(false);
        const fixture = deck({ ...KEELBOAT, overlay: true });
        expect(fixture.componentInstance.folded).toBe(true);
        expect(root(fixture).querySelector('.cards')).toBeNull();
        // Rotating / resizing to a big screen opens it again.
        listeners.forEach((fn) => fn({ matches: false } as MediaQueryListEvent));
        fixture.detectChanges();
        expect(root(fixture).querySelector('.cards')).not.toBeNull();
        listeners.forEach((fn) => fn({ matches: true } as MediaQueryListEvent));
        // An explicit choice wins over the automatic one.
        (root(fixture).querySelector('button.fold') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(fixture.componentInstance.folded).toBe(false);
        expect(localStorage.getItem(FOLD_KEY)).toBe('0');
        expect(deck({ ...KEELBOAT, overlay: true }).componentInstance.folded).toBe(false);
        fixture.destroy();
        expect(small.removeEventListener).toHaveBeenCalled();
      } finally {
        (window as unknown as { matchMedia: unknown }).matchMedia = original;
      }
    });
  });
});
