package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.world.TerrainGrid;

/**
 * Iceboats (bojery) on a frozen lake: a sail on three steel runners.
 *
 * <ul>
 *   <li>The sail works in the apparent wind (the true wind minus the boat's own
 *       motion). Its force stands {@code dragAngle} behind the perpendicular to
 *       the apparent wind, so it drives while the apparent wind comes at least
 *       that far off the bow. Runners hardly slow the boat, so it keeps
 *       accelerating as the apparent wind draws ahead: on a reach an iceboat
 *       runs two to four times as fast as the wind; dead downwind barely as
 *       fast as the wind, upwind at about the wind's speed made good.</li>
 *   <li>It cannot point into the wind: within the no-go angle of the true wind
 *       (and whenever the apparent wind is ahead of the sail) the sail luffs
 *       or backwinds and brakes. There are no brakes otherwise - turning up
 *       into the wind is how an iceboat stops; with the sheet eased it coasts
 *       a long way.</li>
 *   <li>The runners' edges hold it sideways (no leeway). It is steered by the
 *       front (or, on the classic, the stern) runner, which needs way on; a
 *       stopped boat is walked round by its crew. At speed the runners grip only
 *       so hard: steering harder makes them skid, which scrubs speed.</li>
 *   <li>The sail's side force is taken by the leeward runner: past what the
 *       crew's weight holds down the windward runner lifts (hiking, the heel),
 *       and overpowered it goes over (capsize). Easing the sheet brings it
 *       back down.</li>
 *   <li>Parked (the anchor key) its brake claws slow it and then hold it.</li>
 * </ul>
 *
 * Units as everywhere: speed in world units/s (x4 = HUD knots), wind in game
 * knots (x2.5 = HUD knots); the apparent wind is summed in wind units (game
 * knots / 4), where a speed counts {@link #APPARENT_SPEED} times.
 */
final class IceSailing {

    /**
     * Sail and runners of one class.
     *
     * @param power      sail force per apparent wind squared (u/s^2 per wind unit^2)
     * @param dragAngle  how far the sail's force stands behind the perpendicular to the apparent wind (deg)
     * @param windage    drag of hull and crew along the apparent wind
     * @param luffDrag   extra drag of a flogging (eased) sail
     * @param friction   runner friction while sliding (u/s^2)
     * @param breakaway  pull needed to start a stopped boat (u/s^2)
     * @param softSpeed  above this the boat meets rising drag (chatter, the crew's windage): a soft top speed
     * @param softDrag   that drag per (u/s)^2 past softSpeed
     * @param grip       sideways acceleration the runners hold in a turn (u/s^2)
     * @param hikeAt     side force the crew's weight holds flat; beyond it the windward runner lifts
     */
    record Rig(double power, double dragAngle, double windage, double luffDrag, double friction, double breakaway,
               double softSpeed, double softDrag, double grip, double hikeAt) {
    }

    // One-person DN: light and quick. Two-person: bigger sail, more crew weight.
    // The classic: a huge sail on a heavy frame - slow to get going, fastest of all.
    private static final Rig DN = new Rig(1.3, 12, 0.012, 0.05, 0.07, 0.12, 9.5, 0.9, 7.0, 14);
    private static final Rig DUO = new Rig(1.1, 12.5, 0.012, 0.05, 0.07, 0.12, 8.8, 0.9, 6.5, 14);
    private static final Rig CLASSIC = new Rig(0.8, 11, 0.008, 0.04, 0.05, 0.10, 10.5, 0.7, 5.0, 14);

