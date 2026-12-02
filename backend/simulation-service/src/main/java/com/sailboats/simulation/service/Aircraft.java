package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.weather.LocalWeather.WindSample;
import com.sailboats.simulation.world.Airfields;
import com.sailboats.simulation.world.TerrainGrid;
import java.util.List;
import java.util.concurrent.ThreadLocalRandom;

/**
 * The aircraft: helicopter, floatplane, paraglider, paramotor and hot-air
 * balloon. Plausible but game-friendly:
 *
 * <ul>
 *   <li>Altitude is in metres above the lake's surface level, vertical speed in
 *       m/s; the ground under them is the 3D relief the clients draw
 *       ({@link Airfields#groundMetres}). Horizontal speeds are world units/s
 *       through the air (airspeed, x10 = HUD knots - the wind's scale, so a
 *       balloon drifting with a 15 kn wind shows 15 kn); over the ground the
 *       wind is added.</li>
 *   <li>The wind grows with height (70% of the free wind at the ground, 120% at
 *       {@link #GRADIENT_HEIGHT}) and veers by {@link #VEER_DEG} on the way up,
 *       so a balloon steers by picking its height.</li>
 *   <li>Helicopter: the W/S lever sets the airspeed (it stays where it is put,
 *       X = hover), the collective (Space / Shift) the climb - let go it holds
 *       its height, and in a hover it holds its spot over the ground; A/D yaw.
 *       The rotor runs up (a few seconds) before it can lift.</li>
 *   <li>Floatplane: the throttle lever, the elevator (Space / Shift; let go it
 *       flies level), A/D bank it into a turn. It needs {@link #PLANE_ROTATE}
 *       through the air to lift off the water (shorter into the wind) and stalls
 *       below {@link #PLANE_STALL}: the wing lets go and it drops until it has
 *       speed again. Climbing costs speed, diving gains it.</li>
 *   <li>Paraglider: glides with a steady sink (least at a light brake, more on
 *       the speed bar W, a little less on the brakes S); A/D one brake (a turn
 *       sinks faster), Shift big ears. Wind blowing up a slope lifts it (ridge
 *       lift) - enough to soar along a hill in a breeze, never far above it. It
 *       launches by running (W) until the wing is up and flying: off a hill, or
 *       on the flat in a breeze.</li>
 *   <li>Paramotor: the same wing plus a motor whose throttle (Space / Shift, it
 *       stays where it is left) makes it climb; it can take off from flat ground
 *       and, on its floats, from the water.</li>
 *   <li>Balloon: the burner (Space / W) heats the envelope, the vent (Shift / S)
 *       lets heat out, and it cools by itself: it climbs or sinks some seconds
 *       after the pilot acts. It drifts with the wind at its height; A/D only
 *       turn the basket.</li>
 *   <li>Touching down: a soft one is a landing - on land or on the water (all of
 *       them have floats) - a harder one dents the craft, a crash (too fast down,
 *       too fast over the ground, a floatplane on rough ground, flying into a
 *       hillside) wrecks it like a sinking: it starts again from its site.
 *       Inside a thunderstorm cell the drafts throw it about and batter it.</li>
 *   <li>On the ground: the helicopter sits on its skids (hover-taxis on its
 *       floats), the floatplane taxis on its floats (weathervaning into the wind
 *       when slow) and on the wheels in them, the paraglider pilots walk or
 *       paddle, the balloon's basket stays put (on the water it is dragged by the
 *       wind).</li>
 * </ul>
 */
final class Aircraft {

    static final double DT = 0.05;
    /** Game knots of wind per world unit/s (as in LakeWorld). */
    static final double KNOTS_PER_UNIT = 4.0;
    static final double M = Airfields.METRES_PER_UNIT;

    /** Wind profile: share of the free wind at the ground and at the top of the gradient, height (m), veer (deg). */
    static final double SURFACE_WIND = 0.7;
    static final double TOP_WIND = 1.2;
    static final double GRADIENT_HEIGHT = 150;
    static final double VEER_DEG = 35;

    /** Highest the powered craft go above the ground (m); the balloon a little higher. */
    static final double CEILING = 150;
    static final double BALLOON_CEILING = 180;
    /** Below this height (m) the helicopter and the floatplane round out to at most this sink (m/s). */
    static final double FLARE_HEIGHT = 10;
    static final double FLARE_SINK = 1.2;

    // Helicopter.
    static final double HELI_BACK = 1.5;
    static final double HELI_ACCEL = 1.6;
    static final double HELI_CLIMB = 5.0;
    static final double HELI_SINK = 4.0;
    static final double HELI_SPOOL_UP = 0.35;
    static final double HELI_SPOOL_DOWN = 0.12;
    static final long HELI_IDLE_MS = 20_000;
    static final double HELI_TAXI = 0.8;

