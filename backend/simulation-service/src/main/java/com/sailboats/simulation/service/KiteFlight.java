package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;

/**
 * How a kite moves on its wind window (after "ABC kitesurfingu", PZŻ 2022).
 *
 * <p>The window is a quarter sphere downwind of the rider, radius = line length.
 * Seen from behind the rider looking downwind it is a dome whose edge runs from
 * 9 o'clock over 12 (zenith) to 3 o'clock; the power zone is low in the middle.
 * A kite position is projected onto that view: {@code x = cos e sin a} (right),
 * {@code y = sin e} (up); the edge is the semicircle x^2 + y^2 = 1. On that disc
 * the kite has a <em>clock angle</em> (0 = 12 o'clock, -90 = 9, +90 = 3) and a
 * <em>radius</em> (1 = on the edge, less = deeper in the window, more pull).
 *
 * <p>A real kite is flown with small, deliberate movements: parked, it simply
 * stays where it is; steered, it travels along the window at a walking pace of
 * a few tens of degrees per second and eases in and out of every move. Flung
 * about, it would load the lines hard enough to hurt the rider. So:
 *
 * <ul>
 *   <li>Pulling one end of the bar walks the kite that way round the clock
 *       (left end: toward 9, right end: toward 3), slowly speeding up and
 *       slowing down. With the bar level it holds its place.</li>
 *   <li>At 12 it sits on the edge, overhead, with no pull; brought down either
 *       side it settles a little inside the window where it pulls. A kite on
 *       the move dips slightly deeper (the power stroke).</li>
 *   <li>The autopilot flies it to a given spot the same calm way; a long move
 *       (a change of tack) goes high over the top instead of cutting through
 *       the power zone.</li>
 *   <li>Steered down into the water, it crashes.</li>
 * </ul>
 */
final class KiteFlight {

    /** Clock rate at full bar tilt, deg/s: 9 to 12 o'clock takes a good two seconds. */
    static final double CLOCK_RATE = 40;
    /** The autopilot never hurries more than this, deg/s. */
    static final double AUTO_RATE = 36;
    // The clock rate follows the bar with this lag (s): no jerks.
    private static final double RATE_LAG = 0.35;
    // Autopilot: commanded rate per degree of clock error (1/s), i.e. it eases
    // into its spot over the last ~20 degrees.
    private static final double AUTO_GAIN = 1.5;
    // Depth settles with this lag (s), never faster than this (radii/s).
    private static final double DEPTH_LAG = 0.6;
    private static final double DEPTH_RATE = 0.45;
    /** Hand-flown kite: how far inside the edge it rides once off the top of the window. */
    static final double RIDE_DEPTH = 0.25;
    private static final double RIDE_DEPTH_CLOCK = 35;
    // A moving kite dips deeper by up to this (power stroke).
    private static final double STROKE_DEPTH = 0.10;
    // Long autopilot moves (a change of side) travel up here, high over the top:
    // out of the power zone, but still pulling enough to carry the board through.
    private static final double TRAVEL_R = 0.90;
    private static final double TRAVEL_NEAR = 10;
    private static final double TRAVEL_FAR = 32;
    private static final double EDGE_R = 0.995;
    private static final double MIN_R = 0.45;
    private static final double WATER_Y = 0.03;
    // The leading edge swings this far toward the direction of travel at full rate (deg).
    private static final double NOSE_SWING = 75;

    private KiteFlight() {
    }

    static double[] xy(double azimuthDeg, double elevationDeg) {
        double e = Math.toRadians(clamp(elevationDeg, 0, 90));
        double a = Math.toRadians(clamp(azimuthDeg, -90, 90));
        return new double[] {Math.cos(e) * Math.sin(a), Math.sin(e)};
    }

    /** Clock angle (deg, 0 = 12 o'clock, + = right) of a window spot. */
    static double clockOf(double azimuthDeg, double elevationDeg) {
        double[] p = xy(azimuthDeg, elevationDeg);
        return Math.hypot(p[0], p[1]) < 1e-6 ? 0 : Math.toDegrees(Math.atan2(p[0], p[1]));
    }

    private static void setXY(BoatState boat, double x, double y) {
        double e = Math.asin(clamp(y, 0, 1));
        double ce = Math.cos(e);
        double a = ce < 1e-6 ? 0 : Math.asin(clamp(x / ce, -1, 1));
        boat.setKiteElevation(Math.toDegrees(e));
        boat.setKiteAngle(Math.toDegrees(a));
    }

