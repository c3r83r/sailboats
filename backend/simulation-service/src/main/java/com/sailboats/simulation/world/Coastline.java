package com.sailboats.simulation.world;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Coastline extraction: marching squares on the height field at sea level
 * (h = 0) with segments stitched into closed rings, plus Douglas-Peucker
 * simplification for sending the outlines to clients.
 */
final class Coastline {

    private Coastline() {
    }

    /**
     * Closed rings (points as {x, y}) of the zero contour. The lake edge is always
     * water, so every contour closes inside the grid.
     */
    static List<List<double[]>> trace(float[] h, int cols, int rows, double cell) {
        // Each segment joins two grid edges; an edge id identifies the crossing point.
        Map<Integer, double[]> points = new HashMap<>();
        Map<Integer, List<Integer>> links = new HashMap<>();
        int verticalBase = cols * rows;
        for (int jj = 0; jj < rows - 1; jj++) {
            for (int ii = 0; ii < cols - 1; ii++) {
                final int i = ii;
                final int j = jj;
                float tl = h[j * cols + i];
                float tr = h[j * cols + i + 1];
                float br = h[(j + 1) * cols + i + 1];
                float bl = h[(j + 1) * cols + i];
                int index = (tl > 0 ? 8 : 0) | (tr > 0 ? 4 : 0) | (br > 0 ? 2 : 0) | (bl > 0 ? 1 : 0);
                if (index == 0 || index == 15) {
                    continue;
                }
                int top = j * cols + i;
                int bottom = (j + 1) * cols + i;
                int left = verticalBase + j * cols + i;
                int right = verticalBase + j * cols + i + 1;
                points.computeIfAbsent(top, k -> lerp(i, j, i + 1, j, tl, tr, cell));
                points.computeIfAbsent(bottom, k -> lerp(i, j + 1, i + 1, j + 1, bl, br, cell));
                points.computeIfAbsent(left, k -> lerp(i, j, i, j + 1, tl, bl, cell));
                points.computeIfAbsent(right, k -> lerp(i + 1, j, i + 1, j + 1, tr, br, cell));
                boolean centerLand = (tl + tr + br + bl) / 4f > 0;
                switch (index) {
                    case 1, 14 -> link(links, left, bottom);
                    case 2, 13 -> link(links, bottom, right);
                    case 3, 12 -> link(links, left, right);
                    case 4, 11 -> link(links, top, right);
                    case 6, 9 -> link(links, top, bottom);
                    case 7, 8 -> link(links, left, top);
                    case 5 -> { // tr + bl land
                        if (centerLand) {
                            link(links, left, top);
                            link(links, bottom, right);
                        } else {
                            link(links, left, bottom);
                            link(links, top, right);
                        }
                    }
                    case 10 -> { // tl + br land
                        if (centerLand) {
                            link(links, left, bottom);
                            link(links, top, right);
                        } else {
                            link(links, left, top);
                            link(links, bottom, right);
                        }
                    }
                    default -> {
                    }
                }
            }
        }

        List<List<double[]>> rings = new ArrayList<>();
        java.util.Set<Integer> visited = new java.util.HashSet<>();
        for (Integer start : links.keySet()) {
            if (visited.contains(start)) {
                continue;
            }
            List<double[]> ring = new ArrayList<>();
            Integer prev = null;
            Integer cur = start;
            while (cur != null && visited.add(cur)) {
                ring.add(points.get(cur));
                List<Integer> nb = links.get(cur);
                Integer next = null;
                for (Integer cand : nb) {
                    if (!cand.equals(prev) && !visited.contains(cand)) {
                        next = cand;
                        break;
                    }
                }
                prev = cur;
                cur = next;
            }
            if (ring.size() >= 3) {
                rings.add(ring);
            }
        }
        return rings;
    }

    /** Douglas-Peucker on a closed ring; keeps at least a triangle. */
    static List<double[]> simplify(List<double[]> ring, double tolerance) {
        int n = ring.size();
        if (n <= 4) {
            return new ArrayList<>(ring);
        }
        // Split the ring at the vertex farthest from the first one.
        int far = 0;
        double best = -1;
        double[] p0 = ring.get(0);
        for (int k = 1; k < n; k++) {
            double d = Math.hypot(ring.get(k)[0] - p0[0], ring.get(k)[1] - p0[1]);
            if (d > best) {
                best = d;
                far = k;
            }
        }
        boolean[] keep = new boolean[n + 1];
        keep[0] = true;
        keep[far] = true;
        keep[n] = true;
        dp(ring, 0, far, tolerance, keep);
        dp(ring, far, n, tolerance, keep);
        List<double[]> out = new ArrayList<>();
        for (int k = 0; k < n; k++) {
            if (keep[k]) {
                out.add(ring.get(k));
            }
        }
        return out.size() >= 3 ? out : new ArrayList<>(ring);
    }

    static double area(List<double[]> ring) {
        double s = 0;
        for (int k = 0; k < ring.size(); k++) {
            double[] a = ring.get(k);
            double[] b = ring.get((k + 1) % ring.size());
            s += a[0] * b[1] - b[0] * a[1];
        }
        return Math.abs(s) / 2;
    }

    private static void dp(List<double[]> ring, int from, int to, double tol, boolean[] keep) {
        if (to - from < 2) {
            return;
        }
        double[] a = ring.get(from);
        double[] b = ring.get(to % ring.size());
        int idx = -1;
        double max = tol;
        for (int k = from + 1; k < to; k++) {
            double d = perpendicular(ring.get(k), a, b);
            if (d > max) {
                max = d;
                idx = k;
            }
        }
        if (idx >= 0) {
            keep[idx] = true;
            dp(ring, from, idx, tol, keep);
            dp(ring, idx, to, tol, keep);
        }
    }

    private static double perpendicular(double[] p, double[] a, double[] b) {
        double vx = b[0] - a[0];
        double vy = b[1] - a[1];
        double len = Math.hypot(vx, vy);
        if (len < 1e-12) {
            return Math.hypot(p[0] - a[0], p[1] - a[1]);
        }
        return Math.abs(vx * (a[1] - p[1]) - vy * (a[0] - p[0])) / len;
    }

    private static void link(Map<Integer, List<Integer>> links, int a, int b) {
        links.computeIfAbsent(a, k -> new ArrayList<>(2)).add(b);
        links.computeIfAbsent(b, k -> new ArrayList<>(2)).add(a);
    }

    // Point on the edge between nodes (i0,j0) and (i1,j1) where the height crosses 0.
    private static double[] lerp(int i0, int j0, int i1, int j1, float h0, float h1, double cell) {
        double t = h0 == h1 ? 0.5 : h0 / (h0 - h1);
        t = Math.max(0, Math.min(1, t));
        return new double[] {(i0 + (i1 - i0) * t) * cell, (j0 + (j1 - j0) * t) * cell};
    }
}