    // Floatplane.
    static final double PLANE_STALL = 4.0;
    static final double PLANE_RECOVER = 1.0;
    static final double PLANE_ROTATE = 4.6;
    /** Leaving the ground, the wheels / floats / feet come this far clear of it at once (m). */
    static final double LIFT_OFF = 0.2;
    static final double PLANE_THRUST = 1.3;
    static final double PLANE_DRAG = 0.0098;
    static final double PLANE_WATER_DRAG = 0.18;
    static final double PLANE_WATER_DRAG2 = 0.02;
    static final double PLANE_ROLL_DRAG = 0.10;
    static final double PLANE_BRAKE = 0.6;
    static final double PLANE_CLIMB = 6.0;
    static final double PLANE_DIVE = 8.0;
    static final double PLANE_CLIMB_COST = 0.11;
    static final double PLANE_BANK = 35;
    static final double PLANE_TURN_PER_BANK = 0.9;
    /** Steepest ground (rise per run) the floats' wheels take. */
    static final double PLANE_MAX_GRADE = 0.15;

    // Paraglider / paramotor wing.
    static final double WING_TRIM = 2.0;
    static final double WING_BAR = 2.6;
    static final double WING_BRAKES = 1.35;
    static final double WING_RUN = 0.8;
    static final double WING_TAKEOFF = 1.3;
    static final double WING_INFLATE = 0.6;
    static final double MOTOR_CLIMB = 3.4;
    static final double PADDLE = 0.25;
    static final double RIDGE_GAIN = 1.2;

    // Balloon.
    static final double BALLOON_EQUILIBRIUM = 0.5;
    static final double BALLOON_BURN = 0.075;
    static final double BALLOON_VENT = 0.06;
    static final double BALLOON_COOL = 0.0045;
    static final double BALLOON_BUOYANCY = 3.0;
    static final double BALLOON_DAMPING = 0.32;
    static final double BALLOON_DRIFT = 0.35;

    /** Share of the wind that drifts a craft sitting on the water. */
    static final double WATER_DRIFT = 0.05;
    /** Inside a storm cell: up / down drafts (m/s at its centre) and damage (% of the hull per second). */
    static final double STORM_DRAFT = 6.0;
    static final double STORM_DAMAGE = 7.0;
    /** The map's edge: aircraft keep this far inside and are turned back near it (world units). */
    static final double EDGE = 0.6;
    static final double EDGE_TURN_ZONE = 4.0;
    static final double REPAIR_REACH = 1.5;

    /** Damage as LakeWorld deals it (a crash is damage enough to wreck the craft). */
    interface Damage {
        void apply(BoatState boat, double amount, long now);
    }

    private final TerrainGrid terrain;
    private final double width;
    private final double height;
    private final List<Airfields.Site> sites;
    private final Damage damage;

    Aircraft(TerrainGrid terrain, double width, double height, List<Airfields.Site> sites, Damage damage) {
        this.terrain = terrain;
        this.width = width;
        this.height = height;
        this.sites = sites;
        this.damage = damage;
    }

    /** True while the craft is in the air (no hull to collide with, no buoy to pick up, no cannonball to stop). */
    static boolean aloft(BoatState b) {
        return b.getVessel().aircraft() && b.isFlying();
    }

    /** The landing site kind of an aircraft class. */
    static String siteKind(VesselClass v) {
        return switch (v) {
            case HELICOPTER -> Airfields.HELIPAD;
            case BALLOON, PARAMOTOR -> Airfields.FIELD;
            case PARAGLIDER -> Airfields.LAUNCH;
            case FLOATPLANE -> Airfields.SEAPLANE;
            default -> null;
        };
    }

    /** Clears all the flight state (a fresh craft, or a boat that was an aircraft). */
    static void reset(BoatState b) {
        b.setAltitude(0);
        b.setClimb(0);
        b.setAirspeed(0);
        b.setFlying(false);
        b.setOnWater(false);
        b.setAirLift(0);
        b.setPower(0);
        b.setPitch(0);
        b.setHeat(0);
        b.setWing(0);
        b.setStalled(false);
        b.setGroundVx(0);
        b.setGroundVy(0);
        b.setIdleSince(0);
    }

    double ground(double x, double y) {
        return Airfields.groundMetres(terrain, x, y);
    }

    boolean water(double x, double y) {
        return terrain.sdfAt(x, y) >= 0;
    }

