// Motor yacht helm: twin engines on one lever and a wheel - no sails.
//  - W pushes the lever ahead, S pulls it back through neutral into astern;
//    it stays where it is left (a yacht's throttle is not sprung like the
//    jet ski's), so the yacht holds its cruising speed,
//  - X brings the lever to neutral at once (see the game shell),
//  - A/D turn the wheel (it centres itself when let go),
//  - K drops / weighs the anchor; pushing the lever ahead weighs it too.
// Pure functions, no Angular.
import { HelmControlState } from '../../../store/simulation/simulation.models';
import { approach, clamp } from '../shared/sim-math';

const WHEEL_RATE = 1.8;
const WHEEL_RETURN = 2.6;
/** Lever travel per second while W / S is held: from neutral to full ahead in under two seconds. */
export const LEVER_RATE = 0.6;

export interface MotorYachtKeys {
  left: boolean;
  right: boolean;
  /** W: lever ahead. */
  ahead: boolean;
  /** S: lever back, through neutral into astern. */
  astern: boolean;
}

/** One helm step for the motor yacht. */
export function stepMotorYacht(controls: HelmControlState, keys: MotorYachtKeys, dt: number): HelmControlState {
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - WHEEL_RATE * dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + WHEEL_RATE * dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, WHEEL_RETURN * dt);
  }

  // Putting the lever ahead weighs the anchor: nobody drives off against it.
  const anchored = controls.anchored && !(keys.ahead && !keys.astern);
  const lever = controls.throttle ?? 0;
  let throttle = Number.isFinite(lever) ? clamp(lever, -1, 1) : 0;
  if (anchored) {
    throttle = 0;
  } else if (keys.ahead && !keys.astern) {
    throttle = Math.min(1, throttle + LEVER_RATE * dt);
  } else if (keys.astern && !keys.ahead) {
    throttle = Math.max(-1, throttle - LEVER_RATE * dt);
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
