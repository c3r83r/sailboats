package com.sailboats.simulation.world;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Random;

/**
 * Builds the terrain of a lake: a domain-warped fBm height field (on the mega
 * and giga lakes an {@link Archipelago} of a few big round islands instead),
 * cleaned up (no specks of land, no unreachable ponds), reshaped into gentle
 * lowland with flat beaches, shallow lagoons behind sand spits, the coastline
 * as polygons and an exact signed distance field to that coastline.
 */
final class TerrainGenerator {

    /** Per-lake-size knobs; {@code archipelago} is set for the mega / giga lakes only. */
    record Params(double cell, double featureScale, double landFraction, double borderMargin, double minIslandArea,
                  Archipelago.Spec archipelago) {
        Params(double cell, double featureScale, double landFraction, double borderMargin, double minIslandArea) {
            this(cell, featureScale, landFraction, borderMargin, minIslandArea, null);
        }
    }

    /** {@code mains}: the archipelago's main islands (empty on the fBm lakes). */
    record Result(TerrainGrid grid, List<List<double[]>> coastlines, int[] islandOf, double[] islandArea,
                  List<Lagoon> lagoons, List<Archipelago.Main> mains) {
    }

    /** A shallow lagoon: centre and radius in world units. */
    record Lagoon(double x, double y, double radius) {
    }

    private static final double FAR = 1e20;
    // Land relief: heights are raised to this power (flat lowland, rounder hills)
    // and scaled to this peak; near the shore they flatten further into beaches.
    private static final double LAND_GAMMA = 1.7;
    private static final double LAND_PEAK = 0.72;
    private static final double BEACH_FLOOR = 0.2;
    // Lagoon floor and the sand bar around it (heights below sea level; a rider
    // stands everywhere, see LakeWorld.BOARD_STAND_DEPTH = -0.08). Deep enough
    // that the sand stays under water in a chop: waist-deep on the bar (~0.7 m),
    // chest-deep in the middle (~1.7 m at 5 m per world unit). The client keys
    // its lagoon water on these (lagoon-zones.ts LAGOON_MAX_DEPTH).
    private static final float BAR_DEPTH = -0.016f;
    private static final double FLOOR_SHALLOW = 0.026;
    private static final double FLOOR_DEEP = 0.060;
    private static final double SPIT_HEIGHT = 0.014;
    // One big lagoon per lake: radius = LAGOON_RADIUS * (width / 28)^0.7 world
    // units (about 3 on a small lake, 16 on a large one); inlets at least this
    // wide, two of them from this radius up.
    private static final double LAGOON_RADIUS = 3.2;
    private static final double INLET_WIDTH = 1.6;
    private static final double TWO_INLETS_RADIUS = 5.0;
    // Archipelago: one lagoon per main island, at most this share of its radius.
    private static final double ISLAND_LAGOON = 0.35;

    private TerrainGenerator() {
    }

