package com.sailboats.simulation.model;

import com.sailboats.common.dto.Season;
import java.util.Locale;

/**
 * Vessel classes and their handling. Speeds are in world units per second
 * (x4 = knots on the HUD); wind thresholds are in game knots (x2.5 = knots on
 * the HUD). Keep ids in sync with the frontend vessel catalogue.
 */
public enum VesselClass {
    //            id          maxSpd resp   turn  heelGain capsize recoverMs hp   guns  dmg   radius hit   speedScale minWind planeAt planeBoost
    SLOOP(       "sloop",     2.4,  0.050,  70,   27,      50,     4000,     100, 2,    16,   0.75,  0.70, 1.00,      0,      0,      1.0,
        new double[] {0, 28, 35, 45, 60, 90, 120, 150, 170, 180},
        new double[] {0, 0, 0.55, 0.85, 1.05, 1.18, 1.12, 0.92, 0.80, 0.78}),
    SCHOONER(    "schooner",  2.9,  0.025,  42,   17,      60,     6000,     180, 3,    16,   1.15,  1.00, 1.10,      0,      0,      1.0,
        new double[] {0, 32, 40, 50, 65, 90, 120, 150, 170, 180},
        new double[] {0, 0, 0.45, 0.75, 0.98, 1.20, 1.22, 1.05, 0.90, 0.85}),
    OMEGA(       "omega",     2.3,  0.090,  105,  38,      46,     2500,     60,  1,    10,   0.55,  0.50, 0.90,      0,      6.4,    1.25,
        new double[] {0, 30, 38, 45, 60, 90, 120, 150, 170, 180},
        new double[] {0, 0, 0.50, 0.80, 1.00, 1.15, 1.15, 0.95, 0.82, 0.78}),
    WINDSURF(    "windsurf",  4.0,  0.120,  125,  30,      50,     2500,     40,  0,    0,    0.40,  0.35, 0.70,      0,      4.0,    2.0,
        new double[] {0, 40, 48, 55, 70, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.40, 0.70, 1.00, 1.20, 1.25, 1.05, 0.75, 0.60}),
    KITE(        "kite",      5.0,  0.150,  140,  26,      55,     3000,     40,  0,    0,    0.40,  0.35, 2.20,      6.0,    0,      1.0,
        new double[] {0, 34, 40, 48, 60, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.55, 0.85, 1.05, 1.15, 1.10, 0.90, 0.65, 0.50}),
    // Jet ski: no sails at all (flat zero polar); maxSpd is its top speed under
    // the engine, resp its throttle response, turn the jet's turn rate (deg/s).
    JETSKI(      "jetski",    6.5,  0.060,  115,  0,       90,     2500,     50,  0,    0,    0.42,  0.36, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    // Multihulls (see service/Multihulls): heelGain is the heel gained per unit
    // of rig pressure once a hull flies. Beach catamaran (Hobie 16 / F18 class,
    // 5.2 m): light and fast, best on a reach; no ballast, so it flies a hull in
    // a breeze and goes over when overpowered.
    CATAMARAN(   "catamaran", 5.0,  0.070,  75,   14,      30,     5000,     55,  0,    0,    0.55,  0.48, 1.00,      0,      0,      1.0,
        new double[] {0, 35, 42, 50, 65, 90, 110, 135, 155, 170, 180},
        new double[] {0, 0, 0.75, 1.20, 1.70, 2.15, 2.30, 1.95, 1.40, 1.05, 0.95}),
    // 15 m cruising catamaran: heavy and very stable (lifts a hull only when hard
    // pressed, a few degrees, and never capsizes), points poorly, twin inboard diesels.
    LUXCAT(      "luxcat",    3.4,  0.030,  45,   2.0,     90,     8000,     240, 0,    0,    1.55,  1.40, 1.00,      0,      0,      1.0,
        new double[] {0, 40, 48, 55, 70, 90, 115, 140, 160, 180},
        new double[] {0, 0, 0.60, 0.90, 1.15, 1.32, 1.38, 1.20, 1.00, 0.90}),
    // Ultim-class ocean racing trimaran (32 m x 23 m, a 35 m mast): far faster
    // than the wind on a reach, but slow to get going and to turn; it flies its
    // windward float in a breeze.
    TRIMARAN(    "trimaran",  11.0, 0.012,  22,   4.5,     16,     15000,    200, 0,    0,    3.10,  2.80, 1.00,      0,      0,      1.0,
        new double[] {0, 38, 45, 55, 70, 90, 110, 130, 150, 165, 180},
        new double[] {0, 0, 1.30, 2.20, 3.10, 3.60, 3.80, 3.40, 2.60, 1.90, 1.50}),
    // Luxury sport yacht (19 m): engines only, like the jet ski - maxSpd is its
    // top speed (13.5 units/s = 54 kn = 100 km/h), turn its rudders' rate (deg/s);
    // the drive itself is in service/MotorYacht.
    MOTORYACHT(  "motoryacht", 13.5, 0.020,  34,   0,       90,     8000,     220, 0,    0,    1.80,  1.60, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    // Winter (frozen lake) craft. Iceboats (bojery) sail on IceSailing's
    // apparent-wind model: maxSpd is the hard cap, turn the runner steering
    // rate at speed, heelGain the hiking (deg per unit of side force above the
    // lift-off), and the polar only the terminal speed / true wind by course for
    // the bots and the HUD. Ice boards ride the board physics on the ice.
    ICEBOAT_DN(  "iceboat_dn", 14.0, 0.05,  95,   1.6,     30,     3500,     50,  0,    0,    0.38,  0.34, 1.00,      0,      0,      1.0,
        new double[] {0, 25, 30, 35, 45, 60, 90, 110, 135, 160, 180},
        new double[] {0, 0, 2.9, 3.8, 5.5, 6.9, 7.4, 7.4, 7.0, 4.2, 1.3}),
    ICEBOAT_DUO( "iceboat_duo", 13.5, 0.05, 80,   1.8,     32,     4500,     70,  0,    0,    0.55,  0.50, 1.00,      0,      0,      1.0,
        new double[] {0, 25, 30, 35, 45, 60, 90, 110, 135, 160, 180},
        new double[] {0, 0, 2.6, 3.5, 5.1, 6.4, 6.9, 6.8, 6.5, 2.7, 1.2}),
    ICEBOAT_CLASSIC("iceboat_classic", 15.0, 0.05, 50, 2.0, 30,     6000,     120, 0,    0,    1.20,  1.10, 1.00,      0,      0,      1.0,
        new double[] {0, 27, 32, 37, 47, 62, 90, 110, 135, 160, 180},
        new double[] {0, 0, 3.0, 4.0, 5.8, 7.5, 7.9, 7.9, 7.5, 2.2, 1.0}),
    ICE_WINDSURF("ice_windsurf", 8.0,  0.100,  110,  30,      50,     2500,     40,  0,    0,    0.40,  0.35, 2.00,      0,      0,      1.0,
        new double[] {0, 35, 45, 55, 70, 90, 120, 145, 165, 180},
        new double[] {0, 0, 1.2, 2.0, 2.8, 3.2, 3.3, 2.8, 2.0, 1.4}),
    ICE_KITE(    "ice_kite",  8.5,  0.150,  130,  26,      55,     3000,     40,  0,    0,    0.40,  0.35, 4.50,      4.0,    0,      1.0,
        new double[] {0, 32, 40, 48, 60, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.55, 0.85, 1.05, 1.15, 1.10, 0.90, 0.65, 0.50}),
    // Aircraft (service/Aircraft): they fly, start from their own landing sites
    // and float on their floats. No sails (flat zero polar); maxSpd is the top
    // airspeed (units/s; x10 = HUD knots, the wind's scale), turn the most it
    // turns (deg/s); the flight model itself is in service/Aircraft.
    HELICOPTER(  "helicopter", 10.0, 0.05,  70,   0,       90,     4000,     80,  0,    0,    0.95,  0.85, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    FLOATPLANE(  "floatplane", 11.5, 0.05,  32,   0,       90,     4000,     90,  0,    0,    1.00,  0.90, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    PARAGLIDER(  "paraglider", 2.6,  0.05,  32,   0,       90,     3000,     30,  0,    0,    0.35,  0.40, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    PARAMOTOR(   "paramotor", 2.9,  0.05,  32,   0,       90,     3000,     35,  0,    0,    0.40,  0.45, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    BALLOON(     "balloon",   6.0,  0.05,  12,   0,       90,     4000,     60,  0,    0,    0.60,  0.90, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    // Surfers (service/Surfing): paddle out, catch a wave, ride its face. No sails
    // (flat zero polar); maxSpd is the top speed on a wave (units/s), turn the
    // carve rate (deg/s). The foil board flies above the water on its foil.
    SURFING(     "surfing",   6.0,  0.05,  75,   0,       90,     3000,     30,  0,    0,    0.35,  0.30, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    FOILSURFING( "foilsurfing", 8.0, 0.05, 70,   0,       90,     3000,     30,  0,    0,    0.35,  0.30, 1.00,      0,      0,      1.0,
        new double[] {0, 180},
        new double[] {0, 0}),
    // Foiling craft (service/Foils): above its take-off speed a hydrofoil lifts
    // the board or the hull clear of the water and it flies on with little drag
    // over the smaller waves, much faster and on in lighter wind. maxSpd is the
    // top speed on the foil; the polar is the speed in the water, which Foils
    // scales up while flying. Summer only (on the ice they take their siblings).
    // Windsurfing on a foil: the windsurf rig (and its sizes); the pump key (or Space) pumps.
    WINDFOIL(    "windfoil",  6.0,  0.100,  110,  30,      50,     2500,     40,  0,    0,    0.40,  0.35, 0.70,      0,      0,      1.0,
        new double[] {0, 36, 44, 52, 66, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.45, 0.75, 1.02, 1.22, 1.25, 1.02, 0.72, 0.55}),
    // Kitesurfing on a foil: the kite (and its sizes) on a foil board; it flies from lighter wind.
    KITEFOIL(    "kitefoil",  6.5,  0.140,  120,  26,      55,     3000,     40,  0,    0,    0.40,  0.35, 2.20,      3.2,    0,      1.0,
        new double[] {0, 30, 36, 44, 58, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.55, 0.88, 1.08, 1.15, 1.10, 0.90, 0.65, 0.50}),
    // Wingfoil: a hand-held inflatable wing (no mast foot, no lines) on a foil board, pumped onto the foil.
    WINGFOIL(    "wingfoil",  5.2,  0.100,  100,  24,      55,     2500,     40,  0,    0,    0.40,  0.35, 0.62,      0,      0,      1.0,
        new double[] {0, 40, 48, 55, 70, 90, 120, 145, 165, 180},
        new double[] {0, 0, 0.42, 0.70, 1.00, 1.20, 1.25, 1.05, 0.78, 0.62}),
    // Moth: the narrow one-person foiling dinghy (3.4 m, wing racks) with a main and a small jib.
    MOTH(        "moth",      7.5,  0.080,  95,   24,      40,     3000,     45,  0,    0,    0.45,  0.40, 0.90,      0,      0,      1.0,
        new double[] {0, 34, 42, 50, 65, 90, 120, 150, 170, 180},
        new double[] {0, 0, 0.62, 0.92, 1.12, 1.25, 1.20, 1.00, 0.85, 0.80}),
    // Foiling catamaran (Nacra 17 / F50 style, 5.3 m): flies both hulls on its curved foils.
    FOILCAT(     "foilcat",   9.0,  0.060,  60,   10,      28,     6000,     60,  0,    0,    0.55,  0.48, 1.00,      0,      0,      1.0,
        new double[] {0, 33, 40, 48, 62, 90, 110, 135, 155, 170, 180},
        new double[] {0, 0, 0.80, 1.25, 1.75, 2.15, 2.30, 1.95, 1.40, 1.05, 0.95}),
    // Foiling Ultim (32 m x 23 m): the ocean trimaran up on its foils, the fastest thing under sail.
    FOILTRI(     "foiltri",   14.0, 0.012,  22,   4.0,     16,     15000,    200, 0,    0,    3.10,  2.80, 1.00,      0,      0,      1.0,
        new double[] {0, 36, 44, 54, 70, 90, 110, 130, 150, 165, 180},
        new double[] {0, 0, 1.35, 2.25, 3.15, 3.60, 3.80, 3.40, 2.60, 1.90, 1.50});

    /** Kites crash when the power (true wind x sheet) exceeds this, in world units of wind. */
    public static final double KITE_OVERPOWER = 3.6;

    private final String id;
    private final double maxSpeed;
    private final double speedResponse;
    private final double turnGain;
    private final double heelGain;
    private final double capsizeDeg;
    private final long recoverMs;
    private final double hitPoints;
    private final int gunsPerSide;
    private final double projectileDamage;
    private final double collisionRadius;
    private final double hitRadius;
    private final double speedScale;
    private final double minWindKnots;
    private final double planingKnots;
    private final double planingBoost;
    private final double[] polarBeta;
    private final double[] polarValue;

    VesselClass(String id, double maxSpeed, double speedResponse, double turnGain, double heelGain, double capsizeDeg,
                long recoverMs, double hitPoints, int gunsPerSide, double projectileDamage, double collisionRadius,
                double hitRadius, double speedScale, double minWindKnots, double planingKnots, double planingBoost,
                double[] polarBeta, double[] polarValue) {
        this.id = id;
        this.maxSpeed = maxSpeed;
        this.speedResponse = speedResponse;
        this.turnGain = turnGain;
        this.heelGain = heelGain;
        this.capsizeDeg = capsizeDeg;
        this.recoverMs = recoverMs;
        this.hitPoints = hitPoints;
        this.gunsPerSide = gunsPerSide;
        this.projectileDamage = projectileDamage;
        this.collisionRadius = collisionRadius;
        this.hitRadius = hitRadius;
        this.speedScale = speedScale;
        this.minWindKnots = minWindKnots;
        this.planingKnots = planingKnots;
        this.planingBoost = planingBoost;
        this.polarBeta = polarBeta;
        this.polarValue = polarValue;
    }

    public static VesselClass fromId(String raw, VesselClass fallback) {
        if (raw == null) {
            return fallback;
        }
        String key = raw.trim().toLowerCase(Locale.ROOT);
        for (VesselClass v : values()) {
            if (v.id.equals(key)) {
                return v;
            }
        }
        return fallback;
    }

    /** Speed polar: terminal speed as a fraction of true wind for angle off the wind beta (0..180). */
    public double polar(double beta) {
        double b = Math.abs(beta);
        if (b <= polarBeta[0]) {
            return polarValue[0];
        }
        for (int i = 1; i < polarBeta.length; i++) {
            if (b <= polarBeta[i]) {
                double t = (b - polarBeta[i - 1]) / (polarBeta[i] - polarBeta[i - 1]);
                return polarValue[i - 1] + t * (polarValue[i] - polarValue[i - 1]);
            }
        }
        return polarValue[polarValue.length - 1];
    }

    /**
     * Edge of the no-go zone (podręcznik s. 32): the last angle off the wind at
     * which the polar is still zero. Shared by the physics, the helm, the HUD
     * and the bots.
     */
    public double noGoDeg() {
        return polarBeta[1];
    }

    /** Best angle off the wind for working upwind: the one with the most VMG (polar x cos). */
    public double bestUpwindDeg() {
        double best = noGoDeg() + 10;
        double bestVmg = -1;
        for (double b = noGoDeg() + 1; b <= 80; b += 1) {
            double vmg = polar(b) * Math.cos(Math.toRadians(b));
            if (vmg > bestVmg) {
                bestVmg = vmg;
                best = b;
            }
        }
        return best;
    }

    /** Incoming damage multiplier so health stays a 0..100 percentage for every class. */
    public double damageFactor() {
        return 100.0 / hitPoints;
    }

    /**
     * Ballasted keelboats (sloop, schooner) have positive stability to ~120 deg
     * and right themselves: they heel hard and round up, but never capsize
     * (podręcznik żeglarza s. 12, 39). Dinghies and boards can.
     */
    public boolean ballasted() {
        return this == SLOOP || this == SCHOONER;
    }

    /** Engine-only craft (jet ski, motor yacht): throttle and helm, the wind does not drive them. */
    public boolean motorOnly() {
        return this == JETSKI || this == MOTORYACHT;
    }

    /**
     * Aircraft (helicopter, floatplane, paraglider, paramotor, hot-air balloon):
     * they fly (service/Aircraft), start from their own landing sites and float
     * on their floats. Unarmed, nobody boards them, the bots leave them alone;
     * open water only (on a frozen lake their pilots take an iceboat).
     */
    public boolean aircraft() {
        return this == HELICOPTER || this == FLOATPLANE || this == PARAGLIDER || this == PARAMOTOR || this == BALLOON;
    }

    /** Boards (windsurf, kite, wing; on water or on ice): a rider, a rig that can lie down, no anchor. */
    public boolean board() {
        return windsurf() || kite() || wing();
    }

    /**
     * Foiling craft (service/Foils): the windfoil, the kitefoil, the wingfoil,
     * the Moth, the foiling catamaran and the foiling trimaran. They fly on a
     * hydrofoil above their take-off speed; summer only.
     */
    public boolean foil() {
        return this == WINDFOIL || this == KITEFOIL || this == WINGFOIL || this == MOTH || this == FOILCAT
            || this == FOILTRI;
    }

    /** The wingfoil's hand-held wing: no mast foot, no lines; the board code otherwise as a windsurf's. */
    public boolean wing() {
        return this == WINGFOIL;
    }

    /**
     * Pumped onto the foil, in rhythm (service/Foils): the pump key ({@code lift})
     * on the windfoil, the wingfoil, the kitefoil, the Moth and the foiling cat;
     * on the windfoil and the wingfoil the jump key too. The big foiling trimaran
     * is far too big to pump; the foil surfboard pumps its own way (service/Surfing).
     */
    public boolean pumps() {
        return this == WINDFOIL || this == WINGFOIL || this == KITEFOIL || this == MOTH || this == FOILCAT;
    }

    /** Draws so little that it rides over lagoon bars (boards, the jet ski, the beach catamaran; on ice the iceboats too). */
    public boolean shallowDraft() {
        return board() || this == JETSKI || this == CATAMARAN || iceboat() || surf();
    }

    /** Sailing multihulls (catamarans, the trimaran): heel and capsize follow service/Multihulls. */
    public boolean multihull() {
        return this == CATAMARAN || this == LUXCAT || this == TRIMARAN || this == FOILCAT || this == FOILTRI;
    }

    /** Runs up a sandy beach unhurt and stops at the water's edge (boards, the beach catamaran). */
    public boolean beachable() {
        return board() || this == CATAMARAN || surf();
    }

    /**
     * How hard this hull hits another in a collision (1 = a yacht). A jet ski is
     * light: ramming hurts the jet ski, not the boat it runs into; the beach cat
     * is light too, while the big cruising cat, the trimaran and the motor yacht
     * weigh many tons.
     */
    public double ramWeight() {
        return switch (this) {
            case JETSKI -> 0.25;
            case CATAMARAN -> 0.35;
            case LUXCAT, MOTORYACHT -> 1.4;
            case TRIMARAN -> 1.5;
            // Ice craft are light frames on runners (but they close fast).
            case ICE_WINDSURF, ICE_KITE -> 0.2;
            case SURFING, FOILSURFING -> 0.1;
            case ICEBOAT_DN -> 0.3;
            case ICEBOAT_DUO -> 0.4;
            case ICEBOAT_CLASSIC -> 0.7;
            // Aircraft on their floats: light frames (a paraglider is a pilot in a harness).
            case PARAGLIDER, PARAMOTOR -> 0.1;
            case BALLOON -> 0.2;
            case HELICOPTER, FLOATPLANE -> 0.5;
            // The foiling dinghy and cat are as light as the beach cat; the foiling Ultim as heavy as the trimaran.
            case MOTH -> 0.3;
            case FOILCAT -> 0.35;
            case FOILTRI -> 1.5;
            default -> 1.0;
        };
    }

    /** Keelboats carry a small outboard, the cruising cat and the trimaran inboard engines; boards do not. */
    public boolean hasEngine() {
        return this == SLOOP || this == SCHOONER || this == OMEGA || inboard();
    }

    /** Inboard engines (cruising cat, trimaran): nothing to lower, they only start and stop. */
    public boolean inboard() {
        return this == LUXCAT || this == TRIMARAN || this == FOILTRI;
    }

    /** Speed under the outboard at full throttle, world units/s (HUD knots / 4). */
    public double motorSpeed() {
        return switch (this) {
            case SLOOP -> 1.3;
            case SCHOONER -> 1.2;
            case OMEGA -> 0.9;
            case LUXCAT -> 2.2;
            case TRIMARAN -> 1.6;
            case FOILTRI -> 1.6;
            default -> 0;
        };
    }

    /**
     * Speed under the outboard at full astern, world units/s: a propeller
     * pitched to drive ahead pushes astern far less well, and a hull backs up
     * stern first - some 35-45% of the speed ahead (least for the heavy schooner).
     */
    public double motorAsternSpeed() {
        return switch (this) {
            case SLOOP -> 0.52;
            case SCHOONER -> 0.44;
            case OMEGA -> 0.38;
            case LUXCAT -> 0.9;
            case TRIMARAN -> 0.6;
            case FOILTRI -> 0.6;
            default -> 0;
        };
    }

    public boolean armed() {
        return gunsPerSide > 0;
    }

    public boolean planes() {
        return planingKnots > 0;
    }

    public boolean needsKiteWind() {
        return minWindKnots > 0;
    }

    public String id() {
        return id;
    }

    public double maxSpeed() {
        return maxSpeed;
    }

    public double speedResponse() {
        return speedResponse;
    }

    public double turnGain() {
        return turnGain;
    }

    public double heelGain() {
        return heelGain;
    }

    public double capsizeDeg() {
        return capsizeDeg;
    }

    public long recoverMs() {
        return recoverMs;
    }

    public int gunsPerSide() {
        return gunsPerSide;
    }

    public double projectileDamage() {
        return projectileDamage;
    }

    public double collisionRadius() {
        return collisionRadius;
    }

    public double hitRadius() {
        return hitRadius;
    }

    public double speedScale() {
        return speedScale;
    }

    public double minWindKnots() {
        return minWindKnots;
    }

    public double planingKnots() {
        return planingKnots;
    }

    public double planingBoost() {
        return planingBoost;
    }

    // ---- Seasons --------------------------------------------------------------

    /** Iceboats (bojery): a sail on three runners (physics in IceSailing). */
    public boolean iceboat() {
        return this == ICEBOAT_DN || this == ICEBOAT_DUO || this == ICEBOAT_CLASSIC;
    }

    /** Ice craft: only on a frozen lake. Everything else only on open water. */
    public boolean ice() {
        return iceboat() || this == ICE_WINDSURF || this == ICE_KITE;
    }

    /** A kite (on water, on skates or on a foil): the kite flight and its wind window. */
    public boolean kite() {
        return this == KITE || this == ICE_KITE || this == KITEFOIL;
    }

    /** Surfers (surfboard, foil board): paddling and riding waves, see service/Surfing. */
    public boolean surf() {
        return this == SURFING || this == FOILSURFING;
    }

    /** A windsurf rig (on water, on skates or on a foil). */
    public boolean windsurf() {
        return this == WINDSURF || this == ICE_WINDSURF || this == WINDFOIL;
    }

    /**
     * The craft a sailor of this one takes out in {@code season}: itself when it
     * belongs there, else its counterpart (on ice the yacht becomes the
     * two-person iceboat, the schooner, the luxury catamaran, the trimaran and
     * the motor yacht the big classic one, the dinghy and the jet ski the
     * one-person DN, the boards go on skates; any other summer craft (the beach
     * catamaran, the aircraft) the two-person iceboat; and back again on open water).
     */
    public VesselClass forSeason(Season season) {
        boolean frozen = Season.orSummer(season).frozen();
        if (frozen == ice()) {
            return this;
        }
        return frozen ? onIce() : onWater();
    }

    private VesselClass onIce() {
        return switch (this) {
            case SCHOONER, LUXCAT, TRIMARAN, MOTORYACHT -> ICEBOAT_CLASSIC; // the big ones: the big crew boat
            case OMEGA, JETSKI -> ICEBOAT_DN;
            case WINDSURF -> ICE_WINDSURF;
            case KITE -> ICE_KITE;
            case SURFING -> ICE_WINDSURF;
            case FOILSURFING -> ICE_KITE;
            // The foils are summer craft: on the ice their sailors take the nearest sibling.
            case WINDFOIL, WINGFOIL -> ICE_WINDSURF;
            case KITEFOIL -> ICE_KITE;
            case MOTH -> ICEBOAT_DN;
            case FOILTRI -> ICEBOAT_CLASSIC;
            default -> ICEBOAT_DUO;
        };
    }

    private VesselClass onWater() {
        return switch (this) {
            case ICEBOAT_DN -> OMEGA;
            case ICEBOAT_CLASSIC -> SCHOONER;
            case ICE_WINDSURF -> WINDSURF;
            case ICE_KITE -> KITE;
            default -> SLOOP;
        };
    }
}
