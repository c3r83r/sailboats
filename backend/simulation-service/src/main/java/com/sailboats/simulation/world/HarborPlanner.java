package com.sailboats.simulation.world;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.PriorityQueue;

/**
 * Places harbours on sheltered, reachable stretches of coast, links them with
 * waterways (A* through open water, kept clear of the shore), marks narrow
 * passages with lateral buoys (Polish inland system, see {@link #placeMarks})
 * and puts lighthouses on nearby capes.
 *
 * <p>Boats are the same size on every lake, so clearances are in absolute world
 * units; spacing and counts scale with the lake size.
 */
final class HarborPlanner {

    record Port(String id, String name, String kind, double x, double y, double landX, double landY,
                double facing, int size, long seed, int island) {
    }

    record Mark(double x, double y, String side) {
    }

    record Waterway(String id, String from, String to, List<double[]> points, List<Mark> marks) {
    }

    record Landmark(String id, String kind, double x, double y) {
    }

    record Plan(List<Port> ports, List<Waterway> waterways, List<Landmark> landmarks) {
    }

    /** Minimum distance a waterway keeps from land (boat length is ~1.5). */
    static final double CHANNEL_CLEARANCE = 0.7;
    private static final double DOCK_OFFSET = 1.2;
    private static final int MAX_MARKS = 160;
    // Compactness (4 pi area / perimeter^2) assumed for an archipelago's main island.
    private static final double ROUND_ISLAND = 0.75;
    private static final double ARCHIPELAGO_PORT_SPACING = 85;

    private HarborPlanner() {
    }

    static Plan plan(long seed, TerrainGenerator.Result terrain, double width, double height) {
        return plan(seed, terrain, width, height, false);
    }

    /**
     * @param archipelago mega / giga lake: big main islands get a harbour every
     *                    {@code spacing} or so of coast instead of at most two, and
     *                    the towns draw from a longer list of names
     */
    static Plan plan(long seed, TerrainGenerator.Result terrain, double width, double height, boolean archipelago) {
        TerrainGrid grid = terrain.grid();
        double s = width / 28.0;
        double scale = Math.sqrt(s);
        List<Port> ports = placePorts(seed, terrain, width, height, s, scale, archipelago);
        // Channels are for keelboats: lagoon shoals count as shore.
        List<Waterway> waterways = linkPorts(grid.keelView(), ports, scale);
        List<Landmark> landmarks = placeLighthouses(grid, terrain.coastlines(), ports, s, scale);
        return new Plan(ports, waterways, landmarks);
    }

    // ---- Ports ------------------------------------------------------------------

    private record Candidate(double x, double y, double landX, double landY, int island, double score) {
    }

