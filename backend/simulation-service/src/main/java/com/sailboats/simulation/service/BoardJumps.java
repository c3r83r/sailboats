package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;

/**
 * Jumps on boards, modelled on how riders actually do them.
 *
 * <p><b>Kite - popping by sending the kite through the zenith.</b> Ride fast
 * across or slightly upwind so the board's edge loads up (tension against the
 * kite), then send the kite quickly from about 10/2 o'clock up to 12. As it
 * climbs through ~70 degrees the edge releases and the rider pops. Holding the
 * kite overhead (bar in) gives lift and hang time and makes the kite a
 * parachute on the way down. Redirecting it forward, to the side you travel,
 * just before touchdown gives a soft landing that keeps the speed. Kept at 12
 * all the way down is the forgiving "helicopter" landing: safe but slow.
 * Redirected too early, too low, or to the wrong side: the rider drops hard.
 *
 * <p><b>Windsurf - popping off a wave.</b> Planing into an oncoming wave face,
 * the face is a ramp; popping on it launches the board, higher the faster and
 * steeper. Without a wave it is only a chop hop. In the air, sheeting in gives
 * a little lift and lifts the nose, pushing the mast forward (rake to the bow)
 * levels the board. Tail first (or flat-ish) is clean, flat is a slap that
 * kills the speed, nose first is a catapult.
 */
final class BoardJumps {

    enum Landing {
        CLEAN("clean", 0.95),
        STALL("stall", 0.35),
        FLAT("flat", 0.6),
        HARD("hard", 0.5),
        CRASH("crash", 0),
        CATAPULT("catapult", 0);

        final String id;
        final double keepSpeed;

        Landing(String id, double keepSpeed) {
            this.id = id;
            this.keepSpeed = keepSpeed;
        }

        boolean crashed() {
            return this == CRASH || this == CATAPULT;
        }
    }

    static final double G = 9.81;
    private static final double DT = 0.05;
    /** Board speed: game units/s -> m/s (HUD knots x 0.514). */
    private static final double MPS_PER_UNIT = 4.0 * 0.5144;
    /** One world unit is roughly five metres (a sloop is ~1.5 units). */
    private static final double M_PER_UNIT = 5.0;
    private static final double MAX_HEIGHT = 22;
    /** How long the landing verdict stays in the snapshot (HUD toast). */
    static final long LANDING_SHOW_MS = 3500;
    /** A jump press is remembered this many ticks (timing a wave face). */
    static final int JUMP_LATCH_TICKS = 6;

    // Kite.
    static final double SEND_RATE = 140; // deg/s: a quick, committed send
    static final double POP_ELEVATION = 70;
    private static final double KITE_POP_BASE = 1.5;
    private static final double KITE_POP_GAIN = 7.0;
    private static final double KITE_HANG_MAX = 0.72;
    private static final double REDIRECT_ELEVATION = 45;
    private static final double REDIRECT_AZIMUTH = 55;
    private static final double KITE_CRASH_IMPACT = 7.5;

    // Windsurf.
    static final double WS_MIN_SPEED = 1.6; // has to be planing
    private static final double WS_POP = 2.2; // chop hop off flat water
    private static final double WAVE_STEEPNESS = 3.0;
    private static final double MAX_RAMP_SLOPE = 0.7;
    private static final double WAVE_SPREAD = 0.55;
    private static final double RAMP_KICK = 1.2; // ramp + the rider's own pop off the tail
    private static final double NOSE_DROP = 14; // deg/s
    private static final double RAKE_PITCH = 45; // deg/s at full rake
    private static final double SHEET_PITCH = 12;
    private static final double WS_CRASH_IMPACT = 10;

    private BoardJumps() {
    }

    // ---- Waves --------------------------------------------------------------

    /**
     * Slope of the wave face under the board along its heading (rise per metre,
     * 0 = flat or going down a back). Wind waves travel downwind with a deep
     * water wavelength from their period; a board heading out meets the faces.
     */
    static double rampSlope(double x, double y, double heading, double windDir, double waveHeight, long now) {
        double h = Math.max(0, waveHeight);
        if (h < 0.05) {
            return 0;
        }
        double period = wavePeriod(h);
        double k = 2 * Math.PI / (1.56 * period * period);
        double omega = 2 * Math.PI / period;
        double w = Math.toRadians(windDir);
        double s = (x * Math.cos(w) + y * Math.sin(w)) * M_PER_UNIT; // metres downwind
        double t = (now % 3_600_000L) / 1000.0;
        double phase = k * s - omega * t;
        double along = Math.cos(Math.toRadians(heading - windDir)); // +1 running downwind
        // A wind sea is short-crested (directions spread by ~35 degrees), so even
        // a beam reach meets faces at an angle.
        double crossing = Math.max(Math.abs(along), WAVE_SPREAD);
        double slope = 0.5 * h * k * Math.cos(phase) * crossing * WAVE_STEEPNESS * (along >= 0 ? 1 : -1);
        return Math.max(0, Math.min(MAX_RAMP_SLOPE, slope));
    }