    static Result generate(long seed, double width, double height, Params p) {
        int cols = (int) Math.ceil(width / p.cell()) + 1;
        int rows = (int) Math.ceil(height / p.cell()) + 1;
        double cell = p.cell();
        float[] h;
        List<Archipelago.Main> mains = List.of();
        if (p.archipelago() != null) {
            Archipelago.Terrain archipelago = Archipelago.raise(seed, width, height, cols, rows, cell, p);
            h = archipelago.heights();
            mains = archipelago.mains();
        } else {
            h = fbmHeights(seed, width, height, cols, rows, cell, p);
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

        // 3b. Shallow lagoons for boards, fenced off from keelboats by a sand bar.
        boolean[] shoal = new boolean[h.length];
        List<Lagoon> lagoons = mains.isEmpty()
            ? carveLagoons(seed, h, shoal, cols, rows, cell, width, height, p)
            : carveIslandLagoons(seed, h, shoal, cols, rows, cell, width, height, p, mains);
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
        float[] keelSdf = keelDistance(h, shoal, sdf, cols, rows, cell);
        return new Result(new TerrainGrid(cols, rows, cell, h, sdf, keelSdf), coastlines, islandOf, islandArea,
            List.copyOf(lagoons), mains);
    }

    /** Heights of the fBm lakes (SMALL to LARGE), sea level at 0, before the clean-up. */
    private static float[] fbmHeights(long seed, double width, double height, int cols, int rows, double cell,
                                      Params p) {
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

        // 2b. Gentle relief: low hills, flat beaches along every shore.
        shapeLand(h, cols, rows, cell, width);
        return h;
    }

    /** Low, rounded hills and flat beaches: no cliffs dropping straight into the water. */
    private static void shapeLand(float[] h, int cols, int rows, double cell, double width) {
        double[] toWater = edt(h, cols, rows, false);
        double beachCells = 1.2 * Math.sqrt(width / 28.0) / cell;
        for (int k = 0; k < h.length; k++) {
            if (h[k] <= 0) {
                continue;
            }
            double coast = BEACH_FLOOR + (1 - BEACH_FLOOR) * smoothstep(0, beachCells, Math.sqrt(toWater[k]));
            h[k] = (float) Math.max(0.004, LAND_PEAK * Math.pow(h[k], LAND_GAMMA) * coast);
        }
    }

    /**
     * Carves one big lagoon into the water along a shore (boards are fast: one
     * roomy spot beats several small ones): a shallow, flat basin hugging the
     * coast, closed toward open water by a low sand spit with wide inlets, and a
     * barely covered bar wherever the spit is open. The bar and the basin are
     * "shoal": boards ride there, keelboats ground. Tries smaller sizes when the
     * big one does not fit anywhere.
     */
    private static List<Lagoon> carveLagoons(long seed, float[] h, boolean[] shoal, int cols, int rows, double cell,
                                             double width, double height, Params p) {
        double s = width / 28.0;
        for (double size : new double[] {1.0, 0.8, 0.65, 0.5}) {
            List<Lagoon> one = carveLagoon(seed, h, shoal, cols, rows, cell, width, height, p,
                LAGOON_RADIUS * Math.pow(s, 0.7) * size);
            if (!one.isEmpty()) {
                return one;
            }
        }
        return List.of();
    }

    private static List<Lagoon> carveLagoon(long seed, float[] h, boolean[] shoal, int cols, int rows, double cell,
                                            double width, double height, Params p, double radius) {
        int wanted = 1;
        double rc = radius / cell;
        if (rc < 3) {
            return List.of(); // grid too coarse for a lagoon
        }
        int[] islandOf = labelLand(h, cols, rows);
        double[] toLand = edt(h, cols, rows, true);
        Random rnd = new Random(seed ^ 0x1A6005L);
        Noise2D noise = new Noise2D(seed ^ 0x5A4DL);
        double margin = p.borderMargin() + radius * 1.4;

        List<Integer> candidates = new ArrayList<>();
        for (int j = 0; j < rows; j++) {
            for (int i = 0; i < cols; i++) {
                int k = j * cols + i;
                double d = Math.sqrt(toLand[k]);
                double x = i * cell;
                double y = j * cell;
                if (h[k] <= 0 && d >= 0.45 * rc && d <= 0.7 * rc
                    && x > margin && y > margin && x < width - margin && y < height - margin) {
                    candidates.add(k);
                }
            }
        }
        Collections.shuffle(candidates, rnd);

        List<Lagoon> out = new ArrayList<>();
        int reach = (int) Math.ceil(rc * 1.3);
        for (int k : candidates) {
            if (out.size() >= wanted) {
                break;
            }
            int ci = k % cols;
            int cj = k / cols;
            double cx = ci * cell;
            double cy = cj * cell;
            boolean apart = true;
            for (Lagoon other : out) {
                apart &= Math.hypot(other.x() - cx, other.y() - cy) > radius * 2.8;
            }
            if (!apart) {
                continue;
            }
            // Only one island around (never close a strait) and a shore, not a tip.
            Shore shore = shoreAround(h, islandOf, cols, rows, ci, cj, rc, reach);
            if (shore == null || shore.island() < 0 || shore.fraction() < 0.12 || shore.fraction() > 0.45) {
                continue;
            }
            // Seaward: away from the land in the neighbourhood.
            double sx = shore.sx();
            double sy = shore.sy();
            double sl = Math.hypot(sx, sy);
            if (sl < 1e-6) {
                continue;
            }
            sx /= sl;
            sy /= sl;
            carve(h, shoal, cols, rows, cell, ci, cj, rc, sx, sy, rnd, noise, radius);
            out.add(new Lagoon(Math.round(cx * 100) / 100.0, Math.round(cy * 100) / 100.0,
                Math.round(radius * 100) / 100.0));
        }
        return out;
    }

    /**
     * The land within {@code 1.3 rc} cells of a lagoon candidate: the one island
     * there (-1: none), its share of the circle and the seaward direction (away
     * from the land's centroid, not normalised); null if two islands are around.
     */
    private record Shore(int island, double fraction, double sx, double sy) {
    }

    private static Shore shoreAround(float[] h, int[] islandOf, int cols, int rows, int ci, int cj, double rc,
                                     int reach) {
        int island = -1;
        int land = 0;
        int total = 0;
        double lx = 0;
        double ly = 0;
        for (int dj = -reach; dj <= reach; dj++) {
            for (int di = -reach; di <= reach; di++) {
                int ii = ci + di;
                int jj = cj + dj;
                if (ii < 0 || jj < 0 || ii >= cols || jj >= rows || Math.hypot(di, dj) > rc * 1.3) {
                    continue;
                }
                int n = jj * cols + ii;
                total++;
                if (h[n] > 0) {
                    land++;
                    lx += ii;
                    ly += jj;
                    if (island < 0) {
                        island = islandOf[n];
                    } else if (islandOf[n] != island) {
                        return null;
                    }
                }
            }
        }
        double fraction = total == 0 ? 0 : land / (double) total;
        if (island < 0) {
            return new Shore(-1, fraction, 0, 0);
        }
        return new Shore(island, fraction, ci - lx / land, cj - ly / land);
    }

    /**
     * Archipelago lakes: one big lagoon per main island where one fits (largest
     * island first), sized to the island, each on the island's own shore and well
     * apart from the others. Same carving as {@link #carveLagoons}.
     */
    private static List<Lagoon> carveIslandLagoons(long seed, float[] h, boolean[] shoal, int cols, int rows,
                                                   double cell, double width, double height, Params p,
                                                   List<Archipelago.Main> mains) {
        List<Lagoon> out = new ArrayList<>();
        double largest = LAGOON_RADIUS * Math.pow(width / 28.0, 0.7);
        int[] islandOf = labelLand(h, cols, rows);
        double[] toLand = edt(h, cols, rows, true);
        for (int m = 0; m < mains.size(); m++) {
            Archipelago.Main main = mains.get(m);
            Random rnd = new Random(seed ^ 0x1A6005L ^ ((long) (m + 1) << 24));
            Noise2D noise = new Noise2D(seed ^ 0x5A4DL ^ ((long) (m + 1) << 24));
            for (double size : new double[] {1.0, 0.8, 0.65, 0.5}) {
                double radius = Math.min(largest, ISLAND_LAGOON * main.radius()) * size;
                Lagoon lagoon = carveIslandLagoon(h, shoal, cols, rows, cell, width, height, p, radius, main,
                    islandOf, toLand, out, rnd, noise);
                if (lagoon != null) {
                    out.add(lagoon);
                    islandOf = labelLand(h, cols, rows); // the spit is new land
                    toLand = edt(h, cols, rows, true);
                    break;
                }
            }
        }
        return out;
    }

    private static Lagoon carveIslandLagoon(float[] h, boolean[] shoal, int cols, int rows, double cell,
                                            double width, double height, Params p, double radius,
                                            Archipelago.Main main, int[] islandOf, double[] toLand,
                                            List<Lagoon> placed, Random rnd, Noise2D noise) {
        double rc = radius / cell;
        if (rc < 3) {
            return null; // grid too coarse for a lagoon
        }
        int target = landLabelNear(h, islandOf, cols, rows, cell, main.x(), main.y(), main.radius() * 0.6);
        if (target < 0) {
            return null;
        }
        double margin = p.borderMargin() + radius * 1.4;
        double box = main.radius() * 1.6 + radius * 1.3;
        int i0 = Math.max(1, (int) Math.floor((main.x() - box) / cell));
        int i1 = Math.min(cols - 2, (int) Math.ceil((main.x() + box) / cell));
        int j0 = Math.max(1, (int) Math.floor((main.y() - box) / cell));
        int j1 = Math.min(rows - 2, (int) Math.ceil((main.y() + box) / cell));
        List<Integer> candidates = new ArrayList<>();
        for (int j = j0; j <= j1; j++) {
            for (int i = i0; i <= i1; i++) {
                int k = j * cols + i;
                double d = Math.sqrt(toLand[k]);
                double x = i * cell;
                double y = j * cell;
                if (h[k] <= 0 && d >= 0.45 * rc && d <= 0.7 * rc
                    && x > margin && y > margin && x < width - margin && y < height - margin) {
                    candidates.add(k);
                }
            }
        }
        Collections.shuffle(candidates, rnd);
        int reach = (int) Math.ceil(rc * 1.3);
        for (int k : candidates) {
            int ci = k % cols;
            int cj = k / cols;
            double cx = ci * cell;
            double cy = cj * cell;
            boolean apart = true;
            for (Lagoon other : placed) {
                apart &= Math.hypot(other.x() - cx, other.y() - cy) > (radius + other.radius()) * 1.4;
            }
            if (!apart) {
                continue;
            }
            Shore shore = shoreAround(h, islandOf, cols, rows, ci, cj, rc, reach);
            if (shore == null || shore.island() != target || shore.fraction() < 0.12 || shore.fraction() > 0.45) {
                continue;
            }
            double sl = Math.hypot(shore.sx(), shore.sy());
            if (sl < 1e-6) {
                continue;
            }
            carveSoft(h, shoal, cols, rows, cell, ci, cj, rc, shore.sx() / sl, shore.sy() / sl, rnd, noise, radius);
            return new Lagoon(Math.round(cx * 100) / 100.0, Math.round(cy * 100) / 100.0,
                Math.round(radius * 100) / 100.0);
        }
        return null;
    }

    /**
     * {@link #carve} for the coarse grids of the archipelago lakes: the same
     * basin, bar, spit and inlets, but blended (spit height vs. bar depth by
     * smooth weights over the radius, the seaward side and the inlets) instead
     * of switched per node, so the spit traces as a smooth arc rather than a
     * staircase of 4-unit cells.
     */
    private static void carveSoft(float[] h, boolean[] shoal, int cols, int rows, double cell, int ci, int cj,
                                  double rc, double sx, double sy, Random rnd, Noise2D noise, double radius) {
        int reach = (int) Math.ceil(rc * 1.25);
        double side = rnd.nextBoolean() ? 1 : -1;
        double inletAngle = side * Math.toRadians(45 + rnd.nextDouble() * 35);
        double[][] inlets = radius >= TWO_INLETS_RADIUS
            ? new double[][] {rotate(sx, sy, inletAngle), rotate(sx, sy, -inletAngle * (0.7 + 0.3 * rnd.nextDouble()))}
            : new double[][] {rotate(sx, sy, inletAngle)};
        double halfWidth = Math.max(Math.toRadians(22), Math.max(INLET_WIDTH, 4 * cell) / (2 * radius));
        double inletCos = Math.cos(halfWidth);
        // The spit: about two cells wide between these radii, each edge blended over a cell.
        double ramp = 1.0 / rc;
        double spitIn = Math.min(0.78, 1 - 2.6 / rc);
        List<Integer> spit = new ArrayList<>();
        for (int dj = -reach; dj <= reach; dj++) {
            for (int di = -reach; di <= reach; di++) {
                int ii = ci + di;
                int jj = cj + dj;
                if (ii < 1 || jj < 1 || ii >= cols - 1 || jj >= rows - 1) {
                    continue;
                }
                int n = jj * cols + ii;
                if (h[n] > 0) {
                    continue; // the island itself stays
                }
                double x = ii * cell;
                double y = jj * cell;
                double wobble = 0.9 + 0.25 * noise.fbm(x / (rc * cell * 0.7), y / (rc * cell * 0.7), 2, 2.0, 0.5);
                double dist = Math.hypot(di, dj);
                double rr = dist / (rc * wobble);
                if (rr > 1) {
                    continue;
                }
                double ux = dist < 1e-9 ? 0 : di / dist;
                double uy = dist < 1e-9 ? 0 : dj / dist;
                double seaward = ux * sx + uy * sy;
                double inlet = 0;
                for (double[] in : inlets) {
                    inlet = Math.max(inlet, smoothstep(inletCos - 0.04, inletCos + 0.04, ux * in[0] + uy * in[1]));
                }
                double water;
                if (rr > 0.8) {
                    water = BAR_DEPTH;
                } else {
                    double floor = -(FLOOR_SHALLOW + (FLOOR_DEEP - FLOOR_SHALLOW) * (1 - rr)
                        * (0.75 + 0.25 * noise.fbm(x * 0.6 + 3.1, y * 0.6, 2, 2.0, 0.5)));
                    floor += (BAR_DEPTH - floor) * smoothstep(0.62, 0.8, rr);
                    water = Math.max(h[n], Math.min(BAR_DEPTH, floor));
                }
                // Spit weight: on the seaward rim, out of the inlets, back to the bar at the outer edge.
                double w = smoothstep(spitIn - ramp / 2, spitIn + ramp / 2, rr) * (1 - smoothstep(1 - ramp, 1, rr))
                    * smoothstep(-0.55, -0.35, seaward) * (1 - inlet);
                double top = SPIT_HEIGHT * (0.8 + 0.6 * (0.5 + 0.5 * noise.fbm(x * 0.9, y * 0.9, 2, 2.0, 0.5)));
                h[n] = (float) (water + (top - water) * w);
                if (h[n] > 0) {
                    spit.add(n);
                } else {
                    shoal[n] = true;
                }
            }
        }
        if (!spit.isEmpty() && !reachableFromEdge(h, cols, rows, cj * cols + ci, true)) {
            for (int n : spit) {
                h[n] = BAR_DEPTH;
                shoal[n] = true;
            }
        }
    }

    /** Label of the land node nearest to (x, y) within {@code within} world units, or -1. */
    private static int landLabelNear(float[] h, int[] islandOf, int cols, int rows, double cell, double x, double y,
                                     double within) {
        int ci = (int) Math.round(x / cell);
        int cj = (int) Math.round(y / cell);
        int r = (int) Math.ceil(within / cell);
        int best = -1;
        double bestD = Double.MAX_VALUE;
        for (int dj = -r; dj <= r; dj++) {
            for (int di = -r; di <= r; di++) {
                int i = ci + di;
                int j = cj + dj;
                if (i < 0 || j < 0 || i >= cols || j >= rows || h[j * cols + i] <= 0) {
                    continue;
                }
                double d = di * di + dj * dj;
                if (d < bestD) {
                    bestD = d;
                    best = islandOf[j * cols + i];
                }
            }
        }
        return best;
    }

    private static void carve(float[] h, boolean[] shoal, int cols, int rows, double cell, int ci, int cj, double rc,
                              double sx, double sy, Random rnd, Noise2D noise, double radius) {
        int reach = (int) Math.ceil(rc * 1.25);
        // Inlets through the spit, off to the side(s) of the seaward direction:
        // always at least INLET_WIDTH wide; a big lagoon gets one on each side.
        double side = rnd.nextBoolean() ? 1 : -1;
        double inletAngle = side * Math.toRadians(45 + rnd.nextDouble() * 35);
        double[][] inlets = radius >= TWO_INLETS_RADIUS
            ? new double[][] {rotate(sx, sy, inletAngle), rotate(sx, sy, -inletAngle * (0.7 + 0.3 * rnd.nextDouble()))}
            : new double[][] {rotate(sx, sy, inletAngle)};
        double halfWidth = Math.max(Math.toRadians(22), Math.max(INLET_WIDTH, 4 * cell) / (2 * radius));
        double inletCos = Math.cos(halfWidth);
        double spitStart = Math.min(0.8, 1 - 2.2 / rc);
        List<Integer> spit = new ArrayList<>();
        for (int dj = -reach; dj <= reach; dj++) {
            for (int di = -reach; di <= reach; di++) {
                int ii = ci + di;
                int jj = cj + dj;
                if (ii < 1 || jj < 1 || ii >= cols - 1 || jj >= rows - 1) {
                    continue;
                }
                int n = jj * cols + ii;
                if (h[n] > 0) {
                    continue; // the island itself stays
                }
                double x = ii * cell;
                double y = jj * cell;
                double wobble = 0.9 + 0.25 * noise.fbm(x / (rc * cell * 0.7), y / (rc * cell * 0.7), 2, 2.0, 0.5);
                double dist = Math.hypot(di, dj);
                double rr = dist / (rc * wobble);
                if (rr > 1) {
                    continue;
                }
                double ux = dist < 1e-9 ? 0 : di / dist;
                double uy = dist < 1e-9 ? 0 : dj / dist;
                double seaward = ux * sx + uy * sy;
                boolean inInlet = false;
                for (double[] inlet : inlets) {
                    inInlet |= ux * inlet[0] + uy * inlet[1] > inletCos;
                }
                // At least two cells wide, so the spit traces as one continuous strip.
                if (rr > spitStart && seaward > -0.45 && !inInlet) {
                    spit.add(n); // sand spit along the seaward rim
                    h[n] = (float) (SPIT_HEIGHT * (0.8 + 0.6 * (0.5 + 0.5 * noise.fbm(x * 0.9, y * 0.9, 2, 2.0, 0.5))));
                    continue;
                }
                if (rr > 0.8) {
                    h[n] = BAR_DEPTH; // the bar: barely covered, too shallow for a keel
                } else {
                    double floor = -(FLOOR_SHALLOW + (FLOOR_DEEP - FLOOR_SHALLOW) * (1 - rr)
                        * (0.75 + 0.25 * noise.fbm(x * 0.6 + 3.1, y * 0.6, 2, 2.0, 0.5)));
                    // The floor shelves up onto the bar instead of ending in a step.
                    double shelf = smoothstep(0.62, 0.8, rr);
                    floor += (BAR_DEPTH - floor) * shelf;
                    h[n] = (float) Math.max(h[n], Math.min(BAR_DEPTH, floor));
                }
                shoal[n] = true;
            }
        }
        // A board must always be able to sail out: the lagoon has to connect to
        // the open lake by a channel a few cells wide (through an inlet or over
        // the bar); otherwise drop the spit back to a submerged bar.
        if (!spit.isEmpty() && !reachableFromEdge(h, cols, rows, cj * cols + ci, true)) {
            for (int n : spit) {
                h[n] = BAR_DEPTH;
                shoal[n] = true;
            }
        }
    }

    private static double[] rotate(double x, double y, double angle) {
        return new double[] {x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)};
    }

