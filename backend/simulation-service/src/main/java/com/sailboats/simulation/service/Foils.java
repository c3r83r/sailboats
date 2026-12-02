package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;

/**
 * Hydrofoils, shared by every foiling craft (the windfoil, the kitefoil, the
 * wingfoil, the Moth, the foiling catamaran and the foiling trimaran).
 *
 * <p>A foil's lift grows with the square of the speed. In the water the foil
 * only drags, less and less as it takes the weight off the hull on the way to
 * the take-off speed, so the craft either slogs along slower than its non-foil
 * sibling or, given enough wind (or a few pump strokes), runs away up to the
 * take-off. Above it the craft rises over a few seconds to its ride height and
 * flies with the hull clear of the water: far less drag, so it is much faster
 * and keeps flying in a lighter wind than it took to get up. It comes down only
 * below a lower touchdown speed (hysteresis) and settles back into the water.
 *
 * <p>Flying, it ignores the waves lower than its clearance: no wave drag, no
 * push down a face and no carry by the water's own motion (LakeWorld.rideWaves
 * takes {@link #waveShare}); bigger waves still reach the hull.
 *
 * <p>The flight control (the rider's feet, the Moth's wand, the big boats'
 * flight controllers) trims the foil for the speed the craft has, with a lag:
 * a sudden surge of speed (a gust, bearing away hard, a kite looped through the
 * power zone, the nose pitched up) lifts the craft above its ride height, and
 * too high the foil breaks the surface - a breach, and it crashes down. Turning
 * hard while flying ventilates the foil (air drawn down its low-pressure side)
 * until it lets go: a splash-down with a big loss of speed. Riding into water
 * too shallow for the foil, it strikes the bottom. A breach throws a rider off
 * the board and capsizes the Moth and the cat (it pitchpoles); the trimaran is
 * too big for that and only buries its bows.
 *
 * <p>Speeds are world units per second (x4 = HUD knots), heights metres.
 */
final class Foils {

    /**
     * @param takeoff    speed (u/s) from which the foil carries the craft clear of the water
     * @param touchdown  speed (u/s) below which a flying craft settles back into the water
     * @param rideHeight height (m) of the board's / hull's bottom above the water, flying level
     * @param riseTime   seconds from the water up to the ride height
     * @param fly        drive factor while flying (the hull out of the water: little drag)
     * @param slog       drive factor in the water, foil and all, at a standstill
     * @param safeTurn   deg/s it may turn while flying before the foil starts to ventilate
     * @param trimLag    seconds the flight control takes to follow a change of speed
     * @param breach     height (m) at which the foil breaks the surface
     * @param kept       share of the speed kept by a splash-down
     * @param clearance  waves lower than this (m) pass under the craft at its ride height
     * @param capsizes   a breach capsizes it (boards: the rider falls; the Moth, the cat)
     */
    record Spec(double takeoff, double touchdown, double rideHeight, double riseTime, double fly, double slog,
                double safeTurn, double trimLag, double breach, double kept, double clearance, boolean capsizes) {
    }

    /** Splash-downs (sent to the clients while shown). */
    static final String BREACH = "breach";
    static final String VENTILATED = "ventilated";
    static final String GROUNDED = "grounded";
    static final String NOSEDIVE = "nosedive";