    /** Deep-water period of the local wind sea (s), from its height (m). */
    static double wavePeriod(double waveHeight) {
        return 2.0 + 2.2 * Math.sqrt(Math.max(0, waveHeight));
    }

    /** Ramp strength 0..1 for the HUD. */
    static double rampLevel(double slope) {
        return Math.min(1, slope / 0.45);
    }

    // ---- Kite ---------------------------------------------------------------

    /**
     * Edge tension: builds when riding fast across or upwind of the kite and
     * carving upwind, fades otherwise.
     *
     * @param rel  heading vs. downwind, degrees (+-90 = across the wind)
     * @param turn current turn rate, deg/s
     */
    static void loadEdge(BoatState boat, double rel, double turn, double speed, boolean rigUp) {
        double across = clamp((Math.abs(rel) - 40) / 40, 0, 1);
        double fast = clamp(speed / 3.0, 0, 1);
        boolean carvingUp = turn * Math.signum(rel) > 5;
        double target = rigUp ? across * fast * (carvingUp ? 1.0 : 0.7) : 0;
        double rate = target > boat.getEdge() ? 1.2 : 2.0;
        boat.setEdge(moveToward(boat.getEdge(), target, rate * DT));
    }

    /** A send from 10/2 o'clock on the side you travel pops best. */
    static double sendQuality(double kiteAngle, double kiteElevation, double rel) {
        double side = rel >= 0 ? 1 : -1;
        double onSide = kiteAngle * side >= -10 ? 1.0 : 0.5;
        double fromHeight = kiteElevation >= 25 && kiteElevation <= 65 ? 1.0 : 0.6;
        return onSide * fromHeight;
    }

    /** The kite passed ~70 degrees on its way up: release the edge and pop. */
    static boolean kitePop(BoatState boat, long now, double windUnits, double bar) {
        if (boat.getEdge() < 0.1) {
            return false; // no edge, no pop: the kite just climbs to the zenith
        }
        double wind = clamp(windUnits / 2.5, 0.4, 1.4);
        double vz = KITE_POP_BASE + KITE_POP_GAIN * boat.getEdge() * boat.getSendQuality() * wind * bar;
        start(boat, now, vz, 0);
        return true;
    }

    /**
     * One airborne tick of a kiter. Held jump = kite parked at 12 (lift, hang
     * time, slow descent); released = kite redirected forward to land.
     *
     * @return the landing, or null while still in the air
     */
    static Landing flyKite(BoatState boat, double rel, double windUnits, double edgeDeg, double lead) {
        double side = rel >= 0 ? 1 : -1;
        double targetAz;
        double targetEl;
        if (boat.isJumpHeld()) {
            targetAz = 0;
            targetEl = 90;
        } else {
            double pos = boat.getKitePosTarget();
            targetAz = Math.abs(pos) > 0.2 ? pos * edgeDeg : side * REDIRECT_AZIMUTH;
            targetEl = REDIRECT_ELEVATION;
        }
        double step = SEND_RATE * DT;
        boat.setKiteAngle(moveToward(boat.getKiteAngle(), targetAz, step));
        boat.setKiteElevation(moveToward(boat.getKiteElevation(), targetEl, step));

        double bar = 0.3 + 0.7 * clamp(boat.getSailTrim(), 0, 1);
        double wind = clamp(windUnits / 2.5, 0.4, 1.4);
        double up = Math.sin(Math.toRadians(boat.getKiteElevation()));
        double lift = clamp(KITE_HANG_MAX * wind * bar * up * up, 0, 0.85);
        double vz = boat.getJumpVz() - G * (1 - lift) * DT;
        // The kite overhead is a parachute: the descent eases toward a terminal speed.
        double terminal = 2.5 + 7.0 * (1 - up * up * bar);
        if (vz < -terminal) {
            vz += (-terminal - vz) * Math.min(1, 2.0 * DT);
        }
        if (!advance(boat, vz)) {
            return null;
        }
        double impact = -vz;
        double match = Math.cos(Math.toRadians(boat.getKiteAngle() - rel * lead));
        if (impact > KITE_CRASH_IMPACT) {
            return Landing.CRASH;
        }
        if (boat.getKiteElevation() >= 78) {
            return Landing.STALL;
        }
        if (match > 0.55 && boat.getKiteElevation() >= 20) {
            return Landing.CLEAN;
        }
        return Landing.CRASH;
    }

    // ---- Windsurf -----------------------------------------------------------