    /**
     * Where a fresh aircraft starts: {x, y, heading} at a site of its kind (the
     * nearest; the paraglider at the launch facing the wind best, the paramotor
     * at the downwind edge of its field facing the wind), or null when the lake
     * has none (LakeWorld then launches it on the water off a harbour).
     */
    double[] spawn(BoatState b, double windDir) {
        String kind = siteKind(b.getVessel());
        Airfields.Site best = null;
        double bestScore = Double.NEGATIVE_INFINITY;
        double into = windDir + 180; // where the wind comes from
        for (Airfields.Site s : sites) {
            if (!s.kind().equals(kind)) {
                continue;
            }
            double near = -Math.hypot(s.x() - b.getX(), s.y() - b.getY()) / Math.max(width, height);
            double score = Airfields.LAUNCH.equals(kind)
                ? Math.cos(Math.toRadians(s.heading() - into)) + 0.2 * near : near;
            if (score > bestScore) {
                bestScore = score;
                best = s;
            }
        }
        if (best == null) {
            return null;
        }
        ThreadLocalRandom r = ThreadLocalRandom.current();
        double a = r.nextDouble() * Math.PI * 2;
        return switch (b.getVessel()) {
            case HELICOPTER -> new double[] {best.x() + Math.cos(a) * 0.2, best.y() + Math.sin(a) * 0.2,
                r.nextDouble() * 360};
            case BALLOON -> {
                double d = r.nextDouble() * best.size() * 0.35;
                yield new double[] {best.x() + Math.cos(a) * d, best.y() + Math.sin(a) * d, r.nextDouble() * 360};
            }
            case PARAMOTOR -> {
                // At the downwind edge, facing the wind: the whole field to run across.
                double w = Math.toRadians(windDir);
                double side = (r.nextDouble() - 0.5) * best.size() * 0.6;
                yield new double[] {best.x() + Math.cos(w) * best.size() * 0.7 - Math.sin(w) * side,
                    best.y() + Math.sin(w) * best.size() * 0.7 + Math.cos(w) * side, norm(into)};
            }
            default -> new double[] {best.x(), best.y(), best.heading()};
        };
    }

    /** Sets a freshly placed aircraft down where it stands (on the ground or afloat), rotor still. */
    void settle(BoatState b) {
        reset(b);
        b.setAltitude(ground(b.getX(), b.getY()));
        b.setOnWater(water(b.getX(), b.getY()));
        if (b.getVessel() == VesselClass.BALLOON) {
            b.setHeat(BALLOON_EQUILIBRIUM - 0.06); // inflated and standing, not yet buoyant
        }
    }

    /**
     * Mending at its own landing site: down, stopped and on (or by) the site.
     * Returns whether it is being repaired this tick.
     */
    boolean repair(BoatState b, double perSecond) {
        if (b.isSunk() || b.isFlying() || b.getHealth() >= 100 || b.getSpeed() > 0.2) {
            return false;
        }
        String kind = siteKind(b.getVessel());
        for (Airfields.Site s : sites) {
            if (s.kind().equals(kind) && Math.hypot(b.getX() - s.x(), b.getY() - s.y()) <= s.size() + REPAIR_REACH) {
                b.setHealth(Math.min(100, b.getHealth() + perSecond * DT));
                return true;
            }
        }
        return false;
    }

    /**
     * One tick for an aircraft. {@code wind}: the weather's wind at its spot
     * (direction it blows toward, game knots, gusts and storm outflow in, no
     * terrain shelter); {@code storm}: how deep it is inside a thunderstorm
     * cell (0..1).
     */
    void fly(BoatState b, long now, WindSample wind, double storm) {
        VesselClass v = b.getVessel();
        b.setKiteUp(false);
        b.setPlaning(false);
        b.setReversing(false);
        b.setAnchored(false);
        b.setCapsized(false);
        double x = b.getX();
        double y = b.getY();
        double ground = ground(x, y);
        if (!Double.isFinite(b.getAltitude()) || !b.isFlying() || b.getAltitude() < ground) {
            b.setAltitude(ground);
        }
        if (!b.isFlying()) {
            b.setOnWater(water(x, y));
        }
        double agl = b.getAltitude() - ground;

        // The wind at its height: stronger aloft, veering on the way up.
        double share = Math.min(1, agl / GRADIENT_HEIGHT);
        double knots = Double.isFinite(wind.knots()) ? Math.max(0, wind.knots()) : 0;
        double windDir = (Double.isFinite(wind.dirDeg()) ? wind.dirDeg() : 0) + VEER_DEG * share;
        double windUnits = knots / KNOTS_PER_UNIT * (SURFACE_WIND + (TOP_WIND - SURFACE_WIND) * share);
        double wx = Math.cos(Math.toRadians(windDir)) * windUnits;
        double wy = Math.sin(Math.toRadians(windDir)) * windUnits;
        b.setWindDir(norm(windDir));
        b.setWindKnots(windUnits * KNOTS_PER_UNIT);

        double steer = clamp(b.getRudder(), -1, 1);
        double lever = clamp(b.getThrottle(), -1, 1);
        double lift = clamp(b.getAirLift(), -1, 1);
        switch (v) {
            case HELICOPTER -> helicopter(b, now, steer, lever, lift, wx, wy, agl);
            case FLOATPLANE -> floatplane(b, steer, lever, lift, wx, wy, agl);
            case PARAGLIDER, PARAMOTOR -> wing(b, steer, lever, lift, wx, wy, agl, ground, v == VesselClass.PARAMOTOR);
            case BALLOON -> balloon(b, steer, lift, wx, wy, agl);
            default -> {
                return;
            }
        }
        if (b.isFlying() && storm > 0.02) {
            // Up- and downdrafts (a downburst on balance) and a battering.
            double gust = ThreadLocalRandom.current().nextDouble(-1, 1);
            b.setClimb(b.getClimb() + (gust * 2.5 - 0.8) * STORM_DRAFT * storm * DT);
            damage.apply(b, STORM_DAMAGE * storm * DT / v.damageFactor(), now);
            if (b.isSunk()) {
                wreck(b);
                return;
            }
        }
        move(b, now, ground);
    }