    /**
     * One tick with the bar in the rider's hands.
     *
     * @param steer bar tilt, -1 (left end pulled) .. +1 (right end pulled)
     * @param pace  wind factor on the kite's speed (light wind = lazier kite)
     * @return true when the kite was steered into the water (crash)
     */
    static boolean steer(BoatState boat, double steer, double pace, double dt) {
        double s = clamp(steer, -1, 1);
        double clock = clockOf(boat.getKiteAngle(), boat.getKiteElevation());
        double depth = RIDE_DEPTH * smoothstep(0, RIDE_DEPTH_CLOCK, Math.abs(clock));
        return move(boat, s * CLOCK_RATE * pace, 1 - depth, true, dt);
    }

    /**
     * One tick of the autopilot flying the kite to a window spot.
     *
     * @return true when the kite ended up in the water (only when sent there)
     */
    static boolean flyTo(BoatState boat, double targetAz, double targetEl, double pace, double dt) {
        double[] t = xy(targetAz, targetEl);
        double targetR = clamp(Math.hypot(t[0], t[1]), MIN_R, EDGE_R);
        double targetClock = Math.hypot(t[0], t[1]) < 1e-6 ? 0 : Math.toDegrees(Math.atan2(t[0], t[1]));
        double clock = clockOf(boat.getKiteAngle(), boat.getKiteElevation());
        double err = targetClock - clock;
        double rate = clamp(AUTO_GAIN * err, -AUTO_RATE, AUTO_RATE) * pace;
        // Far from its spot the kite travels near the edge (over the top on a
        // change of side) and only dives in to its depth at the end.
        double travel = smoothstep(TRAVEL_NEAR, TRAVEL_FAR, Math.abs(err));
        double r = targetR + (Math.max(targetR, TRAVEL_R) - targetR) * travel;
        return move(boat, rate, r, false, dt);
    }

    /**
     * Advances the kite: the clock rate eases toward the commanded one, the
     * radius toward the wanted one; the leading edge points out along the window
     * ("into the wind") and swings toward the way the kite travels.
     */
    private static boolean move(BoatState boat, double wantedRate, double wantedR, boolean stroke, double dt) {
        double[] p = xy(boat.getKiteAngle(), boat.getKiteElevation());
        double r = clamp(Math.hypot(p[0], p[1]), MIN_R, EDGE_R);
        double clock = Math.hypot(p[0], p[1]) < 1e-6 ? 0 : Math.toDegrees(Math.atan2(p[0], p[1]));

        double rate = boat.getKiteClockRate();
        rate += (wantedRate - rate) * Math.min(1, dt / RATE_LAG);
        if (Math.abs(rate) < 0.02 && wantedRate == 0) {
            rate = 0;
        }
        double nextClock = clock + rate * dt;

        double share = Math.min(1, Math.abs(rate) / CLOCK_RATE);
        double targetR = clamp(wantedR - (stroke ? STROKE_DEPTH * share : 0), MIN_R, EDGE_R);
        double step = (targetR - r) * Math.min(1, dt / DEPTH_LAG);
        r += clamp(step, -DEPTH_RATE * dt, DEPTH_RATE * dt);

        double rad = Math.toRadians(nextClock);
        double x = r * Math.sin(rad);
        double y = r * Math.cos(rad);
        boolean crashed = false;
        if (y < WATER_Y) {
            if (rate * Math.signum(nextClock) > 2) {
                crashed = true; // still being flown downward: into the water
            }
            // Otherwise it skims the surface at the edge and stops there.
            double limit = Math.toDegrees(Math.acos(clamp(WATER_Y / r, -1, 1)));
            nextClock = Math.signum(nextClock) * limit;
            rad = Math.toRadians(nextClock);
            x = r * Math.sin(rad);
            y = WATER_Y;
            rate = 0;
        }
        setXY(boat, x, y);
        boat.setKiteClockRate(crashed ? 0 : rate);
        boat.setKiteHeading(wrap(nextClock + NOSE_SWING * clamp(rate / CLOCK_RATE, -1, 1)));
        return crashed;
    }

    /** The kite stops where it is (dropped, landed, taken over by a jump). */
    static void settle(BoatState boat) {
        boat.setKiteClockRate(0);
        boat.setKiteHeading(clockOf(boat.getKiteAngle(), boat.getKiteElevation()));
    }

    static double wrap(double deg) {
        double d = deg % 360;
        if (d > 180) d -= 360;
        if (d <= -180) d += 360;
        return d;
    }

    private static double smoothstep(double e0, double e1, double x) {
        double t = clamp((x - e0) / (e1 - e0), 0, 1);
        return t * t * (3 - 2 * t);
    }

    private static double clamp(double v, double lo, double hi) {
        if (!Double.isFinite(v)) {
            return lo;
        }
        return Math.max(lo, Math.min(hi, v));
    }
}
