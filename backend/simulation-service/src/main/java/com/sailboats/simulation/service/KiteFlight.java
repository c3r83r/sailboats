package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;

/**
 * How a kite flies on its wind window (after "ABC kitesurfingu", PZŻ 2022).
 *
 * <p>The window is a quarter sphere downwind of the rider, radius = line
 * length, and it is set by the <em>apparent</em> wind: the true wind minus the
 * board's own motion. Riding turns it away from the direction of travel by
 * {@code shift} degrees (BoatState.kiteShift), so a kite parked on the side the
 * board goes to ends up nearer the true downwind the faster it goes.
 *
 * <p>A kite flies where its leading edge points (its <em>nose</em>):
 * <ul>
 *   <li>pulling one end of the bar turns it toward that side, the faster the
 *       faster it flies; held right through, it loops (a kiteloop);</li>
 *   <li>with the bar level it flies straight on: pointed up, it climbs to the
 *       zenith; pointed at the water, it crashes;</li>
 *   <li>it travels slowly along the edge of the window and fast deep in the
 *       power zone;</li>
 *   <li>it cannot fly out of the window. At the edge it stops, turns its nose
 *       into the wind and sits there, parked: low down wingtip over wingtip, its
 *       leading edge facing into the wind, in the zenith wings level. The edge
 *       where it parks lies a little inside the geometric one, deeper with the
 *       bar pulled in (more angle of attack, more drag), so a parked kite
 *       still pulls.</li>
 * </ul>
 *
 * <p>Angles: azimuth {@code a} (deg off the true downwind, + = to the right seen
 * from behind the rider looking downwind) and elevation {@code e}. The nose
 * {@code psi} (BoatState.kiteHeading, sent as is) is measured in the kite's own
 * frame as the rider sees it: 0 = up toward the zenith, +90 = toward a larger
 * azimuth (to the right), 180 = down at the water. Vectors are (downwind,
 * right, up) unit vectors.
 */
final class KiteFlight {

    /** Flying speed (deg of the window per second at pace 1): along the edge, plus this much deep in the power zone. */
    static final double EDGE_SPEED = 30;
    static final double ZONE_SPEED = 80;
    static final double MAX_SPEED = EDGE_SPEED + ZONE_SPEED;
    // The speed follows the position in the window with this lag (s).
    private static final double SPEED_LAG = 0.3;
    /** Turn rate at full bar (deg/s): a kite hardly moving, plus this much at full speed. */
    static final double TURN_SLOW = 130;
    static final double TURN_FAST = 280;
    // The turn follows the bar with this lag (s).
    private static final double TURN_LAG = 0.12;
    // Against the edge with the bar (nearly) level the nose turns into the wind at this rate (deg/s).
    private static final double VANE_RATE = 120;
    private static final double VANE_STEER = 0.25;
    /** Parking edge: this far (deg) inside the geometric edge, plus this much more with the bar fully in. */
    static final double EDGE_INSET = 10;
    static final double EDGE_INSET_BAR = 14;
    /** The kite never goes further than this off the true downwind (behind the rider) or lower than the water. */
    static final double MAX_AZIMUTH = 88;
    static final double WATER_EL = 2;
    // Coming down onto the water faster than this (deg/s) is a crash; slower, it just touches down.
    private static final double CRASH_SINK = 8;
    // Parked from this elevation up the kite faces straight into the wind (wings level overhead);
    // from here up it is at the top edge of the window.
    private static final double ZENITH_FROM = 70;
    private static final double ZENITH_FULL = 88;
    private static final double TOP_EL = 87;
    /** The autopilot's gentlest bar: a calm kite. Only to save one heading for the water does it pull harder. */
    static final double AUTO_STEER = 0.35;
    // Autopilot: there (deg); at the edge within this; a move to the other side
    // climbs to here first; parked overhead from here; low, never turn the nose
    // through "down"; lower still with the nose down, a full bar.
    private static final double EDGE_NEAR = 3;
    private static final double EASE_EL = 12;
    private static final double PARK_BAND = 2;
    private static final double CROSS_EL = 76;
    private static final double ZENITH_PARK = 85;
    private static final double LOW_EL = 25;
    private static final double RESCUE_EL = 18;
    private static final int SUBSTEPS = 2;

    private KiteFlight() {
    }

    // ---- flying ------------------------------------------------------------------

    /**
     * Half-width (deg) of the window around the apparent downwind: the edge
     * where the kite parks, deeper inside with the bar pulled in.
     */
    static double parkingEdge(double bar) {
        return 90 - EDGE_INSET - EDGE_INSET_BAR * clamp(bar, 0, 1);
    }