    // ---- Helicopter -------------------------------------------------------------

    private void helicopter(BoatState b, long now, double steer, double lever, double lift, double wx, double wy,
                            double agl) {
        VesselClass v = b.getVessel();
        if (b.isFlying() || Math.abs(lift) > 0.05 || Math.abs(lever) > 0.05 || Math.abs(steer) > 0.05) {
            b.setIdleSince(now);
        }
        boolean running = b.isFlying() || (b.getIdleSince() > 0 && now - b.getIdleSince() < HELI_IDLE_MS);
        double power = approach(b.getPower(), running ? 1 : 0, (running ? HELI_SPOOL_UP : HELI_SPOOL_DOWN) * DT);
        b.setPower(power);
        double heading = b.getHeading();
        double vx;
        double vy;
        if (b.isFlying()) {
            double target = lever >= 0 ? lever * v.maxSpeed() : lever * HELI_BACK;
            double before = b.getAirspeed();
            double speed = approach(before, target, HELI_ACCEL * DT);
            b.setAirspeed(speed);
            heading = norm(heading + steer * Math.max(28, v.turnGain() - 4 * Math.abs(speed)) * DT);
            double climbTo = lift >= 0 ? lift * HELI_CLIMB : lift * HELI_SINK;
            climbTo = ceiling(climbTo, agl, CEILING);
            if (agl < FLARE_HEIGHT) {
                climbTo = Math.max(climbTo, -FLARE_SINK); // the pilot eases it down onto the pad
            }
            b.setClimb(b.getClimb() + (climbTo - b.getClimb()) * Math.min(1, 2.5 * DT));
            // Hovering it holds its spot over the ground; under way the wind carries it.
            double carried = clamp(Math.abs(speed) / 2.5, 0, 1);
            double h = Math.toRadians(heading);
            vx = Math.cos(h) * speed + wx * carried;
            vy = Math.sin(h) * speed + wy * carried;
            b.setHeel(b.getHeel() + (steer * Math.min(25, Math.abs(speed) * 3) - b.getHeel()) * 0.15);
            double accel = (speed - before) / DT;
            b.setPitch(b.getPitch() + (-10 * speed / v.maxSpeed() - 2.5 * accel - b.getPitch()) * 0.2);
        } else {
            b.setHeel(b.getHeel() * 0.8);
            b.setPitch(b.getPitch() * 0.8);
            b.setClimb(0);
            if (b.isOnWater()) {
                // On the floats it hover-taxis slowly once the rotor turns.
                double speed = approach(b.getAirspeed(), power > 0.9 ? lever * HELI_TAXI : 0, 0.8 * DT);
                b.setAirspeed(speed);
                heading = norm(heading + steer * 25 * power * DT);
                double h = Math.toRadians(heading);
                vx = Math.cos(h) * speed + wx * WATER_DRIFT;
                vy = Math.sin(h) * speed + wy * WATER_DRIFT;
            } else {
                b.setAirspeed(0); // skids: it lifts to move
                vx = 0;
                vy = 0;
            }
            if (lift > 0.2 && power >= 0.95) {
                liftOff(b, Math.max(0.5, lift * 1.5));
            }
        }
        b.setHeading(heading);
        b.setGroundVx(vx);
        b.setGroundVy(vy);
    }

    // ---- Floatplane -------------------------------------------------------------

