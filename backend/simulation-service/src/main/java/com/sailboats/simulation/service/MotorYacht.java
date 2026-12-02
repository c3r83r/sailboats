package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;

/**
 * The luxury sport yacht's drive: twin engines, shafts and rudders, no sails.
 * The throttle (-1 full astern .. 0 neutral .. 1 full ahead) is a lever that
 * stays where it is put; the wheel turns the rudders.
 *
 * <ul>
 *   <li>Ahead, the props push hard but the hull is heavy: it gathers way
 *       steadily (about 4.6 knots a second), slower while it climbs over its
 *       bow wave (the hump, around 14 knots), then planes and keeps going to
 *       some 54 knots - 13.5 units/s, 100 km/h - easing onto the speed the
 *       lever asks for.</li>
 *   <li>Eased or in neutral, the water slows it: off the plane quickly, then it
 *       glides on. Astern against its way the props brake hard; then it backs
 *       up slowly (props pitched for ahead, a hull going stern first).</li>
 *   <li>The rudders need flow: the speed, or the props' wash over them under
 *       throttle. At speed they only carve wide arcs - far wider than the jet
 *       ski's - scrubbing a little speed; the hull banks into the turn.
 *       Making sternway the rudders work the other way round and bite less.</li>
 *   <li>A chop takes a little off the top speed.</li>
 * </ul>
 */
final class MotorYacht {

    /** Speed astern at full reverse (units/s, ~5.6 kn). */
    static final double ASTERN_SPEED = 1.4;
    /** Strongest push ahead at full throttle (units/s^2), and astern. */
    static final double THRUST = 1.15;
    static final double ASTERN_THRUST = 0.9;
    /** How quickly the speed settles on the lever's speed once the thrust no longer limits it (1/s). */
    static final double SETTLE = 0.45;
    /** Drag with the throttle eased: this share of the excess speed per second, plus a little (units/s^2). */
    static final double COAST_DRAG = 0.28;
    static final double COAST_MIN = 0.25;
    /** Extra deceleration of full astern (or ahead) against the way the hull carries (units/s^2). */
    static final double REVERSE_BRAKE = 2.6;
    /** The hump: hardest to push at this speed (units/s), this wide, losing this share of the thrust there. */
    static final double HUMP_SPEED = 3.6;
    static final double HUMP_WIDTH = 1.6;
    static final double HUMP_DRAG = 0.45;
    /** Planing from this speed (units/s, ~22 kn). */
    static final double PLANE_SPEED = 5.5;
    /** Top speed lost per metre of waves. */
    static final double WAVE_DRAG = 0.035;
    /** Rudders: full grip from this speed (units/s); under throttle ahead the props' wash gives this share. */
    static final double RUDDER_FLOW_SPEED = 1.2;
    static final double PROP_WASH_STEER = 0.45;
    /** At speed the rudders turn the hull less: factor 1.1 - k x speed, never below the floor. */
    static final double FAST_TURN_LOSS = 0.04;
    static final double FAST_TURN_FLOOR = 0.5;
    /** Making sternway the rudders work the other way round with this share of their grip. */
    static final double ASTERN_RUDDER = 0.5;
    /** Share of the speed a full-lock turn scrubs off per second. */
    static final double TURN_SCRUB = 0.10;
    /** Banks into a full-lock turn at speed (deg), easing toward it at this rate per step. */
    static final double LEAN_DEG = 10;
    static final double LEAN_RESPONSE = 0.08;
    /** Below this speed the wind drifts the high superstructure (share of the base drift). */
    static final double IDLE_SPEED = 0.4;
    static final double WINDAGE = 0.8;

    private MotorYacht() {
    }

    /**
     * One step: sets the boat's heading, heel and planing flag from the lever
     * and the wheel, and returns the new signed speed (- = astern). Moving the
     * boat, the lake edge and the shore are left to the caller.
     *
     * @param throttle -1 full astern .. 1 full ahead (finite)
     * @param helm     -1 port .. 1 starboard (finite)
     * @param waves    wave height (m), already capped
     */
    static double step(BoatState boat, double throttle, double helm, double waves, double dt) {
        VesselClass v = boat.getVessel();
        double speed = boat.isReversing() ? -boat.getSpeed() : boat.getSpeed();
        double chop = 1.0 - WAVE_DRAG * Math.max(0, waves);
        double target = throttle >= 0 ? throttle * v.maxSpeed() * chop : throttle * ASTERN_SPEED;
        double next;
        if (throttle > 0 && speed >= 0 && target > speed) {
            // Driving ahead: thrust-limited (weakest over the hump), easing onto the lever's speed.
            double thrust = THRUST * throttle * (1 - HUMP_DRAG * hump(speed));
            next = speed + Math.min(thrust, (target - speed) * SETTLE) * dt;
        } else if (throttle < 0 && speed <= 0 && target < speed) {
            // Backing up: gathers sternway.
            next = speed + Math.max(-ASTERN_THRUST * -throttle, (target - speed) * SETTLE * 2) * dt;
        } else if (throttle * speed < 0) {
            // The props against the way she carries: they brake hard, down to a stop.
            double brake = REVERSE_BRAKE * Math.abs(throttle) + COAST_DRAG * Math.abs(speed) + COAST_MIN;
            next = speed - Math.signum(speed) * brake * dt;
            if (next * speed < 0) {
                next = 0; // stopped: from the next step she gathers way the other way
            }
        } else {
            // Easing off, in neutral or slower than the lever asks: the water slows her toward it.
            double toward = target - speed;
            double drag = COAST_DRAG * Math.abs(toward) + COAST_MIN;
            next = speed + Math.signum(toward) * Math.min(drag * dt, Math.abs(toward));
        }

        // Rudders: flow from the way she carries, or the wash of the props driving ahead.
        double steer = Math.max(-1, Math.min(1, helm));
        double flow = Math.min(1.0, Math.abs(next) / RUDDER_FLOW_SPEED);
        double grip = next >= 0 && throttle > 0 ? Math.max(flow, PROP_WASH_STEER * throttle) : flow;
        double fast = Math.max(FAST_TURN_FLOOR, Math.min(1.0, 1.1 - FAST_TURN_LOSS * Math.abs(next)));
        double sense = next < 0 ? -ASTERN_RUDDER : 1.0;
        double turn = v.turnGain() * steer * grip * fast * sense;
        next *= 1 - TURN_SCRUB * Math.abs(steer) * grip * dt;
        next = Math.max(-ASTERN_SPEED, Math.min(v.maxSpeed(), next));

        double heading = (boat.getHeading() + turn * dt) % 360;
        boat.setHeading(heading < 0 ? heading + 360 : heading);
        boat.setPlaning(next > PLANE_SPEED);
        // Banks into the turn (+ = to starboard, in a turn to starboard).
        double lean = LEAN_DEG * steer * grip * Math.min(1.0, Math.abs(next) / 6.0) * (next < 0 ? 0 : 1);
        boat.setHeel(boat.getHeel() + (lean - boat.getHeel()) * LEAN_RESPONSE);
        return next;
    }

    /** 0..1: how deep in the hump the hull is at this speed. */
    static double hump(double speed) {
        double d = (speed - HUMP_SPEED) / HUMP_WIDTH;
        return Math.exp(-d * d);
    }
}
