package com.sailboats.simulation.world;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Builds the terrain of a lake: a domain-warped fBm height field, cleaned up
 * (no specks of land, no unreachable ponds), the coastline as polygons and an
 * exact signed distance field to that coastline.
 */
final class TerrainGenerator {

    /** Per-lake-size knobs. */
    record Params(double cell, double featureScale, double landFraction, double borderMargin, double minIslandArea) {
    }

    record Result(TerrainGrid grid, List<List<double[]>> coastlines, int[] islandOf, double[] islandArea) {
    }

    private static final double FAR = 1e20;

    private TerrainGenerator() {
    }

    static Result generate(long seed, double width, double height, Params p) {
        int cols = (int) Math.ceil(width / p.cell()) + 1;
        int rows = (int) Math.ceil(height / p.cell()) + 1;
        double cell = p.cell();
        Noise2D noise = new Noise2D(seed);

        // 1. Raw height: domain-warped fBm, pushed down toward the lake edge so
        //    there is always open water around the shore of the lake itself.
        double[] raw = new double[cols * rows];
        for (int j = 0; j < rows; j++) {
            for (int i = 0; i < cols; i++) {
                double x = i * cell;
                double y = j * cell;
                double nx = x / p.featureScale();
                double ny = y / p.featureScale();
                double qx = noise.fbm(nx + 5.2, ny + 1.3, 3, 2.0, 0.5);
                double qy = noise.fbm(nx + 1.7, ny + 9.2, 3, 2.0, 0.5);
                double h = noise.fbm(nx + 1.6 * qx, ny + 1.6 * qy, 5, 2.0, 0.5);
                double edge = Math.min(Math.min(x, width - x), Math.min(y, height - y));
                double falloff = smoothstep(0, p.borderMargin(), edge);
                raw[j * cols + i] = h * falloff - (1 - falloff) * 1.5;
                if (i == 0 || j == 0 || i == cols - 1 || j == rows - 1) {
                    raw[j * cols + i] = -2;
                }
            }
        }

        // 2. Sea level = quantile that yields the requested land fraction.
        double[] sorted = raw.clone();
        Arrays.sort(sorted);
        double sea = sorted[(int) Math.min(sorted.length - 1, Math.round(sorted.length * (1 - p.landFraction())))];
        double max = sorted[sorted.length - 1];
        double min = sorted[0];
        float[] h = new float[raw.length];
        for (int k = 0; k < raw.length; k++) {
            double v = raw[k] - sea;
            h[k] = (float) (v > 0 ? v / Math.max(1e-6, max - sea) : v / Math.max(1e-6, sea - min));
        }

        // 3. Clean-up: drop specks of land, fill ponds no boat could ever reach.
        int minNodes = (int) Math.ceil(p.minIslandArea() / (cell * cell));
        int[] islandOf = labelLand(h, cols, rows);
        int islandCount = Arrays.stream(islandOf).max().orElse(-1) + 1;
        int[] nodeCount = new int[islandCount];
        for (int id : islandOf) {
            if (id >= 0) {
                nodeCount[id]++;
            }
        }
        for (int k = 0; k < h.length; k++) {
            if (islandOf[k] >= 0 && nodeCount[islandOf[k]] < minNodes) {
                h[k] = -0.05f;
            }
        }
        fillEnclosedWater(h, cols, rows);
        islandOf = labelLand(h, cols, rows);
        islandCount = Arrays.stream(islandOf).max().orElse(-1) + 1;
        double[] islandArea = new double[islandCount];
        for (int id : islandOf) {
            if (id >= 0) {
                islandArea[id] += cell * cell;
            }
        }

        // 4. Coastline polygons (exact zero contour of the height field) and the
        //    signed distance field to those same segments.
        List<List<double[]>> coastlines = Coastline.trace(h, cols, rows, cell);
        float[] sdf = signedDistance(h, cols, rows, cell, coastlines);
        return new Result(new TerrainGrid(cols, rows, cell, h, sdf), coastlines, islandOf, islandArea);
    }

