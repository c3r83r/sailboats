package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;

/**
 * Surfing and foil surfing: paddle out, catch a wave, ride its face.
 *
 * <p>The surfer reads the lake's dominant swell ({@link SeaState#swellAt}) as a
 * position on its face: {@code t} = 0 at the crest, 1 in the trough ahead of it
 * (the front face, where the surface descends along the wave's travel).
 * <ul>
 *   <li><b>Paddling</b> (prone): W paddles up to {@link #PADDLE_MAX}, A / D turn.
 *   A wave overtaking the board lifts its tail: {@code t} slides from 1 toward 0
 *   at (celerity - the board's speed along the wave) x k, so a faster paddle
 *   stays on the face longer.</li>
 *   <li><b>Pop-up</b> (Space): needs the face ({@link #WINDOW_EARLY} >= t >=
 *   {@link #WINDOW_LATE}) and enough speed along the wave
 *   ({@code need} x celerity, less on a steep face, never more than
 *   {@link #NEED_MAX}), else the wave passes under: too early (still low on the
 *   face), too late (at the lip), too slow. A late pop-up on a steep, breaking
 *   face is a wipeout. A swell under {@link #MIN_WAVE_M} cannot be caught at all.</li>
 *   <li><b>Riding</b> (standing): the board is pulled down the face by gravity
 *   (exaggerated by {@link #SLOPE_GAIN}, as the drawn faces are gentle) and the
 *   water's own orbital motion, with water drag; A / D carve (bottom turn, cut-
 *   back), straight down the face outruns the wave and ends the ride. Over the
 *   back loses the wave; past the drop-in ({@link #DROP_GRACE_MS}) pointing
 *   straight down a too-steep face (nose-dive) is a wipeout; then the surfer is
 *   in the water for {@link #WIPEOUT_MS} before paddling again.</li>
 *   <li><b>Foil</b>: above {@link #FOIL_LIFT} units/s the foil lifts the board
 *   0.5 m clear of the water with very little drag; below {@link #FOIL_STALL} it
 *   sinks and touches down. Pumping (the lift key, rhythmic, about every
 *   {@link #PUMP_BEST} s) adds speed and links swell to swell.</li>
 * </ul>
 * The foil lift is deliberately small and self-contained here.
 */
final class Surfing {

    static final String PADDLE = "paddle";
    static final String RIDING = "riding";
    static final String WIPEOUT = "wipeout";

    /** Waves lower than this (m, trough to crest) cannot be caught. */
    static final double MIN_WAVE_M = 0.4;
    static final double PADDLE_MAX = 1.3;
    static final double PADDLE_TURN = 55;
    static final double RIDE_TURN = 85;
    /** Pop-up window along the face: t from the crest (0) to the trough (1). */
    static final double WINDOW_LATE = 0.12;
    static final double WINDOW_EARLY = 0.62;
    /** Speed along the wave needed to be taken, as a share of its celerity (less on a steeper face). */
    static final double NEED_SHARE = 0.40;
    static final double NEED_SLOPE_GAIN = 3.0;
    static final double NEED_MIN_SHARE = 0.18;
    /**
     * ...but never more than this (units/s, a strong paddle): a long, fast swell
     * is caught with its face's push, not by outpaddling it.
     */
    static final double NEED_MAX = 0.8;
    /** Face slope (x breaking) above which a late pop-up is a wipeout, on a face that is breaking at least this much. */
    static final double LATE_WIPEOUT_SLOPE = 0.04;
    static final double LATE_WIPEOUT_BREAK = 0.3;
    /** Downhill slope of the face itself along the heading that is a nose-dive / too-steep drop. */
    static final double NOSEDIVE_SLOPE = 0.10;
    static final double FOIL_NOSEDIVE_SLOPE = 0.13;
    /** The drop-in after the pop-up: straight down the face is how every ride starts, no nose-dive yet. */
    static final long DROP_GRACE_MS = 1200;
    /** A failed pop-up breaks the stroke: the speed kept. */
    static final double FAILED_POP_KEEP = 0.8;
    /** The drawn faces are gentle (about 2 deg), so gravity along them is exaggerated. */
    static final double SLOPE_GAIN = 20;
    static final double BREAK_GAIN = 1.5;
    static final double PADDLE_SLOPE_SHARE = 0.35;
    static final double DRAG = 0.5;
    static final double CARVE_SCRUB = 0.4;
    static final double RIDE_MIN_SPEED = 0.8;
    static final double START_SHARE = 0.9;
    static final long WIPEOUT_MS = 3000;
    static final long RETRY_LOCK_MS = 1200;
    static final long NOTE_MS = 2500;
    static final double OVER_THE_BACK = -0.15;
    // Foil
    static final double FOIL_LIFT = 1.3;
    static final double FOIL_STALL = 0.9;
    static final double FOIL_HEIGHT_M = 0.5;
    static final double FOIL_DRAG = 0.08;
    static final double FOIL_DRAG_SQ = 0.05;
    static final double FOIL_UP_RATE = 0.7;
    static final double FOIL_DOWN_RATE = 1.2;
    static final double PUMP_BEST = 0.8;
    static final double PUMP_BAND = 0.35;
    static final double PUMP_KICK = 0.6;
    static final double PUMP_MAX_SPEED = 3.2;
    /** Length of the board for the orbital motion between nose and tail (units). */
    private static final double BOARD_LEN = 0.5;

