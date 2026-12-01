package com.sailboats.simulation.world;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Random;

/**
 * Terrain of the mega and giga lakes: an archipelago instead of the fBm island
 * field of the smaller lakes, so there is room to sail. A handful of big main
 * islands sit on a jittered grid (one per grid cell, some cells left empty),
 * which keeps wide open water between them. Each main island is a few
 * overlapping round lobes merged with a smooth union; the lobe outlines are
 * bent by low harmonics only, so the coast has gentle bays and headlands and no
 * fractal fringe. A few small satellites lie off every main island.
 *
 * <p>Heights come out final (no sea-level quantile): a flat sandy beach rising
 * into low, rounded hills, and a seabed that shelves gently off the beach into
 * deep open water. Right at the coast the field is linear in the distance to
 * the analytic outline on both sides, so the traced coastline follows the
 * smooth shape instead of the grid.
 */
final class Archipelago {

    /**
     * Per-size knobs: how many main islands and satellites per main island, and
     * the seabed depth scale (world units over which open water reaches ~63 % of
     * full depth).
     */
    record Spec(int minMain, int maxMain, int minSatellites, int maxSatellites, double depthScale) {
    }

    /** A main island: centre and nominal radius (world units). */
    record Main(double x, double y, double radius) {
    }

    record Terrain(float[] heights, List<Main> mains) {
    }

    private static final long SALT = 0x5A7E111DEL;
    // Main islands hold about this share of the land (the satellites the rest).
    private static final double MAIN_SHARE = 0.92;
    // Area of a main island (lobes' union minus bays) relative to pi R^2 (measured).
    private static final double MAIN_FILL = 0.78;
    // Lobe harmonics (k = 2, 3, ...): the largest amplitude of each, as a share of
    // the lobe radius. Decreasing with k: gentle bays and headlands, no wiggles.
    private static final double[] MAIN_HARMONICS = {0.16, 0.10, 0.06, 0.035};
    private static final double[] SATELLITE_HARMONICS = {0.18, 0.08};
    // Bays bitten into a main island: radius (share of the island radius) and how
    // far into the coast the bay circle reaches (share of its own radius).
    private static final double BAY_MIN = 0.28;
    private static final double BAY_MAX = 0.42;
    private static final double BAY_BITE_MIN = 0.45;
    private static final double BAY_BITE_MAX = 0.75;
    // Satellite radius range (share of its main island's radius).
    private static final double SATELLITE_MIN = 0.08;
    private static final double SATELLITE_MAX = 0.22;
    private static final double COMPANION_CHANCE = 0.3;
    // Open water kept between any two islands (world units, a few boat lengths).
    private static final double MIN_CHANNEL = 8;
    // A main island's centre keeps this many radii from the border of its grid cell.
    private static final double ROOM = 1.9;
    // Land relief: a sandy beach this high at its top (below the client's
    // BEACH_TOP 0.022 sand colour), hills up to LAND_PEAK (like the other lakes).
    private static final double BEACH_HEIGHT = 0.02;
    private static final double BEACH_WIDTH = 4.5;
    private static final double LAND_PEAK = 0.72;
    private static final double HILL_GAMMA = 1.3;

    private Archipelago() {
    }

    /**
     * One round lobe: radius(theta) = r (1 + sum_k a_k cos(k theta + phi_k)),
     * k = 2, 3, ... (no k = 1: that would only shift the lobe).
     */
    private static final class Lobe {
        final double x;
        final double y;
        final double r;
        final double reach;
        private final double[] amp;
        private final double[] cosPhi;
        private final double[] sinPhi;

        Lobe(double x, double y, double r, Random rnd, double[] harmonics) {
            this.x = x;
            this.y = y;
            this.r = r;
            amp = new double[harmonics.length];
            cosPhi = new double[harmonics.length];
            sinPhi = new double[harmonics.length];
            double bend = 0;
            for (int k = 0; k < harmonics.length; k++) {
                amp[k] = harmonics[k] * rnd.nextDouble();
                double phi = rnd.nextDouble() * Math.PI * 2;
                cosPhi[k] = Math.cos(phi);
                sinPhi[k] = Math.sin(phi);
                bend += amp[k];
            }
            reach = r * (1 + bend);
        }

        /** Distance inside the outline (negative outside), measured along the ray from the centre. */
        double inside(double px, double py) {
            double dx = px - x;
            double dy = py - y;
            double d = Math.sqrt(dx * dx + dy * dy);
            if (d < 1e-9) {
                return r;
            }
            double c1 = dx / d;
            double s1 = dy / d;
            double ck = c1;
            double sk = s1;
            double bend = 0;
            for (int k = 0; k < amp.length; k++) {
                double c = ck * c1 - sk * s1; // cos((k + 2) theta) by angle addition
                double s = sk * c1 + ck * s1;
                ck = c;
                sk = s;
                bend += amp[k] * (ck * cosPhi[k] - sk * sinPhi[k]);
            }
            return r * (1 + bend) - d;
        }
    }