    /** How long a splash-down is shown (ms). */
    static final long SPLASH_SHOW_MS = 2500;
    /** One pump stroke at most this often (ms), shown as pumping this long. */
    static final long PUMP_STROKE_MS = 280;
    static final long PUMP_SHOW_MS = 400;
    /** Speed (u/s) a full pump stroke adds before the take-off; flying, a share of it. */
    static final double PUMP_KICK = 0.12;
    static final double PUMP_ON_FOIL = 0.5;
    /** How much the height overshoots the ride height per unit of lift above the weight. */
    static final double HEIGHT_GAIN = 1.5;
    /** Lowest and highest the height target goes (x ride height). */
    static final double LOW_RIDE = 0.3;
    static final double HIGH_RIDE = 2.0;
    /** Nose-up trim (rig / wing raked aft) adds this much lift at full rake. */
    static final double PITCH_LIFT = 0.8;
    /** Ventilation per second per unit of turn rate beyond the safe one, and its recovery per second. */
    static final double VENT_RATE = 3.0;
    static final double VENT_RECOVER = 1.5;
    /** Sinking back into the water after a landing takes this long (s); a splash-down is at once. */
    static final double SETTLE_S = 0.8;
    /** Speed kept when the foil strikes the bottom, and the damage a nosedive does to the big trimaran. */
    static final double GROUND_KEPT = 0.35;
    static final double NOSEDIVE_DAMAGE = 6.0;

    private static final Spec WINDFOIL = new Spec(1.1, 0.8, 0.6, 1.2, 2.8, 0.85, 70, 0.8, 0.95, 0.45, 0.6, true);
    private static final Spec KITEFOIL = new Spec(1.0, 0.7, 0.7, 1.0, 2.0, 0.8, 75, 0.8, 1.05, 0.45, 0.7, true);
    private static final Spec WINGFOIL = new Spec(1.0, 0.7, 0.6, 1.2, 2.8, 0.6, 65, 0.8, 0.95, 0.5, 0.6, true);
    private static final Spec MOTH = new Spec(1.2, 0.85, 1.0, 1.2, 2.4, 0.8, 45, 1.0, 1.5, 0.4, 1.0, true);
    private static final Spec FOILCAT = new Spec(2.4, 1.7, 1.2, 2.0, 2.0, 0.85, 35, 1.0, 1.8, 0.4, 1.2, true);
    private static final Spec FOILTRI = new Spec(3.5, 2.6, 2.5, 4.0, 1.5, 0.9, 14, 2.0, 3.6, 0.5, 2.5, false);

    private Foils() {
    }

    /** The foil of a vessel, or null for one without. */
    static Spec spec(VesselClass v) {
        if (v == null) {
            return null;
        }
        return switch (v) {
            case WINDFOIL -> WINDFOIL;
            case KITEFOIL -> KITEFOIL;
            case WINGFOIL -> WINGFOIL;
            case MOTH -> MOTH;
            case FOILCAT -> FOILCAT;
            case FOILTRI -> FOILTRI;
            default -> null;
        };
    }

    /** Lift on the foil as a share of the weight at this speed (1 at the take-off speed). */
    static double liftShare(Spec s, double speed) {
        double u = Double.isFinite(speed) ? Math.max(0, speed) / s.takeoff() : 0;
        return u * u;
    }

    /**
     * Drive factor at this speed: flying, the hull is out of the water; in the
     * water the foil drags, less and less as it takes the weight off the hull
     * (the more it lifts, the less hull is left in the water). 1 for any craft
     * without a foil.
     */
    static double drive(BoatState boat, double speed) {
        Spec s = spec(boat.getVessel());
        if (s == null) {
            return 1.0;
        }
        if (boat.isFoiling()) {
            return s.fly();
        }
        double lift = Math.min(1, liftShare(s, speed));
        return s.slog() + (s.fly() - s.slog()) * lift * lift;
    }

    /**
     * Share of the waves' effect (drag, push and carry) the craft still feels: 1
     * in the water, 0 flying over waves lower than its clearance (it grows with
     * the height on the way up), up to 1 again for waves twice as high.
     */
    static double waveShare(BoatState boat, double waveHeight) {
        Spec s = spec(boat.getVessel());
        if (s == null || !boat.isFoiling()) {
            return 1.0;
        }
        double clear = s.clearance() * clamp(boat.getRideHeight() / s.rideHeight(), 0, 1);
        if (clear <= 0.01) {
            return 1.0;
        }
        double waves = Double.isFinite(waveHeight) ? Math.max(0, waveHeight) : 0;
        return clamp((waves - clear) / clear, 0, 1);
    }