    static final double DT = 0.05;
    static final double KNOTS_PER_UNIT = 4.0;
    /** Speed counts this much in the apparent wind (speed units vs wind units, see LakeWorld). */
    static final double APPARENT_SPEED = 0.4;
    /** A backwinded sail (apparent wind ahead of it, or head to wind) brakes with this share of its force. */
    static final double BACKWIND = 0.8;
    /** Runner drag growing with speed (1/s). */
    static final double ROLLING = 0.05;
    /** Runner steering reaches full effect from this speed (u/s). */
    static final double STEER_SPEED = 1.2;
    /** Below this speed the crew walks the bow round (deg/s at full helm). */
    static final double PUSH_SPEED = 0.6;
    static final double PUSH_TURN = 22;
    /** A skidding turn scrubs this much speed per unit of excess sideways demand (per second). */
    static final double SKID_SCRUB = 0.35;
    /** A luffing sail still heels the boat a little (share of a drawing one's side force). */
    static final double LUFF_SIDE = 0.25;
    static final double HEEL_RESPONSE = 0.12;
    /** Parked: the brake claws' deceleration (u/s^2), and below this speed the boat stands. */
    static final double PARK_BRAKE = 0.8;
    static final double PARK_HOLD = 0.4;
    /** The boat is moved in steps of at most this (world units), so it cannot jump a thin spit. */
    static final double SUBSTEP = 0.2;
    /** Bots sail with a moderate sheet and cruise below this speed (u/s), easing off when they hike. */
    static final double BOT_SHEET = 0.6;
    static final double BOT_CRUISE = 6.0;
    // Board jumps landing on hard ice: from this sink rate (m/s) a landing is hard, from that a crash.
    static final double ICE_HARD_LANDING = 4.0;
    static final double ICE_CRASH_LANDING = 5.5;

    /** How much of its speed a craft keeps at the lake edge, heading out through it (see LakeWorld). */
    interface Edge {
        double keep(double x, double y, double travelRad);
    }

    private final TerrainGrid terrain;
    private final double width;
    private final double height;
    private final Edge edge;

    IceSailing(TerrainGrid terrain, double width, double height, Edge edge) {
        this.terrain = terrain;
        this.width = width;
        this.height = height;
        this.edge = edge;
    }

    static Rig rigOf(VesselClass v) {
        return switch (v) {
            case ICEBOAT_DUO -> DUO;
            case ICEBOAT_CLASSIC -> CLASSIC;
            default -> DN;
        };
    }

    /**
     * One step of an iceboat. Afterwards the boat may be capsized (overpowered):
     * LakeWorld's capsize handling takes over from there.
     *
     * @param windDir   direction the true wind blows toward at the boat (deg)
     * @param windKnots true wind at the boat (game knots)
     */
    void sail(BoatState boat, long now, double windDir, double windKnots) {
        VesselClass v = boat.getVessel();
        Rig rig = rigOf(v);
        boat.setReversing(false);
        boat.setPlaning(false);
        boat.setKiteUp(false);
        double speed = Math.max(0, boat.getSpeed());
        double heading = boat.getHeading();

        if (boat.isAnchored()) {
            // Brake claws down: she slides to a stop and stands there.
            speed = Math.max(0, speed - PARK_BRAKE * DT);
            if (speed < PARK_HOLD) {
                speed = 0;
            }
            boat.setHeel(boat.getHeel() * 0.85);
            move(boat, heading, speed);
            return;
        }

        double w = windKnots / KNOTS_PER_UNIT;
        double wr = Math.toRadians(windDir);
        double hr = Math.toRadians(heading);
        double hx = Math.cos(hr);
        double hy = Math.sin(hr);
        double ax = Math.cos(wr) * w - APPARENT_SPEED * speed * hx;
        double ay = Math.sin(wr) * w - APPARENT_SPEED * speed * hy;
        double q = ax * ax + ay * ay;
        double apparent = Math.sqrt(q);
        // 1 = the apparent wind comes from dead ahead, -1 = from dead astern.
        double ahead = apparent > 1e-9 ? -(ax * hx + ay * hy) / apparent : 1;
        double beta = Math.toDegrees(Math.acos(Math.max(-1, Math.min(1, ahead))));
        double trueOff = Math.abs(signedDelta(windDir + 180, heading));

        double sheet = Math.max(0, Math.min(1, boat.getSailTrim()));
        if (boat.isBot()) {
            sheet = botSheet(boat, sheet, speed);
        }
        double eps = rig.dragAngle();
        boolean drawing = trueOff >= v.noGoDeg() && beta >= eps;
        double force = sheet * rig.power() * q;
        double drive = drawing
            ? force * Math.sin(Math.toRadians(beta - eps))
            : -BACKWIND * force * Math.sin(Math.toRadians(eps)) * Math.max(0, ahead);
        double side = force * Math.abs(Math.cos(Math.toRadians(beta - eps))) * (drawing ? 1 : LUFF_SIDE);
        double drag = (rig.windage() + (1 - sheet) * rig.luffDrag()) * q * ahead;
        double over = Math.max(0, speed - rig.softSpeed());
        double accel = drive - drag - rig.softDrag() * over * over;
        if (speed > 1e-6) {
            speed = Math.max(0, speed + (accel - rig.friction() - ROLLING * speed) * DT);
        } else if (accel > rig.breakaway()) {
            speed = (accel - rig.friction()) * DT; // broken loose
        } else {
            speed = 0;
        }
        speed = Math.min(v.maxSpeed(), speed);

        // Runner steering: needs way on; a stopped boat is walked round.
        double steer = Math.max(-1, Math.min(1, boat.getRudder()));
        double turn = v.turnGain() * steer * Math.min(1, speed / STEER_SPEED);
        if (speed < PUSH_SPEED) {
            turn += PUSH_TURN * steer * (1 - speed / PUSH_SPEED);
        }
        double demand = speed * Math.toRadians(Math.abs(turn));
        if (demand > rig.grip() && speed > 0.5) {
            // More than the runners hold: the turn widens and they skid, scrubbing speed.
            turn = Math.signum(turn) * Math.toDegrees(rig.grip() / speed);
            if (!boat.isBot()) {
                speed = Math.max(0, speed - SKID_SCRUB * (demand - rig.grip()) * DT);
            }
        }
        double nextHeading = normalize(heading + turn * DT);

        // Hiking: past what the crew holds down the windward runner lifts.
        double lateral = Math.sin(Math.toRadians(signedDelta(windDir + 180, nextHeading)));
        double heelTarget = -Math.signum(lateral) * Math.max(0, (side - rig.hikeAt()) * v.heelGain());
        double heel = boat.getHeel() + (heelTarget - boat.getHeel()) * HEEL_RESPONSE;
        boat.setHeel(heel);
        boat.setHeading(nextHeading);
        if (Math.abs(heel) >= v.capsizeDeg()) {
            // Overpowered: over she goes, onto the leeward runner and the boom.
            boat.setCapsized(true);
            boat.setCapsizedAt(now);
            boat.setSpeed(0);
            boat.setSailTrim(0);
            boat.setHeelLoad(0);
            return;
        }
        move(boat, nextHeading, speed);
    }