    /** One island: lobes merged by a smooth union, minus a few round bays. */
    private static final class Island {
        final double cx;
        final double cy;
        /** Nominal radius (sets the hills' rise). */
        final double radius;
        final List<Lobe> lobes = new ArrayList<>(4);
        /** Bays: {x, y, r} circles taken out of the island with a smooth difference. */
        private final List<double[]> bays = new ArrayList<>(2);
        private final double smooth;
        private double reach;

        Island(double cx, double cy, double radius, double smooth) {
            this.cx = cx;
            this.cy = cy;
            this.radius = radius;
            this.smooth = smooth;
        }

        void add(Lobe lobe) {
            lobes.add(lobe);
            reach = Math.max(reach, Math.hypot(lobe.x - cx, lobe.y - cy) + lobe.reach);
        }

        void addBay(double x, double y, double r) {
            bays.add(new double[] {x, y, r});
        }

        double reach() {
            return reach;
        }

        double inside(double px, double py) {
            double f = lobes.get(0).inside(px, py);
            for (int l = 1; l < lobes.size(); l++) {
                double g = lobes.get(l).inside(px, py);
                // Polynomial smooth maximum: fills the crease where lobes meet.
                double hh = Math.max(smooth - Math.abs(f - g), 0) / smooth;
                f = Math.max(f, g) + hh * hh * smooth * 0.25;
            }
            for (double[] bay : bays) {
                double g = Math.hypot(px - bay[0], py - bay[1]) - bay[2]; // negative inside the bay
                double k = bay[2] * 0.35;
                // Smooth minimum: a rounded bay, no sharp corners where it meets the coast.
                double hh = Math.max(k - Math.abs(f - g), 0) / k;
                f = Math.min(f, g) - hh * hh * k * 0.25;
            }
            return f;
        }

        /** Distance from the centre to the coast along the direction {@code angle}. */
        double extent(double angle) {
            double c = Math.cos(angle);
            double s = Math.sin(angle);
            double step = Math.max(0.5, radius * 0.04);
            double t = 0;
            while (t < reach && inside(cx + c * t, cy + s * t) > 0) {
                t += step;
            }
            return t;
        }

        /**
         * True if land of this island comes within {@code clearance} of (x, y). The
         * field is measured along rays from the lobe centres, which overstates the
         * true distance where the outline is slanted; the margin covers that.
         */
        boolean crowds(double x, double y, double clearance) {
            return inside(x, y) > -clearance * RAY_SLACK;
        }
    }

    // Distance along a lobe's ray vs. true distance to its outline, worst case
    // for the harmonics above (slanted stretches of coast).
    private static final double RAY_SLACK = 1.4;

    static Terrain raise(long seed, double width, double height, int cols, int rows, double cell,
                         TerrainGenerator.Params p) {
        Spec spec = p.archipelago();
        Random rnd = new Random(seed ^ SALT);
        List<Island> islands = new ArrayList<>();
        List<Main> mains = placeMains(rnd, width, height, p, spec, islands);
        int mainCount = islands.size();
        for (int m = 0; m < mainCount; m++) {
            addSatellites(rnd, width, height, p.borderMargin(), spec, islands, islands.get(m));
        }
        float[] h = rasterize(seed, islands, width, cols, rows, cell, spec.depthScale());
        return new Terrain(h, List.copyOf(mains));
    }

    // ---- Layout -------------------------------------------------------------------