    private static List<Port> placePorts(long seed, TerrainGenerator.Result terrain, double width, double height,
                                         double s, double scale, boolean archipelago) {
        TerrainGrid grid = terrain.grid();
        int maxPorts = (int) Math.round(2 * Math.pow(s, 0.6));
        // Archipelago: a harbour every ~85 (MEGA) to ~115 (GIGA) units of coast,
        // so that around the big islands there is always one within reach.
        double spacing = archipelago ? ARCHIPELAGO_PORT_SPACING * Math.pow(s / 30.0, 0.27) : 8 * Math.pow(s, 0.75);
        double shelterRadius = 3 * scale;
        double townDistance = 1.2 * scale;
        double minIslandArea = 3 * s;
        double edgeMargin = 2.5;

        List<Candidate> candidates = new ArrayList<>();
        double step = Math.max(0.6, grid.cell());
        for (List<double[]> ring : terrain.coastlines()) {
            for (double[] p : resample(ring, step)) {
                double[] out = grid.awayFromLand(p[0], p[1]);
                if (out[0] == 0 && out[1] == 0) {
                    continue;
                }
                double dx = p[0] + out[0] * DOCK_OFFSET;
                double dy = p[1] + out[1] * DOCK_OFFSET;
                double dockSdf = grid.keelSdfAt(dx, dy); // a quay keelboats can reach
                if (dockSdf < 0.8 || dockSdf > 2.0
                    || dx < edgeMargin || dy < edgeMargin || dx > width - edgeMargin || dy > height - edgeMargin) {
                    continue;
                }
                double lx = p[0] - out[0] * townDistance;
                double ly = p[1] - out[1] * townDistance;
                if (grid.sdfAt(lx, ly) > -0.4 || grid.heightAt(lx, ly) > 0.65) {
                    continue; // town would sit in the water, on the beach or on a cliff
                }
                int island = islandAt(terrain, lx, ly);
                if (island < 0 || terrain.islandArea()[island] < minIslandArea) {
                    continue;
                }
                double shelter = landFraction(grid, dx, dy, shelterRadius);
                if (shelter < 0.12 || shelter > 0.7) {
                    continue; // exposed headland or a too-narrow inlet
                }
                double bay = 1 - Math.abs(shelter - 0.42) * 2;
                double islandBonus = Math.min(1, terrain.islandArea()[island] / (20 * s));
                double flat = 1 - grid.heightAt(lx, ly);
                candidates.add(new Candidate(dx, dy, lx, ly, island, bay + 0.35 * islandBonus + 0.2 * flat));
            }
        }
        candidates.sort(Comparator.comparingDouble(Candidate::score).reversed());

        List<Port> ports = new ArrayList<>();
        PlaceNames names = new PlaceNames(seed, archipelago);
        int[] perIsland = new int[terrain.islandArea().length];
        for (Candidate c : candidates) {
            if (ports.size() >= maxPorts) {
                break;
            }
            double area = terrain.islandArea()[c.island()];
            int allowed = area > 25 * s ? 2 : 1;
            if (archipelago && area > 25 * s) {
                // One harbour per `spacing` of coast (perimeter of a fairly round island).
                allowed = Math.max(2, (int) Math.round(Math.sqrt(4 * Math.PI * area / ROUND_ISLAND) / spacing));
            }
            if (perIsland[c.island()] >= allowed) {
                continue;
            }
            boolean tooClose = false;
            for (Port other : ports) {
                if (Math.hypot(other.x() - c.x(), other.y() - c.y()) < spacing) {
                    tooClose = true;
                    break;
                }
            }
            if (tooClose) {
                continue;
            }
            perIsland[c.island()]++;
            int size = area >= 25 * s ? 3 : area >= 10 * s ? 2 : 1;
            double facing = Math.toDegrees(Math.atan2(c.y() - c.landY(), c.x() - c.landX()));
            facing = (facing % 360 + 360) % 360;
            int index = ports.size() + 1;
            ports.add(new Port("port-" + index, names.next(), size >= 2 ? "town" : "village",
                round2(c.x()), round2(c.y()), round2(c.landX()), round2(c.landY()), round2(facing), size,
                mix(seed, index), c.island()));
        }
        return ports;
    }

    private static int islandAt(TerrainGenerator.Result terrain, double x, double y) {
        TerrainGrid grid = terrain.grid();
        int i = (int) Math.round(x / grid.cell());
        int j = (int) Math.round(y / grid.cell());
        for (int r = 0; r <= 2; r++) {
            for (int dj = -r; dj <= r; dj++) {
                for (int di = -r; di <= r; di++) {
                    int ii = i + di;
                    int jj = j + dj;
                    if (ii < 0 || jj < 0 || ii >= grid.cols() || jj >= grid.rows()) {
                        continue;
                    }
                    int id = terrain.islandOf()[jj * grid.cols() + ii];
                    if (id >= 0) {
                        return id;
                    }
                }
            }
        }
        return -1;
    }

    private static double landFraction(TerrainGrid grid, double x, double y, double radius) {
        int land = 0;
        int total = 0;
        for (int ring = 1; ring <= 2; ring++) {
            double r = radius * ring / 2.0;
            for (int a = 0; a < 16; a++) {
                double ang = Math.PI * 2 * a / 16 + ring * 0.2;
                if (grid.isLand(x + Math.cos(ang) * r, y + Math.sin(ang) * r)) {
                    land++;
                }
                total++;
            }
        }
        return (double) land / total;
    }

    // ---- Waterways --------------------------------------------------------------