    private void floatplane(BoatState b, double steer, double lever, double lift, double wx, double wy, double agl) {
        VesselClass v = b.getVessel();
        double throttle = Math.max(0, lever);
        double power = approach(b.getPower(), throttle, 0.8 * DT);
        b.setPower(power);
        double speed = b.getAirspeed();
        double heading = b.getHeading();
        double vx;
        double vy;
        if (b.isFlying()) {
            double bank = approach(b.getHeel(), steer * PLANE_BANK, 60 * DT);
            b.setHeel(bank);
            heading = norm(heading + PLANE_TURN_PER_BANK * bank * DT);
            // Once the wing lets go it takes real speed (nose down) to get it flying again.
            boolean stalled = speed < PLANE_STALL || (b.isStalled() && speed < PLANE_STALL + PLANE_RECOVER);
            b.setStalled(stalled);
            double climbTo;
            if (stalled) {
                climbTo = -3.5 - 5 * clamp(1 - speed / PLANE_STALL, 0, 1);
            } else {
                climbTo = lift >= 0 ? lift * PLANE_CLIMB * clamp((speed - PLANE_STALL) / 2.0, 0, 1)
                    : lift * PLANE_DIVE;
            }
            climbTo = ceiling(climbTo, agl, CEILING);
            boolean flare = !stalled && agl < FLARE_HEIGHT;
            if (flare) {
                climbTo = Math.max(climbTo, -FLARE_SINK); // rounding out over the water
            }
            double climb = b.getClimb() + (climbTo - b.getClimb()) * Math.min(1, (flare || stalled ? 3.0 : 1.6) * DT);
            b.setClimb(climb);
            double turnDrag = 1 + 0.25 * Math.abs(bank) / PLANE_BANK;
            double accel = PLANE_THRUST * power - PLANE_DRAG * speed * speed * turnDrag - PLANE_CLIMB_COST * climb
                + (stalled ? 0.8 : 0); // nose down, it gathers speed again
            speed = clamp(speed + accel * DT, 0, v.maxSpeed() * 1.15);
            b.setAirspeed(speed);
            b.setPitch(Math.toDegrees(Math.atan2(climb, Math.max(1, speed) * M)) - (stalled ? 12 : 0));
            double h = Math.toRadians(heading);
            vx = Math.cos(h) * speed + wx;
            vy = Math.sin(h) * speed + wy;
        } else {
            // Afloat on its floats, or rolling on the wheels in them.
            boolean water = b.isOnWater();
            b.setStalled(false);
            double drag = water ? PLANE_WATER_DRAG + PLANE_WATER_DRAG2 * speed * speed
                : PLANE_ROLL_DRAG + (throttle < 0.05 ? PLANE_BRAKE : 0);
            double accel = PLANE_THRUST * power - PLANE_DRAG * speed * speed - (speed > 0.01 || power > 0.2 ? drag : 0);
            speed = Math.max(0, speed + accel * DT);
            b.setAirspeed(speed);
            // Water rudder / nosewheel: it steers with way on; slow on the water it weathervanes.
            double grip = Math.min(1, speed / 1.0 + 0.3 * power);
            heading = norm(heading + steer * 40 * grip * DT);
            double windUnits = Math.hypot(wx, wy);
            if (water && speed < 1.5 && Math.abs(steer) < 0.05 && windUnits > 0.2) {
                double from = Math.toDegrees(Math.atan2(-wy, -wx));
                heading = norm(heading + clamp(signedDelta(heading, from), -1, 1) * 8 * (1 - speed / 1.5) * DT);
            }
            b.setHeel(approach(b.getHeel(), 0, 30 * DT));
            b.setPitch(approach(b.getPitch(), speed > 2 ? 2 : 0, 10 * DT));
            b.setClimb(0);
            double h = Math.toRadians(heading);
            double drift = water ? WATER_DRIFT * (1 - Math.min(1, speed / 2)) : 0;
            vx = Math.cos(h) * speed + wx * drift;
            vy = Math.sin(h) * speed + wy * drift;
            // Lift-off on the air rushing past: a headwind shortens the run.
            double air = speed - (wx * Math.cos(h) + wy * Math.sin(h));
            if (air >= PLANE_ROTATE && (lift > 0.2 || air >= PLANE_ROTATE + 1.3)) {
                liftOff(b, 1.0);
                b.setAirspeed(air);
                vx = Math.cos(h) * air + wx;
                vy = Math.sin(h) * air + wy;
            }
        }
        b.setHeading(heading);
        b.setGroundVx(vx);
        b.setGroundVy(vy);
    }

    // ---- Paraglider / paramotor -------------------------------------------------