    /**
     * One tick with the bar in the rider's hands.
     *
     * @param steer bar tilt, -1 (left end pulled) .. +1 (right end pulled)
     * @param shift how far the apparent wind has turned the window (deg)
     * @param edge  half-width of the window around the apparent downwind (deg)
     * @param pace  wind factor on the kite's speed (light wind = lazier kite)
     * @return true when it hit the water (crash)
     */
    static boolean fly(BoatState boat, double steer, double shift, double edge, double pace, double dt) {
        double s = clamp(steer, -1, 1);
        boolean crashed = false;
        double h = dt / SUBSTEPS;
        for (int i = 0; i < SUBSTEPS && !crashed; i++) {
            crashed = step(boat, s, shift, edge, pace, h);
        }
        boat.setKiteBarTilt(crashed ? 0 : s);
        return crashed;
    }

    /**
     * One tick of the autopilot flying the kite to (targetAz, targetEl) with a
     * gentle bar, the way a rider moves a kite calmly: out to the edge of the
     * window first, then along it (slow, little pull) up or down to the spot,
     * over the top to the other side, and parked once there. A spot inside the
     * window is flown to directly. A kite about to hit the water gets a full bar.
     *
     * @return true when it ended up in the water
     */
    static boolean flyTo(BoatState boat, double targetAz, double targetEl, double shift, double edge, double pace,
                         double dt) {
        double a = boat.getKiteAngle();
        double e = clamp(boat.getKiteElevation(), 0, 90);
        double psi = boat.getKiteHeading();
        double rel = a - shift;
        double side = rel >= 0 ? 1 : -1;
        double tSide = targetAz - shift >= 0 ? 1 : -1;
        boolean overhead = targetEl >= ZENITH_PARK;
        double atEdge = edge - Math.abs(rel);
        double climb = targetEl - e;
        double want;
        if (!overhead && tSide != side) {
            // To the other side: up along this edge, then level across the top.
            want = e >= CROSS_EL ? -side * 90 : side * (atEdge < EDGE_NEAR ? 20 : 50);
        } else if (atEdge > EDGE_NEAR && e < 80) {
            // Inside the window: out to the edge, level, easing toward the height wanted.
            want = side * (90 - clamp(climb, -25, 25));
        } else if (overhead && e >= ZENITH_PARK) {
            want = parkedNose(a, e, shift); // overhead: nose into the wind
        } else {
            // Along the edge, pressed against it, up or down toward the spot: the
            // nose levels out as it gets there, so the kite eases in and parks.
            double off = Math.max(0, Math.abs(climb) - PARK_BAND) * Math.signum(climb);
            want = side * (90 - 70 * clamp(off / EASE_EL, -1, 1));
        }
        double err = wrap(want - psi);
        if (e < LOW_EL && passesDown(psi, err)) {
            err = err > 0 ? err - 360 : err + 360; // the long way round, over the top of the turn
        }
        // Calm: a gentle bar on a slow kite, firmer on a fast one so it never runs away.
        double limit = AUTO_STEER + 0.5 * clamp(boat.getKiteSpeed() / MAX_SPEED, 0, 1);
        if (e < RESCUE_EL && Math.cos(Math.toRadians(psi)) < -0.2) {
            limit = 1; // nose toward the water, low: save it
        }
        double steer = clamp(err / 30 - boat.getKiteTurnRate() / 200, -limit, limit);
        return fly(boat, steer, shift, edge, pace, dt);
    }

    /** Parked: at the edge, nose into the wind, hardly moving. */
    static boolean isParked(BoatState boat, double shift) {
        double nose = parkedNose(boat.getKiteAngle(), boat.getKiteElevation(), shift);
        return boat.getKiteSpeed() < 8 && Math.abs(wrap(boat.getKiteHeading() - nose)) < 20;
    }

    /** Where the nose points when the kite sits parked (deg): wingtip over wingtip into the wind, overhead wings level. */
    static double parkedNose(double azimuthDeg, double elevationDeg, double shift) {
        double rel = azimuthDeg - shift;
        double low = rel >= 0 ? 90 : -90;
        double into = wrap(rel);
        double t = smoothstep(ZENITH_FROM, ZENITH_FULL, elevationDeg);
        return wrap(low + wrap(into - low) * t);
    }