    /**
     * One tick of flight: the take-off, the ride height, the landing and the
     * mistakes. Call it with the speed through the water this tick ended with.
     *
     * @param turnRate how fast the craft is turning (deg/s)
     * @param pitch    the rider's nose-up (+) / nose-down (-) trim, -1..1 (the rig / wing raked aft / forward)
     * @param canFly   up and sailing: the rig / sails drawing, not ashore, capsized or at anchor
     * @param deep     the water is deep enough for the foil
     * @return the splash-down that ended the flight this tick (BREACH, VENTILATED, GROUNDED), else null
     */
    static String fly(BoatState boat, double speed, double turnRate, double pitch, boolean canFly, boolean deep,
                      double dt, long now) {
        Spec s = spec(boat.getVessel());
        if (s == null) {
            return null;
        }
        double v = Double.isFinite(speed) ? Math.max(0, speed) : 0;
        double h = Double.isFinite(boat.getRideHeight()) ? boat.getRideHeight() : 0;
        double climb = s.rideHeight() / s.riseTime();
        if (!boat.isFoiling()) {
            // In the water: settle back, the flight control waits for the speed.
            boat.setRideHeight(Math.max(0, h - s.rideHeight() / SETTLE_S * dt));
            boat.setFoilTrimSpeed(v);
            boat.setFoilVent(0);
            if (canFly && deep && v >= s.takeoff()) {
                boat.setFoiling(true);
                boat.setFoilClimbing(true);
            }
            return null;
        }
        if (!canFly || v < s.touchdown()) {
            // Too slow (or the rig let go): it sinks back onto the hull and sails on in the water.
            boat.setFoiling(false);
            boat.setFoilClimbing(false);
            boat.setRideHeight(Math.max(0, h - s.rideHeight() / SETTLE_S * dt));
            return null;
        }
        if (!deep) {
            return splash(boat, GROUNDED, now);
        }
        // Climbing out after the take-off the rider (wand, controller) holds it
        // level as it speeds up; from the ride height on, the trim follows the
        // speed with a lag, and the lift that the lag leaves over moves the height.
        double ref = Double.isFinite(boat.getFoilTrimSpeed()) ? boat.getFoilTrimSpeed() : v;
        if (boat.isFoilClimbing()) {
            ref = v;
            if (h >= 0.97 * s.rideHeight()) {
                boat.setFoilClimbing(false);
            }
        } else {
            ref += (v - ref) * Math.min(1, dt / s.trimLag());
        }
        ref = Math.max(s.touchdown(), ref);
        boat.setFoilTrimSpeed(ref);
        double u = v / ref;
        double lift = u * u * (1 + PITCH_LIFT * clamp(Double.isFinite(pitch) ? pitch : 0, -1, 1));
        double target = s.rideHeight() * clamp(1 + HEIGHT_GAIN * (lift - 1), LOW_RIDE, HIGH_RIDE);
        if (boat.isFoilClimbing()) {
            target = Math.min(target, s.rideHeight());
        }
        double next = h < target ? Math.min(target, h + climb * dt) : Math.max(target, h - 2 * climb * dt);
        boat.setRideHeight(next);
        if (next > s.breach()) {
            return splash(boat, BREACH, now);
        }
        // A hard turn while flying: the foil ventilates and lets go.
        double over = (Double.isFinite(turnRate) ? Math.abs(turnRate) : 0) / s.safeTurn() - 1;
        double vent = boat.getFoilVent() + (over > 0 ? VENT_RATE * over : -VENT_RECOVER) * dt;
        boat.setFoilVent(clamp(vent, 0, 1));
        if (vent >= 1) {
            return splash(boat, VENTILATED, now);
        }
        return null;
    }

    /** The share of the speed a splash-down leaves (the caller applies it). */
    static double kept(VesselClass v, String splash) {
        Spec s = spec(v);
        if (s == null || splash == null) {
            return 1.0;
        }
        return GROUNDED.equals(splash) ? GROUND_KEPT : s.kept();
    }