    private void wing(BoatState b, double steer, double lever, double lift, double wx, double wy, double agl,
                      double ground, boolean motor) {
        VesselClass v = b.getVessel();
        double throttle = motor ? Math.max(0, lift) : 0;
        double power = approach(b.getPower(), throttle, DT);
        b.setPower(power);
        double heading = b.getHeading();
        double vx;
        double vy;
        if (b.isFlying()) {
            b.setWing(1);
            double ears = !motor && lift < -0.3 ? -lift : 0; // big ears: a quicker way down
            double target = lever >= 0 ? WING_TRIM + lever * (WING_BAR - WING_TRIM)
                : WING_TRIM + lever * (WING_TRIM - WING_BRAKES);
            target += (motor ? 0.25 * power : 0) - 0.25 * Math.abs(steer) - 0.15 * ears;
            double speed = b.getAirspeed() + (target - b.getAirspeed()) * Math.min(1, 1.2 * DT);
            b.setAirspeed(speed);
            heading = norm(heading + steer * v.turnGain() * (0.6 + 0.4 * speed / WING_TRIM) * DT);
            double sink = 0.95 + 0.9 * (speed - 1.55) * (speed - 1.55) + 1.2 * Math.pow(Math.abs(steer), 1.5)
                + 1.6 * ears;
            double up = ridgeLift(b.getX(), b.getY(), wx, wy, agl, ground);
            double engine = motor && agl < CEILING ? MOTOR_CLIMB * power : 0;
            double climbTo = -sink + up + engine;
            b.setClimb(b.getClimb() + (climbTo - b.getClimb()) * Math.min(1, 1.5 * DT));
            b.setHeel(b.getHeel() + (steer * 25 - b.getHeel()) * 0.12);
            b.setPitch(0);
            double h = Math.toRadians(heading);
            vx = Math.cos(h) * speed + wx;
            vy = Math.sin(h) * speed + wy;
        } else {
            b.setHeel(b.getHeel() * 0.8);
            b.setClimb(0);
            boolean water = b.isOnWater();
            double run;
            if (water) {
                // Floating in the harness: paddle; the paramotor taxis on its floats under power.
                run = motor && power > 0.6 ? 1.6 * power : lever >= 0 ? lever * PADDLE : lever * 0.1;
            } else {
                run = lever >= 0 ? lever * WING_RUN + (motor ? 0.8 * power : 0) : lever * 0.3;
                if (lever > 0) {
                    // Running down a slope the pilot gathers speed: a launch off the hill works in a calm too.
                    double h0 = Math.toRadians(heading);
                    double drop = ground - ground(b.getX() + Math.cos(h0), b.getY() + Math.sin(h0));
                    run += clamp(drop, 0, 0.8) * lever; // about 10% of slope makes up the take-off speed
                }
            }
            double speed = approach(b.getAirspeed(), run, 1.2 * DT);
            b.setAirspeed(speed);
            heading = norm(heading + steer * (Math.abs(speed) < 0.5 ? 45 : 25) * DT);
            double h = Math.toRadians(heading);
            double air = speed - (wx * Math.cos(h) + wy * Math.sin(h));
            // The wing comes up while the pilot runs (or motors) into enough air, and drops when they stop.
            boolean pulling = (lever > 0.2 || power > 0.5) && air > 0.6 && (!water || motor);
            b.setWing(clamp(b.getWing() + (pulling ? WING_INFLATE : -0.8) * DT, 0, 1));
            double drift = water ? 0.03 : 0;
            vx = Math.cos(h) * speed + wx * drift;
            vy = Math.sin(h) * speed + wy * drift;
            if (b.getWing() >= 1 && air >= WING_TAKEOFF) {
                liftOff(b, motor ? 0.8 : 0.2);
                b.setAirspeed(air);
                vx = Math.cos(h) * air + wx;
                vy = Math.sin(h) * air + wy;
            }
        }
        b.setHeading(heading);
        b.setGroundVx(vx);
        b.setGroundVy(vy);
    }

    /**
     * Ridge lift (m/s): the wind meeting a slope is pushed up it - the wind times
     * the slope it blows up, sampled a little upwind of the pilot, fading out
     * about one and a half hill heights above the ground. On the lee side it is
     * the other way round (sink).
     */
    double ridgeLift(double x, double y, double wx, double wy, double agl, double groundHere) {
        double w = Math.hypot(wx, wy);
        if (w < 1e-6) {
            return 0;
        }
        double sx = x - wx / w;
        double sy = y - wy / w;
        double e = Math.max(0.5, terrain.cell());
        double gx = (ground(sx + e, sy) - ground(sx - e, sy)) / (2 * e);
        double gy = (ground(sx, sy + e) - ground(sx, sy - e)) / (2 * e);
        double up = (wx * gx + wy * gy) * RIDGE_GAIN;
        double hill = Math.max(groundHere, ground(sx, sy));
        double fade = clamp(1 - agl / (1.5 * hill + 10), 0, 1);
        return clamp(up, -1.5, 4.0) * fade;
    }