    private static List<Main> placeMains(Random rnd, double width, double height, TerrainGenerator.Params p,
                                         Spec spec, List<Island> islands) {
        int n = spec.minMain() + rnd.nextInt(spec.maxMain() - spec.minMain() + 1);
        double[] weight = new double[n];
        double sum = 0;
        for (int i = 0; i < n; i++) {
            weight[i] = 0.6 + 0.8 * rnd.nextDouble();
            sum += weight[i];
        }
        Arrays.sort(weight); // smallest first; placed largest first below
        double land = p.landFraction() * width * height * MAIN_SHARE;

        // Jittered grid, one island per cell: wide water between the groups. The
        // cells left empty never take a whole row or column (no lopsided lake).
        int gc = Math.max(1, (int) Math.round(Math.sqrt(n * width / height)));
        int gr = (n + gc - 1) / gc;
        List<Integer> slots = new ArrayList<>(gc * gr);
        for (int k = 0; k < gc * gr; k++) {
            slots.add(k);
        }
        for (int attempt = 0; attempt < 32; attempt++) {
            Collections.shuffle(slots, rnd);
            if (coversRowsAndColumns(slots.subList(0, n), gc, gr)) {
                break;
            }
        }
        double cw = width / gc;
        double ch = height / gr;
        double margin = p.borderMargin();
        List<Main> mains = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            double radius = Math.sqrt(land * weight[n - 1 - i] / sum / (Math.PI * MAIN_FILL));
            int slot = slots.get(i);
            int gx = slot % gc;
            int gy = slot / gc;
            // Inside its cell, far enough from the cell border that a neighbour in
            // the next cell leaves about a radius of open water, and off the lake edge.
            double room = radius * ROOM;
            double x0 = Math.max(gx * cw + room, margin + radius * 1.6);
            double x1 = Math.min((gx + 1) * cw - room, width - margin - radius * 1.6);
            double y0 = Math.max(gy * ch + room, margin + radius * 1.6);
            double y1 = Math.min((gy + 1) * ch - room, height - margin - radius * 1.6);
            double x = x0 < x1 ? x0 + (x1 - x0) * rnd.nextDouble() : (x0 + x1) / 2;
            double y = y0 < y1 ? y0 + (y1 - y0) * rnd.nextDouble() : (y0 + y1) / 2;
            islands.add(mainIsland(rnd, x, y, radius));
            mains.add(new Main(round2(x), round2(y), round2(radius)));
        }
        return mains;
    }

    private static boolean coversRowsAndColumns(List<Integer> used, int gc, int gr) {
        boolean[] col = new boolean[gc];
        boolean[] row = new boolean[gr];
        for (int slot : used) {
            col[slot % gc] = true;
            row[slot / gc] = true;
        }
        for (boolean c : col) {
            if (!c) {
                return false;
            }
        }
        for (boolean r : row) {
            if (!r) {
                return false;
            }
        }
        return true;
    }

    private static Island mainIsland(Random rnd, double x, double y, double radius) {
        Island island = new Island(x, y, radius, radius * 0.3);
        island.add(new Lobe(x, y, radius * 0.8, rnd, MAIN_HARMONICS));
        int extra = 1 + rnd.nextInt(3);
        double base = rnd.nextDouble() * Math.PI * 2;
        for (int e = 0; e < extra; e++) {
            double a = base + e * (Math.PI * 2 / extra) + (rnd.nextDouble() - 0.5) * 1.2;
            double off = (0.3 + 0.3 * rnd.nextDouble()) * radius;
            double r = (0.4 + 0.22 * rnd.nextDouble()) * radius;
            island.add(new Lobe(x + Math.cos(a) * off, y + Math.sin(a) * off, r, rnd, MAIN_HARMONICS));
        }
        // One or two gentle bays (sheltered water for harbours and the lagoon),
        // on different sides of the island.
        int bays = 1 + rnd.nextInt(2);
        double bayBase = rnd.nextDouble() * Math.PI * 2;
        for (int b = 0; b < bays; b++) {
            double a = bayBase + b * Math.PI * (0.7 + 0.6 * rnd.nextDouble());
            double r = radius * (BAY_MIN + (BAY_MAX - BAY_MIN) * rnd.nextDouble());
            double bite = r * (BAY_BITE_MIN + (BAY_BITE_MAX - BAY_BITE_MIN) * rnd.nextDouble());
            double d = island.extent(a) + r - bite;
            island.addBay(x + Math.cos(a) * d, y + Math.sin(a) * d, r);
        }
        return island;
    }

    private static void addSatellites(Random rnd, double width, double height, double margin, Spec spec,
                                      List<Island> islands, Island main) {
        int count = spec.minSatellites() + rnd.nextInt(spec.maxSatellites() - spec.minSatellites() + 1);
        for (int s = 0; s < count; s++) {
            for (int attempt = 0; attempt < 16; attempt++) {
                double a = rnd.nextDouble() * Math.PI * 2;
                double r = main.radius * (SATELLITE_MIN + (SATELLITE_MAX - SATELLITE_MIN) * rnd.nextDouble());
                double gap = MIN_CHANNEL + main.radius * (0.06 + 0.4 * rnd.nextDouble());
                double dist = main.extent(a) + gap + r;
                Island sat = satellite(rnd, main.cx + Math.cos(a) * dist, main.cy + Math.sin(a) * dist, r);
                if (!fits(sat, islands, width, height, margin)) {
                    continue;
                }
                islands.add(sat);
                if (rnd.nextDouble() < COMPANION_CHANCE) {
                    // A small islet next to it: a pair reads more natural than a lone dot.
                    double b = rnd.nextDouble() * Math.PI * 2;
                    double r2 = r * (0.4 + 0.3 * rnd.nextDouble());
                    double d2 = sat.reach() + r2 * 1.25 + MIN_CHANNEL * (0.7 + 0.6 * rnd.nextDouble());
                    Island islet = satellite(rnd, sat.cx + Math.cos(b) * d2, sat.cy + Math.sin(b) * d2, r2);
                    if (fits(islet, islands, width, height, margin)) {
                        islands.add(islet);
                    }
                }
                break;
            }
        }
    }

    private static Island satellite(Random rnd, double x, double y, double r) {
        Island island = new Island(x, y, r, r * 0.3);
        island.add(new Lobe(x, y, r, rnd, SATELLITE_HARMONICS));
        return island;
    }

    private static boolean fits(Island island, List<Island> islands, double width, double height, double margin) {
        double reach = island.reach();
        if (island.cx - reach < margin || island.cy - reach < margin
            || island.cx + reach > width - margin || island.cy + reach > height - margin) {
            return false;
        }
        for (Island other : islands) {
            if (other.crowds(island.cx, island.cy, reach + MIN_CHANNEL)) {
                return false;
            }
        }
        return true;
    }

    // ---- Heights --------------------------------------------------------------------

    private static float[] rasterize(long seed, List<Island> islands, double width, int cols, int rows, double cell,
                                     double depthScale) {
        int n = cols * rows;
        // Signed distance-like field to the nearest island outline (positive on land)
        // where it matters: within each island's reach plus the seabed's shelf.
        float[] inside = new float[n];
        Arrays.fill(inside, Float.NEGATIVE_INFINITY);
        int[] owner = new int[n];
        Arrays.fill(owner, -1);
        double pad = depthScale * 4 + cell * 2;
        for (int idx = 0; idx < islands.size(); idx++) {
            Island isl = islands.get(idx);
            double reach = isl.reach() + pad;
            int i0 = Math.max(0, (int) Math.floor((isl.cx - reach) / cell));
            int i1 = Math.min(cols - 1, (int) Math.ceil((isl.cx + reach) / cell));
            int j0 = Math.max(0, (int) Math.floor((isl.cy - reach) / cell));
            int j1 = Math.min(rows - 1, (int) Math.ceil((isl.cy + reach) / cell));
            for (int j = j0; j <= j1; j++) {
                double y = j * cell;
                for (int i = i0; i <= i1; i++) {
                    double x = i * cell;
                    if (Math.hypot(x - isl.cx, y - isl.cy) > reach) {
                        continue;
                    }
                    int k = j * cols + i;
                    double f = isl.inside(x, y);
                    if (f > inside[k]) {
                        inside[k] = (float) f;
                        owner[k] = idx;
                    }
                }
            }
        }

        // Beach: the land rises BEACH_HEIGHT over this width (some 20-40 m, at
        // least two cells); the same slope runs on under the water, so right at
        // the coast the field is linear across it.
        double beachWidth = Math.max(cell * 2, BEACH_WIDTH);
        double slope = BEACH_HEIGHT / beachWidth;
        double shelf = cell * 2; // sandy shallows before the seabed drops off
        Noise2D hills = new Noise2D(seed ^ (SALT >>> 3));
        Noise2D seabed = new Noise2D(seed ^ (SALT >>> 5));
        float[] h = new float[n];
        for (int j = 0; j < rows; j++) {
            for (int i = 0; i < cols; i++) {
                int k = j * cols + i;
                double x = i * cell;
                double y = j * cell;
                if (i == 0 || j == 0 || i == cols - 1 || j == rows - 1) {
                    h[k] = -1f; // the lake edge: deep, open water
                    continue;
                }
                double f = inside[k];
                if (f > 0) {
                    Island isl = islands.get(owner[k]);
                    double beach = slope * Math.min(f, beachWidth);
                    double rise = TerrainGenerator.smoothstep(beachWidth * 0.5,
                        beachWidth * 0.5 + isl.radius * 0.45, f);
                    double scale = Math.max(8, isl.radius * 0.45);
                    double hill = 0.3 + 0.7 * (0.5 + 0.5 * hills.fbm(x / scale, y / scale, 3, 2.0, 0.5));
                    double peak = LAND_PEAK * Math.pow(Math.max(0, Math.min(1, hill)), HILL_GAMMA);
                    h[k] = (float) (beach + Math.max(0, peak - beach) * rise);
                } else {
                    double d = f == Float.NEGATIVE_INFINITY ? Double.MAX_VALUE : -f;
                    double deep = 0.82 + 0.18 * (0.5 + 0.5 * seabed.fbm(x / (depthScale * 6), y / (depthScale * 6),
                        2, 2.0, 0.5));
                    double drop = d > shelf ? (1 - Math.exp(-(d - shelf) / depthScale)) * deep : 0;
                    h[k] = (float) -Math.min(1, slope * d + drop);
                }
            }
        }
        return h;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