    /**
     * The kite stops where it is (dropped, landed, relaunched): no speed, no
     * turn, the nose into the wind.
     */
    static void settle(BoatState boat, double shift) {
        boat.setKiteSpeed(0);
        boat.setKiteTurnRate(0);
        boat.setKiteBarTilt(0);
        boat.setKiteHeading(parkedNose(boat.getKiteAngle(), boat.getKiteElevation(), shift));
    }

    /**
     * After the kite was moved straight to a spot (sent up for a jump, held or
     * redirected in the air): its nose points the way it went, its speed is how
     * fast it went. Not moving, it sits parked.
     */
    static void followMove(BoatState boat, double fromAz, double fromEl, double shift, double dt) {
        double[] p0 = position(fromAz, fromEl);
        double[] p1 = position(boat.getKiteAngle(), boat.getKiteElevation());
        double moved = angleBetween(p0, p1);
        boat.setKiteTurnRate(0);
        boat.setKiteBarTilt(0);
        if (moved < 1e-3) {
            boat.setKiteSpeed(0);
            boat.setKiteHeading(parkedNose(boat.getKiteAngle(), boat.getKiteElevation(), shift));
            return;
        }
        boat.setKiteSpeed(moved / dt);
        // Direction of travel at the end of the move: away from where it came from.
        double[] back = tangentToward(p1, p0);
        boat.setKiteHeading(wrap(headingOf(back, boat.getKiteAngle(), boat.getKiteElevation()) + 180));
    }

    private static boolean step(BoatState boat, double steer, double shift, double edge, double pace, double h) {
        double a = boat.getKiteAngle();
        double e = clamp(boat.getKiteElevation(), 0, 90);
        double psi = boat.getKiteHeading();
        double rel = a - shift;
        double side = rel >= 0 ? 1 : -1;

        // Against the edge of the window (a side, or the top) the part of its flight
        // that points out of the window is stopped: nose straight out, it stands still.
        boolean atSide = Math.abs(rel) >= edge - 0.25 || Math.abs(a) >= MAX_AZIMUTH - 0.25;
        boolean atTop = e >= TOP_EL;
        double out = -1;
        if (atSide) {
            out = side * Math.sin(Math.toRadians(psi));
        }
        if (atTop) {
            double[] n0 = nose(a, e, psi);
            double s0 = Math.toRadians(shift);
            out = Math.max(out, -(n0[0] * Math.cos(s0) + n0[1] * Math.sin(s0))); // upwind = out over the top
        }
        double blocked = clamp(out, 0, 1);
        double along = Math.sqrt(1 - blocked * blocked);
        // Slow along the edge (and overhead), fast deep in the power zone; its
        // speed is how fast it actually goes (along the edge when pressed on it).
        double depth = clamp((edge - Math.abs(rel)) / edge, 0, 1) * Math.sqrt(Math.cos(Math.toRadians(e)));
        double target = pace * (EDGE_SPEED + ZONE_SPEED * depth) * along;
        double speed = boat.getKiteSpeed();
        speed += (target - speed) * Math.min(1, h / SPEED_LAG);

        // The bar turns it, the faster the faster it flies.
        double turnTarget = steer * pace * (TURN_SLOW + TURN_FAST * clamp(speed / MAX_SPEED, 0, 1));
        double turn = boat.getKiteTurnRate();
        turn += (turnTarget - turn) * Math.min(1, h / TURN_LAG);
        psi += turn * h;
        // Pressed against the edge with the bar (nearly) level, it turns into the wind and parks.
        if ((atSide || atTop) && out > -0.1 && Math.abs(steer) < VANE_STEER) {
            double rate = VANE_RATE * (1 - Math.abs(steer) / VANE_STEER);
            psi = approachAngle(psi, parkedNose(a, e, shift), rate * h);
        }

        // Along its nose, on the sphere (the nose carried along with it).
        double[] p = position(a, e);
        double[] n = nose(a, e, psi);
        // Along the nose; the edge then takes away the part that points out.
        double th = Math.toRadians(speed * h / Math.max(along, 0.1));
        double c = Math.cos(th);
        double s = Math.sin(th);
        double[] q = {p[0] * c + n[0] * s, p[1] * c + n[1] * s, p[2] * c + n[2] * s};
        double[] m = {n[0] * c - p[0] * s, n[1] * c - p[1] * s, n[2] * c - p[2] * s};
        double e2 = Math.toDegrees(Math.asin(clamp(q[2], -1, 1)));
        double a2 = Math.hypot(q[0], q[1]) < 1e-6 ? a : Math.toDegrees(Math.atan2(q[1], q[0]));
        if (Math.abs(a2) > MAX_AZIMUTH && e2 > 60) {
            a2 = a; // over the top it would be behind the rider: it stops in the zenith
        }
        // It cannot leave the window: no further out than its edge, never behind the rider.
        double rel2 = a2 - shift;
        if (Math.abs(rel2) > edge) {
            a2 = shift + Math.signum(rel2) * edge;
        }
        a2 = clamp(a2, -MAX_AZIMUTH, MAX_AZIMUTH);
        boolean crashed = false;
        if (e2 < WATER_EL) {
            crashed = (e - e2) / h > CRASH_SINK;
            e2 = WATER_EL;
        }
        double psi2 = headingOf(m, a2, e2);
        boat.setKiteAngle(a2);
        boat.setKiteElevation(e2);
        boat.setKiteHeading(wrap(psi2));
        boat.setKiteSpeed(crashed ? 0 : speed);
        boat.setKiteTurnRate(crashed ? 0 : turn);
        return crashed;
    }