    private static List<Waterway> linkPorts(TerrainGrid grid, List<Port> ports, double scale) {
        List<Waterway> out = new ArrayList<>();
        if (ports.size() < 2) {
            return out;
        }
        // Minimum spanning tree (Prim) over straight-line distances.
        int n = ports.size();
        boolean[] in = new boolean[n];
        double[] best = new double[n];
        int[] parent = new int[n];
        Arrays.fill(best, Double.MAX_VALUE);
        Arrays.fill(parent, -1);
        best[0] = 0;
        List<int[]> edges = new ArrayList<>();
        for (int iter = 0; iter < n; iter++) {
            int u = -1;
            for (int k = 0; k < n; k++) {
                if (!in[k] && (u < 0 || best[k] < best[u])) {
                    u = k;
                }
            }
            in[u] = true;
            if (parent[u] >= 0) {
                edges.add(new int[] {parent[u], u});
            }
            for (int v = 0; v < n; v++) {
                double d = Math.hypot(ports.get(u).x() - ports.get(v).x(), ports.get(u).y() - ports.get(v).y());
                if (!in[v] && d < best[v]) {
                    best[v] = d;
                    parent[v] = u;
                }
            }
        }

        int marks = 0;
        for (int[] e : edges) {
            Port a = ports.get(e[0]);
            Port b = ports.get(e[1]);
            List<double[]> path = findPath(grid, a.x(), a.y(), b.x(), b.y());
            if (path == null) {
                continue;
            }
            path = smooth(grid, pull(grid, path));
            List<Mark> wayMarks = marks < MAX_MARKS ? placeMarks(grid, path, scale, MAX_MARKS - marks) : List.of();
            marks += wayMarks.size();
            List<double[]> rounded = new ArrayList<>(path.size());
            for (double[] p : path) {
                rounded.add(new double[] {round2(p[0]), round2(p[1])});
            }
            out.add(new Waterway("ww-" + (out.size() + 1), a.id(), b.id(), rounded, wayMarks));
        }
        return out;
    }