    /**
     * Pop the tail on a wave face (ramp) or, without one, a small chop hop. The
     * face rushes at a board heading out (wave speed adds to board speed), so
     * jumps on the way out go much higher than off a wave back on the way in.
     */
    static void windsurfPop(BoatState boat, long now, double slope, double waveHeight, double heading, double windDir) {
        double v = boat.getSpeed() * MPS_PER_UNIT;
        double celerity = 1.56 * wavePeriod(waveHeight);
        double along = Math.cos(Math.toRadians(heading - windDir));
        double crossing = Math.max(Math.abs(along), WAVE_SPREAD);
        // Heading out or across, the faces come at you; running with them you overtake their backs.
        double closing = Math.max(v * 0.5, along < 0.25 ? v + celerity * crossing : v - celerity * crossing);
        double angle = Math.atan(Math.max(0, slope));
        double vz = WS_POP + closing * Math.sin(angle) * RAMP_KICK;
        start(boat, now, vz, Math.toDegrees(angle) * 1.2 + 8);
    }

    /**
     * One airborne tick of a windsurfer: the sheet gives a little lift and nose
     * lift, the rig rake trims the board's pitch (mast forward = nose down).
     */
    static Landing flyWindsurf(BoatState boat, double windUnits) {
        double sheet = clamp(boat.getHeelLoad(), 0, 1); // how hard the sail is sheeted in
        double wind = clamp(windUnits / 2.5, 0.3, 1.3);
        double lift = 0.18 * sheet * wind;
        double vz = boat.getJumpVz() - G * (1 - lift) * DT;
        double pitchRate = -NOSE_DROP + RAKE_PITCH * boat.getRake() + SHEET_PITCH * (sheet - 0.5);
        boat.setJumpPitch(clamp(boat.getJumpPitch() + pitchRate * DT, -60, 80));
        if (!advance(boat, vz)) {
            return null;
        }
        double pitch = boat.getJumpPitch();
        if (-vz > WS_CRASH_IMPACT || pitch > 38) {
            return Landing.CRASH;
        }
        if (pitch < -8) {
            return Landing.CATAPULT;
        }
        if (pitch < 0) {
            return Landing.FLAT;
        }
        if (pitch > 22) {
            return Landing.HARD;
        }
        return Landing.CLEAN;
    }

    // ---- Shared -------------------------------------------------------------

    private static void start(BoatState boat, long now, double vz, double pitch) {
        boat.setAirborne(true);
        boat.setJumpZ(0.02);
        boat.setJumpVz(vz);
        boat.setJumpPitch(pitch);
        boat.setJumpPeak(0);
        boat.setJumpStartAt(now);
        boat.setEdge(0);
        boat.setRamp(0);
    }

    /** Integrates height; true when the board is back on the water. */
    private static boolean advance(BoatState boat, double vz) {
        double z = Math.min(MAX_HEIGHT, boat.getJumpZ() + vz * DT);
        if (z >= MAX_HEIGHT) {
            vz = Math.min(vz, 0);
        }
        boat.setJumpVz(vz);
        boat.setJumpPeak(Math.max(boat.getJumpPeak(), z));
        if (z <= 0 && vz < 0) {
            boat.setJumpZ(0);
            return true;
        }
        boat.setJumpZ(Math.max(0, z));
        return false;
    }

    /** Touchdown: record the jump, keep or lose the speed, or crash. */
    static void land(BoatState boat, long now, Landing landing) {
        boat.setAirborne(false);
        boat.setJumpZ(0);
        boat.setJumpVz(0);
        boat.setJumpPitch(0);
        boat.setLastJumpHeight(boat.getJumpPeak());
        boat.setLastJumpAir((now - boat.getJumpStartAt()) / 1000.0);
        boat.setLastLanding(landing.id);
        boat.setLandingAt(now);
        if (landing.crashed()) {
            boat.setCapsized(true);
            boat.setCapsizedAt(now);
            boat.setSpeed(0);
            boat.setRigDown(true);
            boat.setKiteUp(false);
        } else {
            // Only landed jumps count, as in competition scoring.
            boat.setBestJump(Math.max(boat.getBestJump(), boat.getJumpPeak()));
            boat.setSpeed(boat.getSpeed() * landing.keepSpeed);
        }
    }

    /** Clears any jump in progress (respawn, vessel switch). */
    static void reset(BoatState boat) {
        boat.setAirborne(false);
        boat.setJumpZ(0);
        boat.setJumpVz(0);
        boat.setJumpPitch(0);
        boat.setJumpLatch(0);
        boat.setKiteSending(false);
        boat.setEdge(0);
        boat.setRamp(0);
    }

    static double clamp(double v, double lo, double hi) {
        if (!Double.isFinite(v)) {
            return lo;
        }
        return Math.max(lo, Math.min(hi, v));
    }

    static double moveToward(double value, double target, double step) {
        if (Math.abs(target - value) <= step) {
            return target;
        }
        return value + Math.signum(target - value) * step;
    }
}