    /**
     * Water path from the lake edge to {@code target}. With {@code wide}, only
     * nodes whose 8 neighbours are water too count (a channel of 3+ cells).
     */
    static boolean reachableFromEdge(float[] h, int cols, int rows, int target, boolean wide) {
        float[] pass = h;
        if (wide) {
            pass = new float[h.length];
            for (int j = 0; j < rows; j++) {
                for (int i = 0; i < cols; i++) {
                    int k = j * cols + i;
                    boolean clear = h[k] <= 0;
                    for (int dj = -1; dj <= 1 && clear; dj++) {
                        for (int di = -1; di <= 1 && clear; di++) {
                            int ii = i + di;
                            int jj = j + dj;
                            if (ii >= 0 && jj >= 0 && ii < cols && jj < rows && h[jj * cols + ii] > 0) {
                                clear = false;
                            }
                        }
                    }
                    pass[k] = clear || k == target ? -1f : 1f;
                }
            }
        }
        boolean[] open = new boolean[h.length];
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        for (int i = 0; i < cols; i++) {
            seed(pass, open, queue, i);
            seed(pass, open, queue, (rows - 1) * cols + i);
        }
        for (int j = 0; j < rows; j++) {
            seed(pass, open, queue, j * cols);
            seed(pass, open, queue, j * cols + cols - 1);
        }
        while (!queue.isEmpty()) {
            int k = queue.poll();
            if (k == target) {
                return true;
            }
            int i = k % cols;
            int j = k / cols;
            if (i > 0) seed(pass, open, queue, k - 1);
            if (i < cols - 1) seed(pass, open, queue, k + 1);
            if (j > 0) seed(pass, open, queue, k - cols);
            if (j < rows - 1) seed(pass, open, queue, k + cols);
        }
        return open[target];
    }

