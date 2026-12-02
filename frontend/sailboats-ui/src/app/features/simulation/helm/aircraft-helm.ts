// Aircraft helm and read-outs (server: Aircraft). Pure functions, no Angular.
//  - A / D turn: the helicopter yaws, the floatplane banks, the paragliders pull
//    one brake, the balloon only turns its basket (sprung back to centre).
//  - W / S: the helicopter's speed lever and the floatplane's throttle (both stay
//    where they are left; X = hover / idle), the paragliders' speed bar (W) and
//    brakes (S) while held, the balloon's burner and vent (as Space / Shift).
//  - Space / Shift: the helicopter's collective and the floatplane's elevator
//    (sprung: let go = hold the height / fly level), the balloon's burner and
//    vent (while held), the paraglider's big ears (Shift), the paramotor's
//    throttle lever (stays; X = idle).
import { BoatState, HelmControlState } from '../../../store/simulation/simulation.models';
import { approach, clamp } from '../shared/sim-math';
import { AircraftKind } from '../vessels/vessel-catalog';

export interface AircraftKeys {
  left: boolean;
  right: boolean;
  /** W */
  ahead: boolean;
  /** S */
  back: boolean;
  /** Space */
  up: boolean;
  /** Shift */
  down: boolean;
}

/** HUD knots per world unit/s of an aircraft's speed: the wind's scale (1 unit/s = 5 m/s), so airspeed and wind compare. */
export const AIR_KNOTS_PER_UNIT = 10;
/** Lever travel per second while W / S (or Space / Shift on the paramotor) is held. */
export const AIR_LEVER_RATE = 0.6;
const TURN_RATE = 2.4;
const TURN_RETURN = 3.5;
const SPRING_RATE = 3;
const SPRING_RETURN = 4;
const ELEVATOR_RATE = 2.5;
/** Server: the floatplane lifts off from 4.6 and stalls below 4 units/s (46 / 40 kn on this scale). */
export const PLANE_ROTATE_KN = 46;
export const PLANE_STALL_KN = 40;

const NO_SAIL = { deploy: 0, sheet: 0, side: 0 };

/** One helm step for an aircraft. */
export function stepAircraft(controls: HelmControlState, kind: AircraftKind, keys: AircraftKeys, dt: number): HelmControlState {
  const rudder = sprung(controls.rudder, keys.left, keys.right, TURN_RATE, TURN_RETURN, dt);
  let throttle = finite(controls.throttle);
  let lift = finite(controls.lift);
  switch (kind) {
    case 'helicopter':
      throttle = lever(throttle, keys.ahead, keys.back, -1, 1, dt);
      lift = sprung(lift, keys.down, keys.up, SPRING_RATE, SPRING_RETURN, dt);
      break;
    case 'floatplane':
      throttle = lever(throttle, keys.ahead, keys.back, 0, 1, dt);
      lift = sprung(lift, keys.down, keys.up, ELEVATOR_RATE, SPRING_RETURN, dt);
      break;
    case 'paraglider':
      throttle = sprung(throttle, keys.back, keys.ahead, SPRING_RATE, SPRING_RETURN, dt);
      lift = keys.down && !keys.up ? -1 : 0;
      break;
    case 'paramotor':
      throttle = sprung(throttle, keys.back, keys.ahead, SPRING_RATE, SPRING_RETURN, dt);
      lift = lever(lift, keys.up, keys.down, 0, 1, dt);
      break;
    case 'balloon': {
      const burn = keys.up || keys.ahead;
      const vent = keys.down || keys.back;
      lift = burn && !vent ? 1 : vent && !burn ? -1 : 0;
      throttle = 0;
      break;
    }
  }
  return {
    ...controls,
    rudder,
    throttle,
    lift,
    anchored: false,
    sailTrim: 0,
    heelLoad: 0,
    engineDown: false,
    engineOn: false,
    main: NO_SAIL,
    jib: NO_SAIL,
  };
}

/** X: the levers that stay put go back - the helicopter to a hover, the floatplane and the paramotor to idle. */
export function neutralAircraft(controls: HelmControlState, kind: AircraftKind): HelmControlState {
  switch (kind) {
    case 'helicopter':
    case 'floatplane':
      return { ...controls, throttle: 0 };
    case 'paramotor':
      return { ...controls, lift: 0 };
    default:
      return controls;
  }
}

export type AircraftState = 'ground' | 'water' | 'air' | 'stall' | 'wreck';