    /**
     * Moves the boat along its heading (no leeway: the runners hold it), in
     * short steps so a fast boat stops at the first land it meets - the
     * grounding pass then sets it back off the shore and counts the blow.
     */
    private void move(BoatState boat, double heading, double speed) {
        double rad = Math.toRadians(heading);
        double dist = speed * DT;
        int steps = Math.max(1, (int) Math.ceil(dist / SUBSTEP));
        double x = boat.getX();
        double y = boat.getY();
        for (int i = 0; i < steps; i++) {
            x += Math.cos(rad) * dist / steps;
            y += Math.sin(rad) * dist / steps;
            if (terrain.sdfAt(x, y) < 0) {
                break;
            }
        }
        speed *= edge.keep(x, y, rad);
        boat.setSpeed(speed);
        boat.setX(Math.max(0, Math.min(width, x)));
        boat.setY(Math.max(0, Math.min(height, y)));
    }

    /** Bots sail sensibly: a moderate sheet, no racing, easing off when the windward runner comes up. */
    private static double botSheet(BoatState boat, double wanted, double speed) {
        double sheet = Math.min(wanted, speed < BOT_CRUISE ? BOT_SHEET : 0.1);
        if (Math.abs(boat.getHeel()) > 0.35 * boat.getVessel().capsizeDeg()) {
            sheet *= 0.4;
        }
        return sheet;
    }

    /**
     * A board jump comes down on hard ice: a landing that would be soft on the
     * water is hard here, and dropping in fast is a crash.
     *
     * @param sinkRate vertical speed at touchdown (m/s, positive down)
     */
    static BoardJumps.Landing onIce(BoardJumps.Landing landing, double sinkRate) {
        if (landing.crashed()) {
            return landing;
        }
        if (sinkRate > ICE_CRASH_LANDING) {
            return BoardJumps.Landing.CRASH;
        }
        if (sinkRate > ICE_HARD_LANDING && landing == BoardJumps.Landing.CLEAN) {
            return BoardJumps.Landing.HARD;
        }
        return landing;
    }

    static double signedDelta(double from, double to) {
        double d = (from - to) % 360.0;
        if (d < -180.0) {
            d += 360.0;
        } else if (d > 180.0) {
            d -= 360.0;
        }
        return d;
    }

    private static double normalize(double heading) {
        double h = heading % 360;
        return h < 0 ? h + 360 : h;
    }
}