    // A* over grid nodes that keep CHANNEL_CLEARANCE from land; prefers open water.
    private static List<double[]> findPath(TerrainGrid grid, double sx, double sy, double gx, double gy) {
        int cols = grid.cols();
        int rows = grid.rows();
        double cell = grid.cell();
        int start = nearestPassable(grid, sx, sy);
        int goal = nearestPassable(grid, gx, gy);
        if (start < 0 || goal < 0) {
            return null;
        }
        double[] g = new double[cols * rows];
        Arrays.fill(g, Double.MAX_VALUE);
        int[] from = new int[cols * rows];
        Arrays.fill(from, -1);
        boolean[] closed = new boolean[cols * rows];
        PriorityQueue<double[]> open = new PriorityQueue<>(Comparator.comparingDouble(o -> o[0]));
        g[start] = 0;
        open.add(new double[] {heuristic(start, goal, cols, cell), start});
        int[] di = {1, -1, 0, 0, 1, 1, -1, -1};
        int[] dj = {0, 0, 1, -1, 1, -1, 1, -1};
        while (!open.isEmpty()) {
            int cur = (int) open.poll()[1];
            if (cur == goal) {
                break;
            }
            if (closed[cur]) {
                continue;
            }
            closed[cur] = true;
            int ci = cur % cols;
            int cj = cur / cols;
            for (int d = 0; d < 8; d++) {
                int ni = ci + di[d];
                int nj = cj + dj[d];
                if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) {
                    continue;
                }
                int nk = nj * cols + ni;
                double sdf = grid.sdfNode(ni, nj);
                if (closed[nk] || sdf < CHANNEL_CLEARANCE) {
                    continue;
                }
                double stepLen = (d < 4 ? 1 : Math.sqrt(2)) * cell;
                double shorePenalty = 1 + 2.0 * Math.exp(-(sdf - CHANNEL_CLEARANCE) / 2.0);
                double cand = g[cur] + stepLen * shorePenalty;
                if (cand < g[nk]) {
                    g[nk] = cand;
                    from[nk] = cur;
                    open.add(new double[] {cand + heuristic(nk, goal, cols, cell), nk});
                }
            }
        }
        if (from[goal] < 0 && goal != start) {
            return null;
        }
        List<double[]> path = new ArrayList<>();
        path.add(new double[] {gx, gy});
        for (int k = goal; k >= 0; k = from[k]) {
            path.add(new double[] {(k % cols) * cell, (k / cols) * cell});
            if (k == start) {
                break;
            }
        }
        path.add(new double[] {sx, sy});
        java.util.Collections.reverse(path);
        return path;
    }

    private static double heuristic(int a, int b, int cols, double cell) {
        return Math.hypot((a % cols) - (b % cols), (a / cols) - (b / cols)) * cell;
    }

    private static int nearestPassable(TerrainGrid grid, double x, double y) {
        int ci = (int) Math.round(x / grid.cell());
        int cj = (int) Math.round(y / grid.cell());
        int best = -1;
        double bestD = Double.MAX_VALUE;
        int r = Math.max(2, (int) Math.ceil(2.5 / grid.cell()));
        for (int dj = -r; dj <= r; dj++) {
            for (int di = -r; di <= r; di++) {
                int i = ci + di;
                int j = cj + dj;
                if (i < 0 || j < 0 || i >= grid.cols() || j >= grid.rows() || grid.sdfNode(i, j) < CHANNEL_CLEARANCE) {
                    continue;
                }
                double d = Math.hypot(i * grid.cell() - x, j * grid.cell() - y);
                if (d < bestD) {
                    bestD = d;
                    best = j * grid.cols() + i;
                }
            }
        }
        return best;
    }

    // String pulling: skip intermediate nodes while the shortcut stays clear.
    private static List<double[]> pull(TerrainGrid grid, List<double[]> path) {
        List<double[]> out = new ArrayList<>();
        int i = 0;
        out.add(path.get(0));
        while (i < path.size() - 1) {
            int j = path.size() - 1;
            while (j > i + 1 && !grid.segmentClear(path.get(i)[0], path.get(i)[1], path.get(j)[0], path.get(j)[1],
                CHANNEL_CLEARANCE * 0.9)) {
                j--;
            }
            out.add(path.get(j));
            i = j;
        }
        return out;
    }

    // Chaikin corner cutting, keeping the original corner when a cut would graze land.
    private static List<double[]> smooth(TerrainGrid grid, List<double[]> path) {
        List<double[]> cur = path;
        for (int pass = 0; pass < 2; pass++) {
            if (cur.size() < 3) {
                return cur;
            }
            List<double[]> next = new ArrayList<>();
            next.add(cur.get(0));
            for (int k = 1; k < cur.size() - 1; k++) {
                double[] a = cur.get(k - 1);
                double[] b = cur.get(k);
                double[] c = cur.get(k + 1);
                double[] q = {b[0] * 0.75 + a[0] * 0.25, b[1] * 0.75 + a[1] * 0.25};
                double[] r = {b[0] * 0.75 + c[0] * 0.25, b[1] * 0.75 + c[1] * 0.25};
                if (grid.segmentClear(q[0], q[1], r[0], r[1], CHANNEL_CLEARANCE * 0.8)) {
                    next.add(q);
                    next.add(r);
                } else {
                    next.add(b);
                }
            }
            next.add(cur.get(cur.size() - 1));
            cur = next;
        }
        return cur;
    }

    /**
     * Buoyage direction of a waterway: +1 if it runs the way its points are listed, -1 if
     * against them. The lakes are inland waters, so marks follow the Polish inland rules
     * (handbook pp. 53, 65): the fairway is marked from south to north, or from east to west
     * when it runs mostly east-west. One direction for the whole waterway, so the colours never
     * swap sides along the way. Map y grows southward, so north is -y and west is -x.
     */
    static int buoyageSign(List<double[]> path) {
        double[] a = path.get(0);
        double[] b = path.get(path.size() - 1);
        double dx = b[0] - a[0];
        double dy = b[1] - a[1];
        if (Math.abs(dy) >= Math.abs(dx)) {
            return dy <= 0 ? 1 : -1;
        }
        return dx <= 0 ? 1 : -1;
    }

    /**
     * Lateral marks where the channel is narrow or near a harbour mouth, Polish inland system:
     * seen in the buoyage direction, the right-hand ("starboard") boundary carries red cans and
     * the left-hand ("port") boundary green cones. (IALA A, used at sea, is the other way round.)
     */
    private static List<Mark> placeMarks(TerrainGrid grid, List<double[]> path, double scale, int budget) {
        List<Mark> out = new ArrayList<>();
        double spacing = 4 * scale;
        double narrow = 3 * scale;
        double approach = 3 * scale;
        double total = length(path);
        if (total < 1e-6) {
            return out;
        }
        int sign = buoyageSign(path);
        for (double dist = spacing * 0.5; dist < total && out.size() + 2 <= budget; dist += spacing) {
            double[] pt = pointAt(path, dist);
            double toEnd = Math.min(dist, total - dist);
            double sdf = grid.sdfAt(pt[0], pt[1]);
            if (sdf >= narrow && toEnd >= approach) {
                continue; // open water: no buoys needed
            }
            double tx = pt[2] * sign;
            double ty = pt[3] * sign;
            // Right-hand normal of the buoyage direction (y points south): (-ty, tx).
            double half = Math.max(0.5, Math.min(sdf * 0.6, 1.2 * scale));
            double[] right = {pt[0] - ty * half, pt[1] + tx * half};
            double[] left = {pt[0] + ty * half, pt[1] - tx * half};
            if (grid.sdfAt(right[0], right[1]) > 0.3) {
                out.add(new Mark(round2(right[0]), round2(right[1]), "starboard"));
            }
            if (grid.sdfAt(left[0], left[1]) > 0.3) {
                out.add(new Mark(round2(left[0]), round2(left[1]), "port"));
            }
        }
        return out;
    }

    // ---- Lighthouses ------------------------------------------------------------

    private static List<Landmark> placeLighthouses(TerrainGrid grid, List<List<double[]>> coastlines, List<Port> ports,
                                                   double s, double scale) {
        List<double[]> capes = new ArrayList<>(); // {x, y, convexity}
        double capeRadius = 2.5 * scale;
        for (List<double[]> ring : coastlines) {
            for (double[] p : resample(ring, Math.max(0.8, grid.cell()))) {
                double[] out = grid.awayFromLand(p[0], p[1]);
                double lx = p[0] - out[0] * 0.45;
                double ly = p[1] - out[1] * 0.45;
                if (!grid.isLand(lx, ly)) {
                    continue;
                }
                double fraction = landFraction(grid, lx, ly, capeRadius);
                if (fraction <= 0.35) {
                    capes.add(new double[] {lx, ly, fraction});
                }
            }
        }
        capes.sort(Comparator.comparingDouble(c -> c[2]));
        List<Landmark> out = new ArrayList<>();
        double minSpacing = 5 * scale;
        int limit = ports.size() + (int) Math.round(s / 3);
        // First one cape near each harbour approach, then the most prominent others.
        for (Port port : ports) {
            for (double[] c : capes) {
                if (Math.hypot(c[0] - port.x(), c[1] - port.y()) <= 6 * scale && farEnough(out, c, minSpacing)) {
                    out.add(new Landmark("lh-" + (out.size() + 1), "lighthouse", round2(c[0]), round2(c[1])));
                    break;
                }
            }
        }
        for (double[] c : capes) {
            if (out.size() >= limit) {
                break;
            }
            if (farEnough(out, c, minSpacing * 2)) {
                out.add(new Landmark("lh-" + (out.size() + 1), "lighthouse", round2(c[0]), round2(c[1])));
            }
        }
        return out;
    }

    private static boolean farEnough(List<Landmark> placed, double[] c, double spacing) {
        for (Landmark l : placed) {
            if (Math.hypot(l.x() - c[0], l.y() - c[1]) < spacing) {
                return false;
            }
        }
        return true;
    }

    // ---- Geometry helpers ---------------------------------------------------------

    /** Points spaced ~{@code step} apart along a closed ring. */
    static List<double[]> resample(List<double[]> ring, double step) {
        List<double[]> out = new ArrayList<>();
        double carry = 0;
        for (int k = 0; k < ring.size(); k++) {
            double[] a = ring.get(k);
            double[] b = ring.get((k + 1) % ring.size());
            double len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            double t = carry;
            while (t < len) {
                double f = t / len;
                out.add(new double[] {a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f});
                t += step;
            }
            carry = t - len;
        }
        return out;
    }

    private static double length(List<double[]> path) {
        double total = 0;
        for (int k = 1; k < path.size(); k++) {
            total += Math.hypot(path.get(k)[0] - path.get(k - 1)[0], path.get(k)[1] - path.get(k - 1)[1]);
        }
        return total;
    }

    /** Point at arc length {@code dist}: {x, y, unit tangent x, unit tangent y}. */
    private static double[] pointAt(List<double[]> path, double dist) {
        double acc = 0;
        for (int k = 1; k < path.size(); k++) {
            double[] a = path.get(k - 1);
            double[] b = path.get(k);
            double len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (acc + len >= dist && len > 1e-9) {
                double f = (dist - acc) / len;
                return new double[] {a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f,
                    (b[0] - a[0]) / len, (b[1] - a[1]) / len};
            }
            acc += len;
        }
        double[] a = path.get(path.size() - 2);
        double[] b = path.get(path.size() - 1);
        double len = Math.max(1e-9, Math.hypot(b[0] - a[0], b[1] - a[1]));
        return new double[] {b[0], b[1], (b[0] - a[0]) / len, (b[1] - a[1]) / len};
    }

    static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static long mix(long seed, int index) {
        long z = seed + 0x9E3779B97F4A7C15L * index;
        z = (z ^ (z >>> 30)) * 0xBF58476D1CE4E5B9L;
        z = (z ^ (z >>> 27)) * 0x94D049BB133111EBL;
        return (z ^ (z >>> 31)) & 0x1FFFFFFFFFFFFFL; // fits a JS number exactly
    }
}