    /** True when this splash-down capsizes the craft (a breach: boards, the Moth, the cat). */
    static boolean capsizes(VesselClass v, String splash) {
        Spec s = spec(v);
        return s != null && s.capsizes() && BREACH.equals(splash);
    }

    /** Ended a flight: down in the water at once, the splash-down shown for a while. */
    private static String splash(BoatState boat, String kind, long now) {
        boat.setFoiling(false);
        boat.setFoilClimbing(false);
        boat.setFoilVent(0);
        boat.setRideHeight(0);
        boat.setSplashdown(kind);
        boat.setSplashdownAt(now);
        return kind;
    }

    /** The big trimaran's breach: its bows dig in (shown as a nosedive). */
    static void nosedive(BoatState boat) {
        boat.setSplashdown(NOSEDIVE);
        boat.setHealth(Math.max(1.0, boat.getHealth() - NOSEDIVE_DAMAGE));
    }

    /**
     * One pump stroke (windfoil, wingfoil): rig / wing pumped, a kick of speed,
     * the most before the take-off, at most one stroke per {@link #PUMP_STROKE_MS}.
     * Returns the speed it adds (0 for a stroke too soon after the last).
     *
     * @param power how well the rig draws (0..1): pumping a flagging sail does little
     */
    static double pump(BoatState boat, long now, double power) {
        Spec s = spec(boat.getVessel());
        if (s == null || now - boat.getPumpAt() < PUMP_STROKE_MS) {
            return 0;
        }
        boat.setPumpAt(now);
        double p = Double.isFinite(power) ? clamp(power, 0.3, 1) : 0.3;
        return PUMP_KICK * p * (boat.isFoiling() ? PUMP_ON_FOIL : 1);
    }

    // ---- the wingfoil's wing -------------------------------------------------------------

    /** Wing sizes (m2): the smallest and biggest the rider carries, and the one the wingfoil is tuned for. */
    static final double WING_MIN = 3;
    static final double WING_MAX = 7;
    static final double WING_REF = 5;

    /**
     * The wing a rider takes out in this wind (game knots, x2.5 = HUD): the
     * biggest, 7 m2, up to 10 kn on the HUD, a square metre less for every 5 kn
     * more, down to 3 m2 from 30 kn; in half square metres.
     */
    static double wingFor(double gameKnots) {
        double hud = Double.isFinite(gameKnots) ? Math.max(0, gameKnots) * 2.5 : 0;
        double size = WING_MAX - 0.2 * Math.max(0, hud - 10);
        return clamp(Math.round(size * 2) / 2.0, WING_MIN, WING_MAX);
    }

    /** Drive of a wing this size against the reference one: more cloth pulls harder, with the square root of its area. */
    static double wingDrive(double size) {
        return Math.sqrt(wingSizeOr(size) / WING_REF);
    }

    /** The pull the rider has to hold against (heel load) of a wing this size against the reference one. */
    static double wingLoad(double size) {
        return wingSizeOr(size) / WING_REF;
    }

    private static double wingSizeOr(double size) {
        return Double.isFinite(size) && size > 0 ? clamp(size, WING_MIN, WING_MAX) : WING_REF;
    }

    /** Down in the water (capsized, sunk, at anchor, wading): no flight left. */
    static void drop(BoatState boat) {
        boat.setFoiling(false);
        boat.setFoilClimbing(false);
        boat.setFoilVent(0);
        boat.setRideHeight(0);
    }

    /** A fresh start (respawn, another craft): nothing flying, nothing to show. */
    static void reset(BoatState boat) {
        drop(boat);
        boat.setFoilTrimSpeed(0);
        boat.setSplashdown(null);
        boat.setSplashdownAt(0);
        boat.setPumpAt(0);
        boat.setWingSize(0);
    }

    private static double clamp(double value, double lo, double hi) {
        return Math.max(lo, Math.min(hi, value));
    }
}
