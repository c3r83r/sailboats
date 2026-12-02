package com.sailboats.simulation.service;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.world.TerrainGrid;

/**
 * Where a hull meets the water, for the shore and the lake edge. The small
 * craft are points (their centre runs aground, as it always has); the
 * multihulls and the motor yacht are too big for that - a 32 m trimaran would
 * push its bow 16 m up the beach before its middle touched it - so they carry
 * probe points round their outline: bows, sterns, the sides, each hull and
 * float of a multihull. The point deepest in land runs aground first, and the
 * whole outline stays inside the lake.
 *
 * <p>Points are in world units in the boat's frame (+x toward the bow, +y to
 * starboard), at the catalogue length and beam (as drawn in 2D).
 */
final class HullFootprint {

    // Two hulls, bows and sterns.
    private static final double[][] CATAMARAN = {
        {0.52, 0.21}, {0.52, -0.21}, {-0.5, 0.21}, {-0.5, -0.21},
    };
    // Two hulls: bows, the widest point amidships, the transoms.
    private static final double[][] LUXCAT = {
        {1.5, 0.63}, {1.5, -0.63}, {0, 0.8}, {0, -0.8}, {-1.42, 0.65}, {-1.42, -0.65},
    };
    // Main hull bow and stern, each float's bow, stern and outer side amidships.
    private static final double[][] TRIMARAN = {
        {3.2, 0}, {-3.05, 0}, {2.5, 2.15}, {2.5, -2.15}, {-2.7, 2.15}, {-2.7, -2.15}, {0, 2.3}, {0, -2.3},
    };
    // Stem, the shoulders of the bow, beam amidships, the transom corners.
    private static final double[][] MOTORYACHT = {
        {1.9, 0}, {1.2, 0.42}, {1.2, -0.42}, {0, 0.5}, {0, -0.5}, {-1.85, 0.47}, {-1.85, -0.47},
    };

    private HullFootprint() {
    }

    /** The probe points of a vessel, or null for a point hull. */
    static double[][] points(VesselClass v) {
        return switch (v) {
            case CATAMARAN -> CATAMARAN;
            case LUXCAT -> LUXCAT;
            case TRIMARAN -> TRIMARAN;
            case MOTORYACHT -> MOTORYACHT;
            // The foiling cat and trimaran are their siblings' hulls on foils.
            case FOILCAT -> CATAMARAN;
            case FOILTRI -> TRIMARAN;
            default -> null;
        };
    }

    /** Distance from the centre to the farthest probe: the open water the hull needs round it (0 = a point). */
    static double radius(VesselClass v) {
        double[][] pts = points(v);
        double r = 0;
        if (pts != null) {
            for (double[] p : pts) {
                r = Math.max(r, Math.hypot(p[0], p[1]));
            }
        }
        return r;
    }

    /**
     * How far the outline reaches from the centre toward each side of the lake
     * at this heading: {-x, +x, -y, +y} (all >= 0; zeros for a point hull).
     */
    static void edgeMargins(VesselClass v, double headingRad, double[] out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        out[3] = 0;
        double[][] pts = points(v);
        if (pts == null || !Double.isFinite(headingRad)) {
            return;
        }
        double c = Math.cos(headingRad);
        double s = Math.sin(headingRad);
        for (double[] p : pts) {
            double wx = p[0] * c - p[1] * s;
            double wy = p[0] * s + p[1] * c;
            out[0] = Math.max(out[0], -wx);
            out[1] = Math.max(out[1], wx);
            out[2] = Math.max(out[2], -wy);
            out[3] = Math.max(out[3], wy);
        }
    }

    /**
     * The probe deepest inside land (smallest signed distance to the shore):
     * {x, y, sdf}. A point hull is probed at its centre.
     */
    static double[] deepest(BoatState boat, TerrainGrid grid) {
        double x = boat.getX();
        double y = boat.getY();
        double[][] pts = points(boat.getVessel());
        double[] best = {x, y, grid.sdfAt(x, y)};
        if (pts == null) {
            return best;
        }
        double h = Math.toRadians(boat.getHeading());
        double c = Math.cos(h);
        double s = Math.sin(h);
        for (double[] p : pts) {
            double px = x + p[0] * c - p[1] * s;
            double py = y + p[0] * s + p[1] * c;
            double sdf = grid.sdfAt(px, py);
            if (sdf < best[2]) {
                best[0] = px;
                best[1] = py;
                best[2] = sdf;
            }
        }
        return best;
    }
}