    /** Keelboat clearance: the coastline SDF combined with the distance to lagoon shoals. */
    private static float[] keelDistance(float[] h, boolean[] shoal, float[] sdf, int cols, int rows, double cell) {
        boolean any = false;
        for (boolean b : shoal) {
            any |= b;
        }
        if (!any) {
            return sdf;
        }
        // Free = water a keel can sail (not land, not shoal): the way out of a lagoon.
        boolean[] free = new boolean[shoal.length];
        for (int k = 0; k < shoal.length; k++) {
            free[k] = h[k] <= 0 && !shoal[k];
        }
        double[] toShoal = edtMask(shoal, true, cols, rows);
        double[] toFree = edtMask(free, true, cols, rows);
        float[] keel = new float[sdf.length];
        for (int k = 0; k < sdf.length; k++) {
            double shoalSdf = shoal[k]
                ? -(Math.sqrt(toFree[k]) * cell - cell * 0.5)
                : Math.sqrt(toShoal[k]) * cell - cell * 0.5;
            keel[k] = (float) Math.min(sdf[k], shoalSdf);
        }
        return keel;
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
        boolean[] land = new boolean[h.length];
        for (int k = 0; k < h.length; k++) {
            land[k] = h[k] > 0;
        }
        return edtMask(land, featureIsLand, cols, rows);
    }

    /** Squared distance (in cells) to the nearest node whose mask equals {@code feature}. */
    private static double[] edtMask(boolean[] mask, boolean feature, int cols, int rows) {
        double[] grid = new double[mask.length];
        for (int k = 0; k < mask.length; k++) {
            grid[k] = mask[k] == feature ? 0 : FAR;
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