    // 4-connected land components; -1 for water.
    static int[] labelLand(float[] h, int cols, int rows) {
        int[] label = new int[h.length];
        Arrays.fill(label, -1);
        int next = 0;
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        for (int start = 0; start < h.length; start++) {
            if (h[start] <= 0 || label[start] >= 0) {
                continue;
            }
            label[start] = next;
            queue.add(start);
            while (!queue.isEmpty()) {
                int k = queue.poll();
                int i = k % cols;
                int j = k / cols;
                int[] nbs = {i > 0 ? k - 1 : -1, i < cols - 1 ? k + 1 : -1, j > 0 ? k - cols : -1, j < rows - 1 ? k + cols : -1};
                for (int n : nbs) {
                    if (n >= 0 && h[n] > 0 && label[n] < 0) {
                        label[n] = next;
                        queue.add(n);
                    }
                }
            }
            next++;
        }
        return label;
    }

    // Water not 4-connected to the lake edge becomes low land.
    private static void fillEnclosedWater(float[] h, int cols, int rows) {
        boolean[] open = new boolean[h.length];
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        for (int i = 0; i < cols; i++) {
            seed(h, open, queue, i);
            seed(h, open, queue, (rows - 1) * cols + i);
        }
        for (int j = 0; j < rows; j++) {
            seed(h, open, queue, j * cols);
            seed(h, open, queue, j * cols + cols - 1);
        }
        while (!queue.isEmpty()) {
            int k = queue.poll();
            int i = k % cols;
            int j = k / cols;
            if (i > 0) seed(h, open, queue, k - 1);
            if (i < cols - 1) seed(h, open, queue, k + 1);
            if (j > 0) seed(h, open, queue, k - cols);
            if (j < rows - 1) seed(h, open, queue, k + cols);
        }
        for (int k = 0; k < h.length; k++) {
            if (h[k] <= 0 && !open[k]) {
                h[k] = 0.03f;
            }
        }
    }

    private static void seed(float[] h, boolean[] open, ArrayDeque<Integer> queue, int k) {
        if (h[k] <= 0 && !open[k]) {
            open[k] = true;
            queue.add(k);
        }
    }

    /**
     * Exact distance to the coastline segments near the coast (where accuracy
     * matters for collisions), a Euclidean distance transform further away.
     */
    private static float[] signedDistance(float[] h, int cols, int rows, double cell, List<List<double[]>> coastlines) {
        double[] toLand = edt(h, cols, rows, true);
        double[] toWater = edt(h, cols, rows, false);
        SegmentIndex index = new SegmentIndex(coastlines, cell * 2);
        float[] sdf = new float[h.length];
        double nearBand = cell * 3;
        for (int j = 0; j < rows; j++) {
            for (int i = 0; i < cols; i++) {
                int k = j * cols + i;
                boolean land = h[k] > 0;
                double approx = Math.max(0, Math.sqrt(land ? toWater[k] : toLand[k]) * cell - cell * 0.5);
                double d = approx;
                if (approx < nearBand) {
                    double exact = index.distance(i * cell, j * cell, nearBand + cell);
                    if (exact < Double.MAX_VALUE) {
                        d = exact;
                    }
                }
                sdf[k] = (float) (land ? -d : d);
            }
        }
        return sdf;
    }

