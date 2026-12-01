package com.sailboats.simulation.world;

import java.util.Base64;

/**
 * Regular grid over the lake with a signed terrain height and a signed distance
 * field (SDF) to the coastline. All land queries of the simulation (collisions,
 * wind shadow, bot avoidance, spawning, cannonball hits) go through here.
 *
 * <ul>
 *   <li>height: &gt; 0 land (0..1, 1 = highest peak), &lt; 0 water (-1 = deepest)</li>
 *   <li>sdf: distance to the coastline in world units, positive over water,
 *       negative over land</li>
 *   <li>keel sdf: the same for a keelboat, for which the shallow lagoons count
 *       as shore too (boards use the plain sdf)</li>
 * </ul>
 *
 * Nodes sit at {@code (i * cell, j * cell)}; samples between nodes are bilinear.
 * Anything outside the grid counts as open water.
 */
public final class TerrainGrid {

    private final int cols;
    private final int rows;
    private final double cell;
    private final float[] height;
    private final float[] sdf;
    private final float[] keelSdf;

    TerrainGrid(int cols, int rows, double cell, float[] height, float[] sdf) {
        this(cols, rows, cell, height, sdf, sdf);
    }

    TerrainGrid(int cols, int rows, double cell, float[] height, float[] sdf, float[] keelSdf) {
        this.cols = cols;
        this.rows = rows;
        this.cell = cell;
        this.height = height;
        this.sdf = sdf;
        this.keelSdf = keelSdf;
    }

    /**
     * The same terrain as a keelboat sees it: lagoon shoals count as shore, so
     * every land query (collisions, bot avoidance, spawning, channels) keeps
     * deep-draught hulls out of them.
     */
    public TerrainGrid keelView() {
        return keelSdf == sdf ? this : new TerrainGrid(cols, rows, cell, height, keelSdf, keelSdf);
    }

    /** Clearance for a keelboat: distance to land or to a lagoon shoal. */
    public double keelSdfAt(double x, double y) {
        return sample(keelSdf, x, y, 1e6);
    }

    /** Shallow lagoon water: boards only. */
    public boolean inShoal(double x, double y) {
        return keelSdfAt(x, y) < 0 && sdfAt(x, y) >= 0;
    }

    public int cols() {
        return cols;
    }

    public int rows() {
        return rows;
    }

    public double cell() {
        return cell;
    }

    float heightNode(int i, int j) {
        return height[j * cols + i];
    }

    float sdfNode(int i, int j) {
        return sdf[j * cols + i];
    }

    public double heightAt(double x, double y) {
        return sample(height, x, y, -1.0);
    }

    public double sdfAt(double x, double y) {
        return sample(sdf, x, y, 1e6);
    }

    public boolean isLand(double x, double y) {
        return sdfAt(x, y) < 0;
    }

    /** Unit vector pointing away from land (direction of increasing SDF). */
    public double[] awayFromLand(double x, double y) {
        double e = cell * 0.5;
        double gx = sdfAt(x + e, y) - sdfAt(x - e, y);
        double gy = sdfAt(x, y + e) - sdfAt(x, y - e);
        double len = Math.hypot(gx, gy);
        if (len < 1e-9) {
            return new double[] {0, 0};
        }
        return new double[] {gx / len, gy / len};
    }

    /**
     * Distance travelled from (x, y) along the unit direction (dx, dy) before
     * hitting land, capped at {@code maxDistance}. Sphere-traces on the SDF.
     */
    public double distanceToLand(double x, double y, double dx, double dy, double maxDistance) {
        double t = 0;
        double minStep = cell * 0.5;
        while (t < maxDistance) {
            double d = sdfAt(x + dx * t, y + dy * t);
            if (d <= 0) {
                return t;
            }
            t += Math.max(d, minStep);
        }
        return maxDistance;
    }

    /** True if every point of the segment keeps at least {@code clearance} from land. */
    public boolean segmentClear(double x0, double y0, double x1, double y1, double clearance) {
        double len = Math.hypot(x1 - x0, y1 - y0);
        int steps = Math.max(1, (int) Math.ceil(len / (cell * 0.5)));
        for (int s = 0; s <= steps; s++) {
            double t = (double) s / steps;
            if (sdfAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t) < clearance) {
                return false;
            }
        }
        return true;
    }

    /** Heights quantised to bytes (0 = deepest, 128 = sea level, 255 = highest), base64. */
    public String encodeHeights() {
        byte[] out = new byte[height.length];
        for (int k = 0; k < height.length; k++) {
            int v = (int) Math.round(128 + height[k] * 127);
            out[k] = (byte) Math.max(0, Math.min(255, v));
        }
        return Base64.getEncoder().encodeToString(out);
    }

    private double sample(float[] field, double x, double y, double outside) {
        double fx = x / cell;
        double fy = y / cell;
        if (fx < 0 || fy < 0 || fx > cols - 1 || fy > rows - 1) {
            return outside;
        }
        int i = Math.min((int) fx, cols - 2);
        int j = Math.min((int) fy, rows - 2);
        double tx = fx - i;
        double ty = fy - j;
        int k = j * cols + i;
        double a = field[k] + (field[k + 1] - field[k]) * tx;
        double b = field[k + cols] + (field[k + cols + 1] - field[k + cols]) * tx;
        return a + (b - a) * ty;
    }
}