/** What the aircraft panel shows. */
export interface AircraftHud {
  state: AircraftState;
  stateText: string;
  /** Height above the ground or water below (m), vertical speed (m/s), airspeed and speed over the ground (kn). */
  altitude: number;
  climb: number;
  climbText: string;
  airspeed: number;
  groundSpeed: number;
  /** Rotor / engine / burner (0..1) and its name ('' = none). */
  power: number;
  powerLabel: string;
  /** The W / S control and the Space / Shift control: value, name, state in words. */
  lever: number;
  leverLabel: string;
  leverText: string;
  lift: number;
  liftLabel: string;
  liftText: string;
  /** Balloon: envelope heat 0..1; paragliders: wing inflation 0..1 (null = not this craft). */
  heat: number | null;
  wing: number | null;
  warn: string | null;
}

const STATE_TEXT: Readonly<Record<AircraftState, string>> = {
  ground: 'Na ziemi',
  water: 'Na wodzie',
  air: 'W powietrzu',
  stall: 'PRZECIĄGNIĘCIE',
  wreck: 'Rozbity',
};

const POWER_LABEL: Readonly<Record<AircraftKind, string>> = {
  helicopter: 'Wirnik',
  floatplane: 'Silnik',
  paraglider: '',
  paramotor: 'Silnik',
  balloon: 'Palnik',
};

/** The panel's numbers and words for an aircraft from the server's snapshot and the player's own levers. */
export function aircraftHud(kind: AircraftKind, boat: Partial<BoatState> | null | undefined, controls: HelmControlState): AircraftHud {
  const flying = boat?.flying === true;
  const state: AircraftState = boat?.sunk ? 'wreck' : flying ? (boat?.stalled ? 'stall' : 'air') : boat?.onWater ? 'water' : 'ground';
  const altitude = Math.max(0, finite(boat?.altitude));
  const climb = finite(boat?.climb);
  const airspeed = Math.max(0, finite(boat?.airspeed)) * AIR_KNOTS_PER_UNIT;
  const groundSpeed = Math.max(0, finite(boat?.speed)) * AIR_KNOTS_PER_UNIT;
  const power = clamp(finite(boat?.power), 0, 1);
  const lever = clamp(finite(controls.throttle), -1, 1);
  const lift = clamp(finite(controls.lift), -1, 1);
  const hud: AircraftHud = {
    state,
    stateText: STATE_TEXT[state],
    altitude,
    climb,
    climbText: climbText(climb),
    airspeed,
    groundSpeed,
    power,
    powerLabel: POWER_LABEL[kind],
    lever,
    leverLabel: '',
    leverText: '',
    lift,
    liftLabel: '',
    liftText: '',
    heat: kind === 'balloon' ? clamp(finite(boat?.heat), 0, 1) : null,
    wing: kind === 'paraglider' || kind === 'paramotor' ? clamp(finite(boat?.wing), 0, 1) : null,
    warn: null,
  };
  switch (kind) {
    case 'helicopter':
      hud.leverLabel = 'Prędkość';
      hud.leverText = Math.abs(lever) < 0.02 ? 'zawis' : lever > 0 ? `naprzód ${pct(lever)}` : `wstecz ${pct(-lever)}`;
      hud.liftLabel = 'Skok ogólny';
      hud.liftText = lift > 0.05 ? 'w górę' : lift < -0.05 ? 'w dół' : 'trzyma wysokość';
      break;
    case 'floatplane':
      hud.leverLabel = 'Gaz';
      hud.leverText = lever < 0.02 ? 'jałowy' : pct(lever);
      hud.liftLabel = 'Ster wysokości';
      hud.liftText = lift > 0.05 ? 'wznoszenie' : lift < -0.05 ? 'zniżanie' : 'lot poziomy';
      break;
    case 'paraglider':
    case 'paramotor':
      hud.leverLabel = 'Speed-bar / hamulce';
      hud.leverText = lever > 0.05 ? 'speed-bar' : lever < -0.05 ? 'hamulce' : 'trym';
      if (kind === 'paramotor') {
        hud.liftLabel = 'Gaz';
        hud.liftText = lift < 0.02 ? 'jałowy' : pct(lift);
      } else {
        hud.liftLabel = 'Uszy';
        hud.liftText = lift < -0.3 ? 'założone' : 'nie';
      }
      break;
    case 'balloon':
      hud.leverLabel = '';
      hud.liftLabel = 'Palnik / wentyl';
      hud.liftText = lift > 0.05 ? 'palnik' : lift < -0.05 ? 'wentyl' : '—';
      break;
  }
  hud.warn = aircraftWarning(kind, hud);
  return hud;
}

