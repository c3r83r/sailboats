package com.sailboats.simulation.model;

/**
 * The akwen sizes. World size is the width of the 16:9 lake in simulation units
 * (1 unit ~ 5 m). MEGA has 9 times the area of LARGE and GIGA 9 times that of
 * MEGA (3 times the width each, like MEDIUM to SMALL). Capacity grows much
 * slower than the area: every lake runs on the one tick thread.
 *
 * <p>SMALL, MEDIUM and LARGE are fBm island fields with a constant share of
 * land; MEGA and GIGA are archipelagos: a handful of big, round main islands
 * with small satellites and wide open water between them (see
 * {@link #isArchipelago()}).
 */
public enum LakeSize {
    SMALL(28.0, 5),
    MEDIUM(84.0, 15),
    LARGE(280.0, 30),
    MEGA(840.0, 40),   // ~4.2 x 2.4 km
    GIGA(2520.0, 60);  // ~12.6 x 7.1 km

    // Lakes are 16:9 rectangles so they fill the play window without margins.
    private static final double ASPECT = 9.0 / 16.0;

    private final double worldWidth;
    private final int capacity;

    LakeSize(double worldWidth, int capacity) {
        this.worldWidth = worldWidth;
        this.capacity = capacity;
    }

    public double getWorldWidth() {
        return worldWidth;
    }

    public double getWorldHeight() {
        return worldWidth * ASPECT;
    }

    public int getCapacity() {
        return capacity;
    }

    /** MEGA and GIGA: few big round islands and open water instead of an fBm island field. */
    public boolean isArchipelago() {
        return this == MEGA || this == GIGA;
    }

    /** Lake area relative to a LARGE lake (1 for LARGE, 9 for MEGA, 81 for GIGA). */
    public double areaVsLarge() {
        double r = worldWidth / LARGE.worldWidth;
        return r * r;
    }

    public static LakeSize fromString(String raw, LakeSize fallback) {
        if (raw == null) {
            return fallback;
        }
        try {
            return LakeSize.valueOf(raw.trim().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            return fallback;
        }
    }
}
