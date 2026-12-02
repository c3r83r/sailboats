package com.sailboats.simulation.model;

import java.util.EnumSet;
import java.util.Set;

/**
 * The headsail a keelboat or a big multihull flies (keep in sync with the
 * frontend's helm/foresails.ts). The working jib does every point of sail.
 * The bigger sails each have a window of courses (deg off the wind) where they
 * add drive, fading out over {@link #EDGE_DEG} at its edges; outside it they
 * collapse. They also heel the boat harder, so in a breeze they overpower it
 * (a keelboat broaches, a multihull flies a hull and can go over).
 * <ul>
 *   <li>genoa (genua): a big overlapping jib, a little more drive on most courses;</li>
 *   <li>code zero: a huge flat reacher from the masthead to the bowsprit, close and beam reaches;</li>
 *   <li>gennaker: an asymmetric spinnaker tacked at the bow, broad reaches;</li>
 *   <li>spinnaker: a symmetric one on a pole to windward, the deep runs, dead downwind included.</li>
 * </ul>
 * The client computes the drive with the sail (sailTrim up to {@link #maxTrim()});
 * the server only lets it count where the sail can actually draw ({@link #trimCap}).
 */
public enum Foresail {
    //         id           extra drive  from  to    heel load
    JIB(       "jib",       0,           0,    180,  1.0),
    GENOA(     "genoa",     0.06,        38,   150,  1.25),
    CODE_ZERO( "code0",     0.12,        55,   125,  1.4),
    GENNAKER(  "gennaker",  0.18,        95,   168,  1.3),
    SPINNAKER( "spinnaker", 0.24,        120,  180,  1.2);

    /** Degrees over which a sail's extra drive fades in and out at the edges of its window. */
    public static final double EDGE_DEG = 10;

    private final String id;
    private final double boost;
    private final double from;
    private final double to;
    private final double heel;

    Foresail(String id, double boost, double from, double to, double heel) {
        this.id = id;
        this.boost = boost;
        this.from = from;
        this.to = to;
        this.heel = heel;
    }

    public String id() {
        return id;
    }

    /** Most drive the client may report with this sail (1 = the working jib's full drive). */
    public double maxTrim() {
        return 1 + boost;
    }

    /** Most sail load the client may report with this sail (it heels the boat harder). */
    public double maxHeelLoad() {
        return heel;
    }

    /** Drive that counts at `beta` degrees off the wind: the extra only inside the sail's window. */
    public double trimCap(double beta) {
        return 1 + boost * window(beta);
    }

    /** 1 inside the window of courses, fading to 0 over EDGE_DEG beyond its edges. */
    public double window(double beta) {
        double b = Math.abs(beta);
        if (b >= from && b <= to) {
            return 1;
        }
        double off = b < from ? from - b : b - to;
        return Math.max(0, 1 - off / EDGE_DEG);
    }

    /** Only a jib or a genoa goes on the whisker pole, wing on wing. */
    public boolean poled() {
        return this == JIB || this == GENOA;
    }

    /** The headsails a class carries; the jib only for anything not listed. */
    public static Set<Foresail> wardrobe(VesselClass v) {
        return switch (v) {
            case SLOOP -> EnumSet.of(JIB, GENOA, GENNAKER, SPINNAKER);
            case SCHOONER -> EnumSet.of(JIB, GENOA, CODE_ZERO, SPINNAKER);
            case LUXCAT -> EnumSet.of(JIB, GENOA, CODE_ZERO, GENNAKER);
            case TRIMARAN -> EnumSet.of(JIB, CODE_ZERO, GENNAKER);
            case FOILTRI -> EnumSet.of(JIB, CODE_ZERO, GENNAKER);
            default -> EnumSet.of(JIB);
        };
    }

    /** The sail `id` if the class carries it, else the jib. */
    public static Foresail of(VesselClass v, String id) {
        if (id != null) {
            for (Foresail f : wardrobe(v)) {
                if (f.id.equals(id)) {
                    return f;
                }
            }
        }
        return JIB;
    }
}