    // ---- the window as vectors (downwind, right, up) --------------------------------

    static double[] position(double azimuthDeg, double elevationDeg) {
        double a = Math.toRadians(azimuthDeg);
        double e = Math.toRadians(elevationDeg);
        return new double[] {Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)};
    }

    /** Up toward the zenith in the kite's own frame (along its meridian). */
    private static double[] upward(double azimuthDeg, double elevationDeg) {
        double a = Math.toRadians(azimuthDeg);
        double e = Math.toRadians(elevationDeg);
        return new double[] {-Math.sin(e) * Math.cos(a), -Math.sin(e) * Math.sin(a), Math.cos(e)};
    }

    /** Toward a larger azimuth (to the right, level). */
    private static double[] sideways(double azimuthDeg) {
        double a = Math.toRadians(azimuthDeg);
        return new double[] {-Math.sin(a), Math.cos(a), 0};
    }

    /** The nose as a vector, from its angle in the kite's frame. */
    static double[] nose(double azimuthDeg, double elevationDeg, double psiDeg) {
        double[] u = upward(azimuthDeg, elevationDeg);
        double[] r = sideways(azimuthDeg);
        double c = Math.cos(Math.toRadians(psiDeg));
        double s = Math.sin(Math.toRadians(psiDeg));
        return new double[] {u[0] * c + r[0] * s, u[1] * c + r[1] * s, u[2] * c + r[2] * s};
    }

    /** Angle (deg) of a direction in the kite's frame at (azimuth, elevation). */
    private static double headingOf(double[] v, double azimuthDeg, double elevationDeg) {
        double[] u = upward(azimuthDeg, elevationDeg);
        double[] r = sideways(azimuthDeg);
        return Math.toDegrees(Math.atan2(dot(v, r), dot(v, u)));
    }

    private static double[] tangentToward(double[] p, double[] w) {
        double k = dot(w, p);
        return new double[] {w[0] - k * p[0], w[1] - k * p[1], w[2] - k * p[2]};
    }

    /** Great-circle distance (deg). */
    static double angleBetween(double[] p, double[] q) {
        double cross = Math.hypot(Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2]),
            p[0] * q[1] - p[1] * q[0]);
        return Math.toDegrees(Math.atan2(cross, dot(p, q)));
    }

    /** Does turning the nose by {@code delta} from {@code from} sweep it through "straight down"? */
    private static boolean passesDown(double from, double delta) {
        for (double k = 0.2; k < 1.0; k += 0.2) {
            if (Math.cos(Math.toRadians(from + delta * k)) < -0.85) {
                return true;
            }
        }
        return false;
    }

    // ---- old window view (tests, HUD maths) -------------------------------------------

    /** The window seen from behind the rider looking downwind: x right, y up; its edge is the unit semicircle. */
    static double[] xy(double azimuthDeg, double elevationDeg) {
        double e = Math.toRadians(clamp(elevationDeg, 0, 90));
        double a = Math.toRadians(clamp(azimuthDeg, -90, 90));
        return new double[] {Math.cos(e) * Math.sin(a), Math.sin(e)};
    }

    static double wrap(double deg) {
        double d = deg % 360;
        if (d > 180) d -= 360;
        if (d <= -180) d += 360;
        return d;
    }

    private static double approachAngle(double from, double to, double step) {
        double d = wrap(to - from);
        if (Math.abs(d) <= step) {
            return to;
        }
        return from + Math.signum(d) * step;
    }

    private static double dot(double[] u, double[] v) {
        return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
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
