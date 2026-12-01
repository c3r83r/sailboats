// Jet ski helm: an engine, a throttle lever and a handlebar - no sails, so the
// wind plays no part.
//  - W opens the throttle (hold it: the lever is sprung and closes by itself),
//  - S closes it at once and then engages the reverse bucket: brakes, then
//    backs the craft up slowly,
//  - A/D turn the handlebar (the jet steers with its thrust, so it turns only
//    under power),
//  - K drops / weighs the small anchor; opening the throttle weighs it too.
// Pure functions, no Angular.
import { HelmControlState } from '../../../store/simulation/simulation.models';
import { approach, clamp } from '../shared/sim-math';

const BAR_RATE = 3.2;
const BAR_RETURN = 4.5;
/** Throttle lever travel per second: opening, springing shut, braking / astern. */
const THROTTLE_OPEN = 1.8;
const THROTTLE_CLOSE = 2.6;
const THROTTLE_BRAKE = 3.0;

export interface JetSkiKeys {
  left: boolean;
  right: boolean;
  /** W: throttle. */
  gas: boolean;
  /** S: brake, then astern. */
  brake: boolean;
}

/** One helm step for a jet ski. */
export function stepJetSki(controls: HelmControlState, keys: JetSkiKeys, dt: number): HelmControlState {
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - BAR_RATE * dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + BAR_RATE * dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, BAR_RETURN * dt);
  }

  // Opening the throttle weighs the anchor: nobody rides off against it.
  const anchored = controls.anchored && !(keys.gas && !keys.brake);
  let throttle = clamp(controls.throttle ?? 0, -1, 1);
  if (anchored) {
    throttle = 0;
  } else if (keys.brake && !keys.gas) {
    throttle = approach(throttle, -1, THROTTLE_BRAKE * dt);
  } else if (keys.gas && !keys.brake) {
    // Out of reverse first, then open up.
    throttle = approach(throttle, 1, (throttle < 0 ? THROTTLE_BRAKE : THROTTLE_OPEN) * dt);
  } else {
    throttle = approach(throttle, 0, THROTTLE_CLOSE * dt);
  }

  return {
    ...controls,
    rudder,
    throttle,
    anchored,
    sailTrim: 0,
    heelLoad: 0,
    engineDown: false,
    engineOn: false,
    main: { deploy: 0, sheet: 0, side: 0 },
    jib: { deploy: 0, sheet: 0, side: 0 },
  };
}

/** Lever position in words, for the control deck. */
export function throttleText(throttle: number): string {
  if (throttle <= -0.05) return 'WSTECZ';
  if (throttle < 0.05) return 'LUZ';
  if (throttle < 0.45) return 'WOLNO';
  if (throttle < 0.9) return 'PÓŁ';
  return 'CAŁA NAPRZÓD';
}