    private final double[] swell = new double[7];
    private final double[] grad = new double[2];
    private final double[] carry = new double[3];
    /** The ground velocity of the last step (units/s). */
    final double[] velocity = new double[2];

    /** Starts a surfer fresh on the water. */
    static void reset(BoatState boat) {
        boat.setSurfState(PADDLE);
        boat.setSurfSince(0);
        boat.setSurfWave(Double.NaN);
        boat.setSurfHeightM(0);
        boat.setSurfCatch(0);
        boat.setFoilLift(0);
        boat.setSurfNote(null);
        boat.setPumpHeld(false);
        boat.setPumpAt(0);
        boat.setPumpEfficiency(0);
        boat.setSurfLockUntil(0);
    }

    /** Foil board riding clear of the water (lift past half). */
    static boolean flying(BoatState boat) {
        return boat.getFoilLift() > 0.5;
    }

    /**
     * One tick: updates heading, speed, lean and the surf state of {@code boat}
     * and leaves its velocity over the ground in {@link #velocity}. The caller
     * moves it (and keeps it in the lake).
     */
    void step(BoatState boat, SeaState sea, SeaState.Depths depths, long now, double dt) {
        boolean foil = boat.getVessel() == VesselClass.FOILSURFING;
        double speed = Math.max(0, boat.getSpeed());
        double rudder = clamp(boat.getRudder(), -1, 1);
        boolean pump = boat.getAirLift() > 0.5;
        boolean haveSwell = sea.swellAt(boat.getX(), boat.getY(), now, depths, swell);
        double t = Double.NaN;
        double c = haveSwell ? swell[2] : 0;
        double slopePeak = haveSwell ? swell[4] * (1 + BREAK_GAIN * swell[6]) : 0;
        double heightM = haveSwell ? swell[5] : 0;
        double along = 0; // the board's speed along the wave's travel
        boat.setSurfDir(Double.NaN);
        if (haveSwell) {
            double phi = swell[3] - 2 * Math.PI * Math.floor(swell[3] / (2 * Math.PI));
            t = (phi - Math.PI / 2) / Math.PI;
            double h = Math.toRadians(boat.getHeading());
            along = speed * (Math.cos(h) * swell[0] + Math.sin(h) * swell[1]);
            double travel = Math.toDegrees(Math.atan2(swell[1], swell[0]));
            boat.setSurfDir(((travel - boat.getHeading()) % 360 + 540) % 360 - 180);
        }
        double faceSlope = Double.isNaN(t) || t < 0 || t > 1 ? 0 : slopePeak * Math.sin(Math.PI * t);
        double need = Math.min(NEED_MAX, c * Math.max(NEED_MIN_SHARE, NEED_SHARE - NEED_SLOPE_GAIN * faceSlope));
        boolean inWindow = !Double.isNaN(t) && t >= WINDOW_LATE && t <= WINDOW_EARLY;
        boat.setSurfWave(t);
        boat.setSurfHeightM(heightM);

        String state = boat.getSurfState();
        if (RIDING.equals(state)) {
            ride(boat, sea, depths, now, dt, foil, t, rudder, pump, swell, haveSwell);
        } else if (WIPEOUT.equals(state)) {
            wipeout(boat, sea, depths, now, dt);
        } else {
            paddle(boat, sea, depths, now, dt, rudder, speed);
            boat.setSurfCatch(heightM >= MIN_WAVE_M && inWindow && need > 0 ? Math.min(1, Math.max(0, along) / need) : 0);
            if (boat.getJumpLatch() > 0) {
                boat.setJumpLatch(0);
                if (now >= boat.getSurfLockUntil()) {
                    popUp(boat, now, haveSwell, heightM, t, along, need, c, slopePeak, haveSwell ? swell[6] : 0);
                }
            }
        }
        boolean flying = foil && RIDING.equals(boat.getSurfState()) && flying(boat);
        boat.setPlaning(flying);
        boat.setPumpHeld(pump);
        if (boat.getSurfNote() != null && now - boat.getSurfNoteAt() > NOTE_MS) {
            boat.setSurfNote(null);
        }
    }

