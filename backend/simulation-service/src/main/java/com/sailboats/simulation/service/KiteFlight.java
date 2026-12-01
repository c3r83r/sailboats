package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;

/**
 * How a kite flies on its wind window (after "ABC kitesurfingu", PZŻ 2022).
 *
 * <p>The window is a quarter sphere downwind of the rider, radius = line length.
 * Seen from behind the rider looking downwind it is a dome whose edge runs from
 * 9 o'clock over 12 (zenith) to 3 o'clock; the power zone is low in the middle.
 * Here a kite position is projected onto that view: {@code x = cos e sin a}
 * (right), {@code y = sin e} (up); the edge is the semicircle x^2 + y^2 = 1.
 *
 * <ul>
 *   <li>The kite flies where its leading edge points ({@code kiteHeading}: 0 =
 *       up to the zenith, +90 = to the rider's right, +-180 = down to the water),
 *       fast through the power zone, slowly near the edge.</li>
 *   <li>Pulling one end of the bar turns it that way; the harder, the faster.
 *       With the bar level it flies straight on to the edge of the window and
 *       climbs along it to 12, where it parks.</li>
 *   <li>Steered down into the water, it crashes.</li>
 * </ul>
 */
final class KiteFlight {

    /** Turn rate at full bar tilt, deg/s. */
    static final double TURN_RATE = 160;
    // Flying speed across the window, window radii per second.
    private static final double FLY_BASE = 0.32;
    private static final double FLY_GAIN = 1.0;
    // At the edge the kite turns along it, toward the zenith (deg/s).
    private static final double EDGE_TURN = 120;
    private static final double EDGE_R = 0.995;
    private static final double WATER_Y = 0.03;

    private KiteFlight() {
    }

    static double[] xy(double azimuthDeg, double elevationDeg) {
        double e = Math.toRadians(clamp(elevationDeg, 0, 90));
        double a = Math.toRadians(clamp(azimuthDeg, -90, 90));
        return new double[] {Math.cos(e) * Math.sin(a), Math.sin(e)};
    }

    private static void setXY(BoatState boat, double x, double y) {
        double e = Math.asin(clamp(y, 0, 1));
        double ce = Math.cos(e);
        double a = ce < 1e-6 ? 0 : Math.asin(clamp(x / ce, -1, 1));
        boat.setKiteElevation(Math.toDegrees(e));
        boat.setKiteAngle(Math.toDegrees(a));
    }

    /**
     * Autopilot: steering (-1..1) that brings the kite to the given spot; the
     * returned speed factor slows it down near the spot (small corrections).
     */
    static double[] autopilot(BoatState boat, double targetAz, double targetEl) {
        double[] p = xy(boat.getKiteAngle(), boat.getKiteElevation());
        double[] t = xy(targetAz, targetEl);
        double dx = t[0] - p[0];
        double dy = t[1] - p[1];
        double dist = Math.hypot(dx, dy);
        double desired = Math.toDegrees(Math.atan2(dx, dy));
        double psi = boat.getKiteHeading();
        double down = -Math.cos(Math.toRadians(psi)); // > 0 heading for the water
        if (p[1] - down * 0.45 < 0.2) {
            desired = 0; // about to dive into the water: pull it up first
        }
        double err = wrap(desired - psi);
        double steer = clamp(err / 35, -1, 1);
        // Small corrections near the spot, and never dive at full speed.
        double slow = clamp(dist / 0.25, 0.12, 1) * (down > 0 ? 1 - 0.5 * down : 1);
        return new double[] {steer, slow};
    }

    /**
     * One tick of flight.
     *
     * @param power      window power at the kite (1 = usual riding spot)
     * @param windFactor wind strength factor (stronger wind = faster kite)
     * @return true when the kite was flown into the water (crash)
     */
    static boolean fly(BoatState boat, double steer, double power, double windFactor, double slow, double dt) {
        double psi = boat.getKiteHeading() + TURN_RATE * clamp(steer, -1, 1) * dt;
        double speed = (FLY_BASE + FLY_GAIN * Math.min(1.2, power)) * windFactor * slow;
        double[] p = xy(boat.getKiteAngle(), boat.getKiteElevation());
        double rad = Math.toRadians(psi);
        double r0 = Math.hypot(p[0], p[1]);
        double inward = r0 < 1e-6 ? 0 : -(Math.sin(rad) * p[0] + Math.cos(rad) * p[1]) / r0;
        if (r0 > EDGE_R - 0.02 && inward < 0.2) {
            // Sliding up the edge it slows down and parks at 12 (steered back into
            // the window it picks up speed again).
            speed *= clamp((1 - p[1]) / 0.15, 0.05, 1);
        }
        double x = p[0] + Math.sin(rad) * speed * dt;
        double y = p[1] + Math.cos(rad) * speed * dt;
        double r = Math.hypot(x, y);
        if (r > EDGE_R) {
            // On the edge of the window: no power, the kite slides up toward 12.
            x *= EDGE_R / r;
            y *= EDGE_R / r;
            double tangent = Math.toDegrees(Math.atan2(x >= 0 ? -y : y, x >= 0 ? x : -x));
            psi = approachAngle(psi, tangent, EDGE_TURN * dt);
        }
        if (y < WATER_Y) {
            if (Math.cos(Math.toRadians(psi)) < -0.2) {
                return true; // dived into the water
            }
            y = WATER_Y;
        }
        setXY(boat, x, y);
        boat.setKiteHeading(wrap(psi));
        return false;
    }

    static double wrap(double deg) {
        double d = deg % 360;
        if (d > 180) d -= 360;
        if (d <= -180) d += 360;
        return d;
    }

    private static double approachAngle(double from, double to, double step) {
        double d = wrap(to - from);
        return Math.abs(d) <= step ? to : from + Math.signum(d) * step;
    }

    private static double clamp(double v, double lo, double hi) {
        if (!Double.isFinite(v)) {
            return lo;
        }
        return Math.max(lo, Math.min(hi, v));
    }
}