    // ---- Balloon ----------------------------------------------------------------

    private void balloon(BoatState b, double steer, double lift, double wx, double wy, double agl) {
        double burn = Math.max(0, lift);
        double vent = Math.max(0, -lift);
        double heat = clamp(b.getHeat() + (BALLOON_BURN * burn - BALLOON_VENT * vent - BALLOON_COOL) * DT, 0, 1);
        b.setHeat(heat);
        b.setPower(burn > 0.05 ? 1 : approach(b.getPower(), 0, 4 * DT)); // the flame
        double equilibrium = BALLOON_EQUILIBRIUM + 0.25 * Math.min(1, Math.max(0, b.getAltitude()) / GRADIENT_HEIGHT)
            + 0.02 * Math.max(0, agl - BALLOON_CEILING);
        double accel = BALLOON_BUOYANCY * (heat - equilibrium) - BALLOON_DAMPING * b.getClimb();
        b.setHeading(norm(b.getHeading() + steer * b.getVessel().turnGain() * DT)); // the turning vent
        double vx = b.getGroundVx();
        double vy = b.getGroundVy();
        if (b.isFlying()) {
            b.setClimb(b.getClimb() + accel * DT);
            // It drifts with the air it floats in.
            double k = Math.min(1, BALLOON_DRIFT * DT);
            vx += (wx - vx) * k;
            vy += (wy - vy) * k;
        } else {
            b.setClimb(0);
            if (accel > 0.02) {
                liftOff(b, 0.1);
            }
            if (b.isOnWater()) {
                // The envelope catches the wind: it drags the basket across the water.
                double k = Math.min(1, DT);
                vx += (wx * 0.3 - vx) * k;
                vy += (wy * 0.3 - vy) * k;
            } else {
                double k = Math.max(0, 1 - 1.5 * DT); // the basket drags to a stop
                vx *= k;
                vy *= k;
            }
        }
        b.setAirspeed(Math.hypot(vx - wx, vy - wy));
        b.setHeel(0);
        b.setPitch(0);
        b.setGroundVx(vx);
        b.setGroundVy(vy);
    }

    // ---- Moving, touching down, crashing -----------------------------------------

    private void move(BoatState b, long now, double groundBefore) {
        double vx = finite(b.getGroundVx());
        double vy = finite(b.getGroundVy());
        double nx = b.getX() + vx * DT;
        double ny = b.getY() + vy * DT;
        // The map's edge: kept inside, the way out cancelled, a flying craft turned back.
        if (nx < EDGE || nx > width - EDGE) {
            vx = 0;
        }
        if (ny < EDGE || ny > height - EDGE) {
            vy = 0;
        }
        nx = clamp(nx, EDGE, width - EDGE);
        ny = clamp(ny, EDGE, height - EDGE);
        if (b.isFlying() && b.getVessel() != VesselClass.BALLOON) {
            turnBackFromEdge(b, nx, ny);
        }
        double groundAfter = ground(nx, ny);
        boolean water = water(nx, ny);
        if (!b.isFlying() && !water) {
            // On foot or wheels it does not climb a steep slope.
            double step = Math.hypot(nx - b.getX(), ny - b.getY()) * M;
            if (groundAfter - groundBefore > 0.5 * step + 0.05 && step > 0) {
                nx = b.getX();
                ny = b.getY();
                vx = 0;
                vy = 0;
                b.setAirspeed(0);
                groundAfter = groundBefore;
                water = water(nx, ny);
            }
        }
        b.setX(nx);
        b.setY(ny);
        b.setGroundVx(vx);
        b.setGroundVy(vy);
        b.setSpeed(Math.hypot(vx, vy));
        if (b.isFlying()) {
            double alt = b.getAltitude() + b.getClimb() * DT;
            if (alt <= groundAfter) {
                // Down: its own sink, plus the ground coming up at it (a hillside flown into).
                double rise = Math.max(0, groundAfter - groundBefore) / DT;
                touchdown(b, now, Math.max(0, -b.getClimb()) + rise, b.getSpeed(), water,
                    grade(nx, ny));
                alt = groundAfter;
            }
            b.setAltitude(alt);
        } else {
            b.setAltitude(groundAfter);
        }
        b.setOnWater(!b.isFlying() && water);
    }