    private void popUp(BoatState boat, long now, boolean haveSwell, double heightM, double t, double along,
                       double need, double c, double slopePeak, double breaking) {
        if (!haveSwell || heightM < MIN_WAVE_M) {
            note(boat, "small", now);
            boat.setSurfLockUntil(now + RETRY_LOCK_MS);
            return;
        }
        if (t > WINDOW_EARLY) {
            note(boat, "early", now);
        } else if (t < WINDOW_LATE) {
            // At the lip. On a steep face that is breaking it throws the surfer.
            if (t > OVER_THE_BACK && slopePeak >= LATE_WIPEOUT_SLOPE && breaking >= LATE_WIPEOUT_BREAK) {
                wipeoutNow(boat, now, "wipeout");
                return;
            }
            note(boat, "late", now);
        } else if (along < need) {
            note(boat, "slow", now);
        } else {
            boat.setSurfState(RIDING);
            boat.setSurfSince(now);
            boat.setSurfNote("up");
            boat.setSurfNoteAt(now);
            boat.setSpeed(Math.max(boat.getSpeed(), START_SHARE * c));
            boat.setFoilLift(0);
            return;
        }
        boat.setSurfLockUntil(now + RETRY_LOCK_MS);
        boat.setSpeed(boat.getSpeed() * FAILED_POP_KEEP); // the stroke is broken
    }

    private void paddle(BoatState boat, SeaState sea, SeaState.Depths depths, long now, double dt,
                        double rudder, double speed) {
        double throttle = clamp(boat.getThrottle(), 0, 1);
        double target = throttle * PADDLE_MAX;
        speed += (target - speed) * (target > speed ? 0.05 : 0.04);
        // The face helps a little even when prone.
        sea.gradient(boat.getX(), boat.getY(), now, depths, grad);
        double h = Math.toRadians(boat.getHeading());
        speed += -SeaState.GRAVITY * SLOPE_GAIN * PADDLE_SLOPE_SHARE * (grad[0] * Math.cos(h) + grad[1] * Math.sin(h)) * dt;
        speed = clamp(speed, 0, PADDLE_MAX * 1.5);
        double turn = PADDLE_TURN * rudder * (0.45 + 0.55 * Math.min(1, speed / PADDLE_MAX));
        double heading = norm(boat.getHeading() + turn * dt);
        double hr = Math.toRadians(heading);
        sea.carry(boat.getX(), boat.getY(), hr, BOARD_LEN, speed, now, depths, carry);
        boat.setHeading(heading);
        boat.setSpeed(speed);
        velocity[0] = Math.cos(hr) * speed + carry[0];
        velocity[1] = Math.sin(hr) * speed + carry[1];
        boat.setHeel(boat.getHeel() * 0.85);
        boat.setFoilLift(0);
    }

