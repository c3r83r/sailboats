package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;

/**
 * Kite and windsurf-sail sizes, per rig type (any craft that flies a kite or
 * carries a windsurf rig has them). Kiters pick the kite for the conditions
 * when they leave the beach: smaller in a blow, bigger in light air, a huge
 * ram-air foil kite below ~13 kn. The sizes are matched to a reference rider
 * of {@link #REF_RIDER_KG}; the reference kite / sail is the one the physics
 * was tuned with, so its {@link #ratio} is 1.
 */
public final class Gear {
    public static final double REF_RIDER_KG = 75;
    /** Inflatable (LEI) kites, then the ram-air foil kites (index {@link #LEI_KITES} on). */
    public static final double[] KITE_AREAS = {3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 17, 15, 18, 21, 25};
    public static final int LEI_KITES = 12;
    public static final double[] SAIL_AREAS = {2.5, 3.0, 3.7, 4.2, 4.7, 5.3, 5.8, 6.4, 7.0, 7.8, 8.6, 9.5, 11};
    /** Sails from this area up are cambered. */
    public static final double CAMBER_FROM = 7.8;
    public static final double REF_KITE = 9;
    public static final double REF_SAIL = 5.8;
    /** Table index of the reference kite (9 m2) and sail (5.8 m2). */
    private static final int REF_INDEX = 6;
    /** Below this wind the kiter flies a foil kite. */
    public static final double FOIL_KITE_BELOW_KNOTS = 13;
    /** Speed (world units/s) under which the rider counts as stopped and may swap. */
    public static final double STOPPED_SPEED = 0.3;

    private Gear() {
    }

    /** 1 = the rig of a kite, 2 = a windsurf rig, 0 = nothing to size. */
    public static int kind(VesselClass v) {
        return v.kite() ? 1 : v.windsurf() ? 2 : 0;
    }

    public static boolean has(VesselClass v) {
        return kind(v) != 0;
    }

    public static int count(VesselClass v) {
        int k = kind(v);
        return k == 1 ? KITE_AREAS.length : k == 2 ? SAIL_AREAS.length : 0;
    }

    private static double ref(int kind) {
        return kind == 1 ? REF_KITE : REF_SAIL;
    }

    /** The index in force: the reference size when none was picked. */
    public static int indexOf(BoatState b) {
        int k = kind(b.getVessel());
        if (k == 0) {
            return -1;
        }
        int i = b.getGearIdx();
        return i >= 0 && i < count(b.getVessel()) ? i : REF_INDEX;
    }

    public static double area(BoatState b) {
        int k = kind(b.getVessel());
        if (k == 0) {
            return 0;
        }
        int i = indexOf(b);
        return k == 1 ? KITE_AREAS[i] : SAIL_AREAS[i];
    }

    public static boolean foilKite(BoatState b) {
        return kind(b.getVessel()) == 1 && indexOf(b) >= LEI_KITES;
    }

    public static boolean cambered(BoatState b) {
        return kind(b.getVessel()) == 2 && area(b) >= CAMBER_FROM;
    }

    /** Area against the reference: 1 for the reference rig. */
    public static double ratio(BoatState b) {
        int k = kind(b.getVessel());
        return k == 0 ? 1 : area(b) / ref(k);
    }

    /** Pull of a kite / drive of a sail relative to the reference (a foil kite pulls a little less per m2). */
    public static double power(BoatState b) {
        return ratio(b) * (foilKite(b) ? 0.85 : 1.0);
    }

    /** Speed gain of the rig: grows less than linearly (the board is limited by its hull). */
    public static double driveGain(BoatState b) {
        return Math.pow(power(b), 0.6);
    }

    private static double inverseRoot(BoatState b, double lo, double hi) {
        return Math.max(lo, Math.min(hi, Math.pow(1 / Math.max(0.2, ratio(b)), 0.5)));
    }

    /** A bigger kite flies and turns slower through the window, a smaller one faster. */
    public static double pace(BoatState b) {
        return inverseRoot(b, 0.6, 1.45) * (foilKite(b) ? 0.9 : 1.0);
    }

    /** Wind (kn) a kite launches at: a big or foil kite flies in less, a small one needs more. */
    public static double launchKnots(BoatState b, double baseKnots) {
        return baseKnots * inverseRoot(b, 0.6, 1.6) * (foilKite(b) ? 0.8 : 1.0);
    }

    /** Wind (kn) a windsurfer starts planing at: a big sail gets there sooner. */
    public static double planingKnots(BoatState b, double baseKnots) {
        return baseKnots * inverseRoot(b, 0.6, 1.5);
    }

    /** The size the rider would pick for this wind (index into the table of the craft's rig). */
    public static int defaultIndex(VesselClass v, double knots) {
        int k = kind(v);
        if (k == 0) {
            return -1;
        }
        double wind = Math.max(3, knots);
        double ideal = ref(k) * Math.pow(17.0 / wind, 2);
        if (k == 1) {
            boolean foil = wind < FOIL_KITE_BELOW_KNOTS;
            return nearest(KITE_AREAS, foil ? LEI_KITES : 0, foil ? KITE_AREAS.length : LEI_KITES, ideal);
        }
        return nearest(SAIL_AREAS, 0, SAIL_AREAS.length, ideal);
    }

    private static int nearest(double[] areas, int from, int to, double target) {
        int best = from;
        for (int i = from; i < to; i++) {
            if (Math.abs(areas[i] - target) < Math.abs(areas[best] - target)) {
                best = i;
            }
        }
        return best;
    }

    /** Picks the size for the wind when the boat has none for this rig yet (launch, or a new craft). */
    public static void pickIfNeeded(BoatState b, double knots) {
        int k = kind(b.getVessel());
        if (k == 0) {
            b.setGearIdx(-1);
            b.setGearKind(0);
        } else if (b.getGearKind() != k || b.getGearIdx() < 0) {
            b.setGearIdx(defaultIndex(b.getVessel(), knots));
            b.setGearKind(k);
        }
    }

    /** A size request applies only to a rider who is stopped (and not in the air). Returns whether it changed. */
    public static boolean request(BoatState b, int wanted) {
        if (!has(b.getVessel()) || wanted < 0 || wanted >= count(b.getVessel()) || wanted == indexOf(b)) {
            return false;
        }
        if (b.getSpeed() > STOPPED_SPEED || b.isAirborne() || b.isCapsized()) {
            return false;
        }
        b.setGearIdx(wanted);
        b.setGearKind(kind(b.getVessel()));
        return true;
    }
}