    // Squared distance (in cells) from every node to the nearest node of the
    // other class (Felzenszwalb & Huttenlocher, separable, linear time).
    private static double[] edt(float[] h, int cols, int rows, boolean featureIsLand) {
        double[] grid = new double[h.length];
        for (int k = 0; k < h.length; k++) {
            boolean land = h[k] > 0;
            grid[k] = land == featureIsLand ? 0 : FAR;
        }
        int n = Math.max(cols, rows);
        double[] f = new double[n];
        double[] d = new double[n];
        int[] v = new int[n];
        double[] z = new double[n + 1];
        for (int i = 0; i < cols; i++) {
            for (int j = 0; j < rows; j++) {
                f[j] = grid[j * cols + i];
            }
            dt1d(f, rows, d, v, z);
            for (int j = 0; j < rows; j++) {
                grid[j * cols + i] = d[j];
            }
        }
        for (int j = 0; j < rows; j++) {
            System.arraycopy(grid, j * cols, f, 0, cols);
            dt1d(f, cols, d, v, z);
            System.arraycopy(d, 0, grid, j * cols, cols);
        }
        return grid;
    }

    private static void dt1d(double[] f, int n, double[] d, int[] v, double[] z) {
        int k = 0;
        v[0] = 0;
        z[0] = -FAR;
        z[1] = FAR;
        for (int q = 1; q < n; q++) {
            double s = ((f[q] + (double) q * q) - (f[v[k]] + (double) v[k] * v[k])) / (2.0 * q - 2.0 * v[k]);
            while (s <= z[k]) {
                k--;
                s = ((f[q] + (double) q * q) - (f[v[k]] + (double) v[k] * v[k])) / (2.0 * q - 2.0 * v[k]);
            }
            k++;
            v[k] = q;
            z[k] = s;
            z[k + 1] = FAR;
        }
        k = 0;
        for (int q = 0; q < n; q++) {
            while (z[k + 1] < q) {
                k++;
            }
            d[q] = (double) (q - v[k]) * (q - v[k]) + f[v[k]];
        }
    }

    static double smoothstep(double edge0, double edge1, double x) {
        double t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
    }

    /** Bucket grid of coastline segments for nearest-segment queries. */
    private static final class SegmentIndex {
        private final double bucket;
        private final java.util.Map<Long, List<double[]>> buckets = new java.util.HashMap<>();

        SegmentIndex(List<List<double[]>> rings, double bucket) {
            this.bucket = bucket;
            for (List<double[]> ring : rings) {
                for (int a = 0; a < ring.size(); a++) {
                    double[] p = ring.get(a);
                    double[] q = ring.get((a + 1) % ring.size());
                    double[] seg = {p[0], p[1], q[0], q[1]};
                    int bx0 = (int) Math.floor(Math.min(p[0], q[0]) / bucket);
                    int bx1 = (int) Math.floor(Math.max(p[0], q[0]) / bucket);
                    int by0 = (int) Math.floor(Math.min(p[1], q[1]) / bucket);
                    int by1 = (int) Math.floor(Math.max(p[1], q[1]) / bucket);
                    for (int bx = bx0; bx <= bx1; bx++) {
                        for (int by = by0; by <= by1; by++) {
                            buckets.computeIfAbsent(key(bx, by), k -> new ArrayList<>()).add(seg);
                        }
                    }
                }
            }
        }

        double distance(double x, double y, double radius) {
            int r = (int) Math.ceil(radius / bucket);
            int bx = (int) Math.floor(x / bucket);
            int by = (int) Math.floor(y / bucket);
            double best = Double.MAX_VALUE;
            for (int dx = -r; dx <= r; dx++) {
                for (int dy = -r; dy <= r; dy++) {
                    List<double[]> segs = buckets.get(key(bx + dx, by + dy));
                    if (segs == null) {
                        continue;
                    }
                    for (double[] s : segs) {
                        best = Math.min(best, pointSegment(x, y, s[0], s[1], s[2], s[3]));
                    }
                }
            }
            return best;
        }

        private static long key(int bx, int by) {
            return ((long) bx << 32) ^ (by & 0xffffffffL);
        }

        private static double pointSegment(double px, double py, double ax, double ay, double bx, double by) {
            double vx = bx - ax;
            double vy = by - ay;
            double len2 = vx * vx + vy * vy;
            double t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
            return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
        }
    }
}