    private void ride(BoatState boat, SeaState sea, SeaState.Depths depths, long now, double dt, boolean foil,
                      double t, double rudder, boolean pump, double[] swell, boolean haveSwell) {
        double speed = Math.max(0, boat.getSpeed());
        double turn = RIDE_TURN * rudder * (0.55 + 0.45 * Math.min(1, speed / 2.5));
        double heading = norm(boat.getHeading() + turn * dt);
        double hr = Math.toRadians(heading);
        double breaking = haveSwell ? swell[6] : 0;
        sea.gradient(boat.getX(), boat.getY(), now, depths, grad);
        double gain = 1 + BREAK_GAIN * breaking;
        double faceAlong = grad[0] * Math.cos(hr) + grad[1] * Math.sin(hr); // + = uphill
        double slopeAlong = faceAlong * gain; // the broken wave's whitewater pushes harder
        double lift = boat.getFoilLift();
        boolean flying = foil && lift > 0.5;
        speed += -SeaState.GRAVITY * SLOPE_GAIN * slopeAlong * dt;
        double drag = flying ? FOIL_DRAG + FOIL_DRAG_SQ * speed : DRAG;
        speed -= (drag + CARVE_SCRUB * Math.abs(rudder)) * speed * dt;
        sea.carry(boat.getX(), boat.getY(), hr, BOARD_LEN, speed, now, depths, carry);
        speed += carry[2] * dt;
        if (foil) {
            if (pump && !boat.isPumpHeld() && lift > 0.5) {
                double interval = (now - boat.getPumpAt()) / 1000.0;
                double e = interval > 3 ? 0.5 : Math.exp(-Math.pow((interval - PUMP_BEST) / PUMP_BAND, 2));
                if (speed < PUMP_MAX_SPEED) {
                    speed += PUMP_KICK * e;
                }
                boat.setPumpAt(now);
                boat.setPumpEfficiency(e);
            } else if (pump && !boat.isPumpHeld()) {
                boat.setPumpAt(now);
            }
            boolean up = speed >= (lift > 0 ? FOIL_STALL : FOIL_LIFT);
            lift = up ? Math.min(1, lift + FOIL_UP_RATE * dt) : Math.max(0, lift - FOIL_DOWN_RATE * dt);
            boat.setFoilLift(lift);
        }
        speed = clamp(speed, 0, boat.getVessel().maxSpeed());
        boat.setHeading(heading);
        boat.setSpeed(speed);
        velocity[0] = Math.cos(hr) * speed + carry[0];
        velocity[1] = Math.sin(hr) * speed + carry[1];
        double heelTarget = 32 * rudder * Math.min(1, speed / 2.0);
        boat.setHeel(boat.getHeel() + (heelTarget - boat.getHeel()) * 0.2);

        // The nose digs in on the face itself (not the whitewater's push), once past the drop-in.
        double down = -faceAlong;
        boolean dropping = now - boat.getSurfSince() < DROP_GRACE_MS;
        if (!dropping && speed >= 1.0 && down >= (flying ? FOIL_NOSEDIVE_SLOPE : NOSEDIVE_SLOPE)) {
            wipeoutNow(boat, now, "wipeout");
            return;
        }
        if (foil) {
            if (lift <= 0 && speed < RIDE_MIN_SPEED) {
                endRide(boat, now, "down");
            }
        } else if (speed < RIDE_MIN_SPEED) {
            endRide(boat, now, "lost");
        } else if (!Double.isNaN(t) && t < OVER_THE_BACK && now - boat.getSurfSince() > 1000) {
            endRide(boat, now, "back");
        }
    }

    private void wipeout(BoatState boat, SeaState sea, SeaState.Depths depths, long now, double dt) {
        double speed = boat.getSpeed() * 0.9;
        double hr = Math.toRadians(boat.getHeading());
        sea.carry(boat.getX(), boat.getY(), hr, BOARD_LEN, speed, now, depths, carry);
        boat.setSpeed(speed);
        velocity[0] = Math.cos(hr) * speed + carry[0];
        velocity[1] = Math.sin(hr) * speed + carry[1];
        boat.setHeel(boat.getHeel() + (70 - boat.getHeel()) * 0.1);
        boat.setFoilLift(0);
        if (now - boat.getSurfSince() >= WIPEOUT_MS) {
            boat.setSurfState(PADDLE);
            boat.setSpeed(0);
            boat.setHeel(0);
            boat.setSurfLockUntil(now);
        }
    }

    private void wipeoutNow(BoatState boat, long now, String note) {
        boat.setSurfState(WIPEOUT);
        boat.setSurfSince(now);
        note(boat, note, now);
        boat.setFoilLift(0);
    }

    private void endRide(BoatState boat, long now, String note) {
        boat.setSurfState(PADDLE);
        boat.setSurfSince(now);
        boat.setFoilLift(0);
        boat.setHeel(0);
        note(boat, note, now);
    }

    private static void note(BoatState boat, String note, long now) {
        boat.setSurfNote(note);
        boat.setSurfNoteAt(now);
    }

    private static double clamp(double v, double lo, double hi) {
        return Double.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
    }

    private static double norm(double deg) {
        double d = deg % 360;
        return d < 0 ? d + 360 : d;
    }
}