    private void touchdown(BoatState b, long now, double sink, double overGround, boolean water, double grade) {
        VesselClass v = b.getVessel();
        double soft = 2.0;
        double crash = v == VesselClass.FLOATPLANE ? 4.0 : 4.5;
        double fastest = switch (v) {
            case HELICOPTER -> water ? 5.0 : 3.0;
            case FLOATPLANE -> water ? 7.5 : 6.5;
            case BALLOON -> water ? 5.0 : 3.5;
            default -> water ? 5.0 : 4.0;
        };
        boolean rough = v == VesselClass.FLOATPLANE && !water && grade > PLANE_MAX_GRADE;
        b.setFlying(false);
        b.setStalled(false);
        b.setLandingAt(now);
        if (sink >= crash || overGround >= fastest || rough) {
            b.setLastLanding("crash");
            damage.apply(b, 1e6, now);
            wreck(b);
            return;
        }
        if (sink > soft) {
            b.setLastLanding("hard");
            damage.apply(b, 40 * (sink - soft) / (crash - soft) / v.damageFactor(), now);
            if (b.isSunk()) {
                wreck(b);
                return;
            }
        } else {
            b.setLastLanding("clean");
        }
        b.setClimb(0);
        // It runs on along its nose over the water or the ground (and the wing pilots stop on their feet).
        double h = Math.toRadians(b.getHeading());
        double along = b.getGroundVx() * Math.cos(h) + b.getGroundVy() * Math.sin(h);
        b.setAirspeed(v == VesselClass.FLOATPLANE ? Math.max(0, along) : 0);
        if (v == VesselClass.PARAGLIDER || v == VesselClass.PARAMOTOR) {
            b.setGroundVx(0);
            b.setGroundVy(0);
        }
    }

    /** Off the ground: clear of it at once (so it does not count as touching down again this tick). */
    private static void liftOff(BoatState b, double climb) {
        b.setFlying(true);
        b.setOnWater(false);
        b.setClimb(climb);
        b.setAltitude(b.getAltitude() + LIFT_OFF);
    }

    /** A wreck lies where it came down until it is relaunched from its site. */
    private void wreck(BoatState b) {
        b.setFlying(false);
        b.setStalled(false);
        b.setClimb(0);
        b.setAirspeed(0);
        b.setPower(0);
        b.setWing(0);
        b.setGroundVx(0);
        b.setGroundVy(0);
        b.setSpeed(0);
        b.setAltitude(ground(b.getX(), b.getY()));
        b.setOnWater(water(b.getX(), b.getY()));
    }

    private void turnBackFromEdge(BoatState b, double x, double y) {
        double ix = x < EDGE_TURN_ZONE ? 1 : x > width - EDGE_TURN_ZONE ? -1 : 0;
        double iy = y < EDGE_TURN_ZONE ? 1 : y > height - EDGE_TURN_ZONE ? -1 : 0;
        if (ix == 0 && iy == 0) {
            return;
        }
        double h = Math.toRadians(b.getHeading());
        if (Math.cos(h) * ix + Math.sin(h) * iy >= 0) {
            return; // already heading back in
        }
        double inward = Math.toDegrees(Math.atan2(iy, ix));
        double turn = clamp(signedDelta(b.getHeading(), inward), -1, 1) * 45 * DT;
        b.setHeading(norm(b.getHeading() + turn));
    }

    /** Rise per run of the ground at (x, y). */
    private double grade(double x, double y) {
        double e = Math.max(0.5, terrain.cell());
        double gx = (ground(x + e, y) - ground(x - e, y)) / (2 * e * M);
        double gy = (ground(x, y + e) - ground(x, y - e)) / (2 * e * M);
        return Math.hypot(gx, gy);
    }

    /** Climb target capped at the ceiling (and a gentle sink above it). */
    private static double ceiling(double climbTo, double agl, double ceiling) {
        if (agl > ceiling + 5) {
            return Math.min(climbTo, -1);
        }
        return agl >= ceiling ? Math.min(climbTo, 0) : climbTo;
    }

    // ---- Maths ------------------------------------------------------------------

    static double clamp(double value, double lo, double hi) {
        if (!Double.isFinite(value)) {
            return value > 0 ? hi : value < 0 ? lo : 0 >= lo && 0 <= hi ? 0 : lo;
        }
        return Math.max(lo, Math.min(hi, value));
    }

    private static double finite(double v) {
        return Double.isFinite(v) ? v : 0;
    }

    private static double approach(double value, double target, double step) {
        double v = finite(value);
        return v < target ? Math.min(target, v + step) : Math.max(target, v - step);
    }

    static double norm(double deg) {
        if (!Double.isFinite(deg)) {
            return 0;
        }
        double d = deg % 360;
        return d < 0 ? d + 360 : d;
    }

    static double signedDelta(double from, double to) {
        double d = (to - from) % 360;
        if (d > 180) {
            d -= 360;
        } else if (d < -180) {
            d += 360;
        }
        return d;
    }
}