function aircraftWarning(kind: AircraftKind, hud: AircraftHud): string | null {
  if (hud.state === 'wreck') {
    return 'Rozbity — za chwilę wystartujesz ponownie z lądowiska.';
  }
  if (hud.state === 'stall') {
    return 'Przeciągnięcie! Oddaj ster (Shift) i dodaj gazu (W), żeby nabrać prędkości.';
  }
  if (hud.state === 'air' && hud.climb < -3.5 && hud.altitude < 40) {
    return 'Za szybko w dół — przy ziemi to katastrofa!';
  }
  if (kind === 'floatplane' && hud.state === 'air' && hud.airspeed < PLANE_STALL_KN + 5) {
    return 'Mała prędkość — blisko przeciągnięcia.';
  }
  return null;
}

/** The status line under the deck for an aircraft. */
export function aircraftHint(kind: AircraftKind, hud: AircraftHud): string {
  if (hud.warn) {
    return hud.warn;
  }
  const down = hud.state === 'ground' || hud.state === 'water';
  switch (kind) {
    case 'helicopter':
      if (down && hud.power < 0.95) {
        return hud.power > 0.02
          ? 'Wirnik się rozkręca… Spacja podniesie śmigłowiec, gdy osiągnie obroty.'
          : 'Śmigłowiec stoi z zatrzymanym wirnikiem — Spacja rozkręca wirnik i podnosi go w górę.';
      }
      return down
        ? 'Spacja: start. Na lądowisku, nieruchomo, naprawiasz kadłub. Wybierz go ponownie, by wrócić na lądowisko.'
        : 'Spacja / Shift: w górę / w dół — puszczone trzymają wysokość. W/S manetka prędkości, X: zawis, A/D obrót.';
    case 'floatplane':
      if (down) {
        return hud.groundSpeed < 5
          ? 'W: gaz (manetka zostaje). Rozpędź się po wodzie, od 46 kn ciągnij Spacją. Pod wiatr oderwiesz się szybciej.'
          : hud.airspeed >= PLANE_ROTATE_KN
            ? 'Masz prędkość — Spacja: ster na siebie i w powietrze!'
            : 'Rozpędzasz się… od 46 kn Spacja oderwie hydroplan od wody.';
      }
      return 'Spacja / Shift: wznoszenie / zniżanie (puszczone: lot poziomy), A/D przechył. Wodowanie: zwolnij poniżej 75 kn i zniżaj łagodnie.';
    case 'paraglider':
      if (hud.state === 'water') {
        return 'Jesteś w wodzie — W/A/D wiosłuj do brzegu albo wybierz ponownie paralotnię, by wrócić na startowisko.';
      }
      if (down) {
        return 'W: rozbieg pod wiatr, aż skrzydło stanie nad głową i poleci — najlepiej ze zbocza, w którym wieje wiatr.';
      }
      return 'Opadasz ok. 1 m/s. Wiatr wiejący na zbocze nosi — lataj wzdłuż grzbietu. A/D hamulce, S oba (wolniej), W speed-bar, Shift uszy.';
    case 'paramotor':
      if (down) {
        return 'Spacja: gaz (manetka zostaje), W: rozbieg — z silnikiem wystartujesz i z płaskiej łąki, i z wody.';
      }
      return 'Gaz to wznoszenie (Spacja / Shift, X: jałowy), bez gazu szybujesz. A/D hamulce, S oba, W speed-bar.';
    case 'balloon':
      if (down) {
        return 'Spacja (lub W): palnik — powłoka nagrzeje się i za kilka sekund balon się uniesie.';
      }
      return 'Balon leci z wiatrem: wyżej wieje mocniej i z innego kierunku — kurs wybierasz wysokością. Shift (lub S): wentyl.';
  }
}

function climbText(climb: number): string {
  const arrow = climb > 0.05 ? '↑' : climb < -0.05 ? '↓' : '–';
  return `${arrow} ${Math.abs(climb).toFixed(1)} m/s`;
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/** A control that moves while a key is held and springs back to 0 when let go (`minus` / `plus` the two keys). */
function sprung(value: number, minus: boolean, plus: boolean, rate: number, back: number, dt: number): number {
  const v = finite(value);
  if (plus && !minus) {
    return clamp(v + rate * dt, -1, 1);
  }
  if (minus && !plus) {
    return clamp(v - rate * dt, -1, 1);
  }
  return approach(v, 0, back * dt);
}

/** A lever that stays where it is left (`up` / `down` move it within lo..hi). */
function lever(value: number, up: boolean, down: boolean, lo: number, hi: number, dt: number): number {
  const v = clamp(finite(value), lo, hi);
  if (up && !down) {
    return Math.min(hi, v + AIR_LEVER_RATE * dt);
  }
  if (down && !up) {
    return Math.max(lo, v - AIR_LEVER_RATE * dt);
  }
  return v;
}

function finite(v: number | undefined | null): number {
  return v !== undefined && v !== null && Number.isFinite(v) ? v : 0;
}
