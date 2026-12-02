// Surf helm: a surfboard or a foil board.
//  - W paddles (prone: up to about 5 kn), S stops paddling,
//  - A/D turn: paddling they swing the board, on a wave they carve (bottom turn, cutback),
//  - Space pops up (when the wave lifts the tail: not too early, not too late),
//  - Shift pumps the foil (rhythmic, about every 0.8 s) to keep it flying between waves.
// Pure functions, no Angular.
import { HelmControlState } from '../../../store/simulation/simulation.models';
import { approach, clamp } from '../shared/sim-math';

const BOARD_RATE = 3.6;
const BOARD_RETURN = 5;
/** Paddle strokes build up and die away over about half a second. */
const PADDLE_RATE = 2.4;

export interface SurfKeys {
  left: boolean;
  right: boolean;
  /** W: paddle. */
  paddle: boolean;
  /** S: stop paddling. */
  stop: boolean;
  /** Shift (held a moment, so a short tap reaches the 20 Hz server): a foil pump stroke. */
  pump: boolean;
}

/** One helm step for a surfer. */
export function stepSurf(controls: HelmControlState, keys: SurfKeys, dt: number): HelmControlState {
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - BOARD_RATE * dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + BOARD_RATE * dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, BOARD_RETURN * dt);
  }
  const target = keys.paddle && !keys.stop ? 1 : 0;
  const throttle = approach(clamp(controls.throttle ?? 0, 0, 1), target, PADDLE_RATE * dt);
  return {
    ...controls,
    rudder,
    throttle,
    lift: keys.pump ? 1 : 0,
    anchored: false,
    sailTrim: 0,
    heelLoad: 0,
    engineDown: false,
    engineOn: false,
    main: { deploy: 0, sheet: 0, side: 0 },
    jib: { deploy: 0, sheet: 0, side: 0 },
  };
}

/** What the HUD says about the surfer's moment (Polish). */
export interface SurfHud {
  state: 'paddle' | 'catching' | 'riding' | 'wipeout' | 'tiny';
  stateText: string;
  /** The pop-up verdict text for a moment, or ''. */
  noteText: string;
  waveHeight: number;
  /** 0..1 position of the wave face under the board (1 trough .. 0 crest), or null. */
  wavePos: number | null;
  /** How ready the pop-up is, 0..1. */
  ready: number;
  foilHeight: number;
  flying: boolean;
}

export const MIN_CATCH_WAVE_M = 0.4;

const NOTES: Record<string, string> = {
  small: 'Za mała fala — poniżej 0,4 m nie złapiesz',
  early: 'Za wcześnie — fala przeszła pod deską',
  late: 'Za późno — fala uciekła',
  slow: 'Za wolno — rozpędź się wiosłując (W) w stronę fali',
  wipeout: 'Wywrotka!',
  up: 'Na fali!',
  lost: 'Zwolniłeś — fala odeszła',
  back: 'Przez grzbiet — straciłeś falę',
  down: 'Foil siadł na wodzie',
};

/** The surfer HUD from the snapshot's fields. */
export function surfHud(
  surf: string | undefined,
  waveHeight: number | undefined,
  wavePos: number | undefined,
  ready: number | undefined,
  foilHeight: number | undefined,
  note: string | undefined,
  foil: boolean,
): SurfHud {
  const h = Number.isFinite(waveHeight) ? (waveHeight as number) : 0;
  const pos = Number.isFinite(wavePos) ? (wavePos as number) : null;
  const rdy = clamp(Number.isFinite(ready) ? (ready as number) : 0, 0, 1);
  const fh = Number.isFinite(foilHeight) ? (foilHeight as number) : 0;
  let state: SurfHud['state'] = 'paddle';
  let stateText = 'WIOSŁUJESZ';
  if (surf === 'riding') {
    state = 'riding';
    stateText = foil && fh > 0.25 ? 'LECISZ NA FOILU' : 'NA FALI';
  } else if (surf === 'wipeout') {
    state = 'wipeout';
    stateText = 'WYWRÓTKA';
  } else if (h < MIN_CATCH_WAVE_M) {
    state = 'tiny';
    stateText = 'FALA ZA MAŁA';
  } else if (pos !== null && pos >= 0 && pos <= 1 && rdy > 0) {
    state = 'catching';
    stateText = 'ŁAPANIE FALI';
  }
  return {
    state,
    stateText,
    noteText: note ? NOTES[note] ?? '' : '',
    waveHeight: h,
    wavePos: pos,
    ready: rdy,
    foilHeight: fh,
    flying: foil && fh > 0.25,
  };
}

/** The line of advice under the deck. */
export function surfHint(hud: SurfHud, foil: boolean): string {
  switch (hud.state) {
    case 'tiny':
      return 'Fala jest za mała, żeby ją złapać (poniżej 0,4 m). Poszukaj rafy z falą albo poczekaj na wiatr.';
    case 'catching':
      return hud.ready >= 1
        ? 'Masz prędkość i stok fali — teraz Spacja, żeby wstać!'
        : 'Wiosłuj (W) w stronę, w którą idzie fala, żeby dorównać jej prędkości.';
    case 'riding':
      return foil
        ? 'A/D skręt po stoku, Shift co ok. 0,8 s pompuje i trzyma foil w powietrzu. Prosto w dół zjedziesz z fali.'
        : 'A/D: dolny skręt i cutback. Prosto w dół zjedziesz z fali, za stromy zjazd to wywrotka.';
    case 'wipeout':
      return 'Wywrotka — za chwilę znów wiosłujesz.';
    default:
      return 'Wiosłuj (W) twarzą do fali; gdy poniesie ci tył deski, wstań Spacją. Największe fale łamią się na rafach.';
  }
}
