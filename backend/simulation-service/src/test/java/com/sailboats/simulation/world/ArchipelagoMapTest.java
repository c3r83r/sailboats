package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.common.dto.IslandDto;
import com.sailboats.common.dto.LagoonDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * MEGA (9 x LARGE) and GIGA (9 x MEGA) lakes: an archipelago of a few big,
 * round main islands with small satellites and wide open water between the
 * groups. "Rounder" and "room to sail" are measured against LARGE:
 * <ul>
 *   <li>compactness of the islands that hold the land, 4 pi area / perimeter^2
 *       (1 = a circle; the fBm islands of LARGE score ~0.3),</li>
 *   <li>islands per area, the share of land,</li>
 *   <li>open water: the share of water at least 25 units (125 m) from any shore.</li>
 * </ul>
 */
class ArchipelagoMapTest {

    private static final long[] SEEDS = {1, 2, 3};
    private static final Map<String, WorldMap> MAPS = new HashMap<>();

    private static WorldMap map(LakeSize size, long seed) {
        return MAPS.computeIfAbsent(size + "-" + seed, k -> WorldMap.generate(seed, size));
    }

    /** Shape statistics of one map. */
    private record Shape(double landShare, double compactness, double islandsPer100k, double openWater,
                         double maxOpenRadius, int bigIslands) {
    }

    private static Shape shape(WorldMap map, LakeSize size) {
        TerrainGrid t = map.terrain();
        int land = 0;
        int water = 0;
        int open = 0;
        double maxSdf = 0;
        for (int j = 0; j < t.rows(); j++) {
            for (int i = 0; i < t.cols(); i++) {
                if (t.heightNode(i, j) > 0) {
                    land++;
                } else {
                    water++;
                    maxSdf = Math.max(maxSdf, t.sdfNode(i, j));
                    open += t.sdfNode(i, j) >= 25 ? 1 : 0;
                }
            }
        }
        double landArea = land * t.cell() * t.cell();
        // Area-weighted compactness of the islands that hold the land (each at least
        // 1 % of it): specks and lagoon spits do not dilute it either way.
        double weighted = 0;
        double weight = 0;
        int counted = 0;
        int big = 0;
        for (IslandDto island : map.islands()) {
            double a = area(island.points());
            if (a >= 4 * t.cell() * t.cell()) {
                counted++;
            }
            if (a >= 0.01 * landArea) {
                double p = perimeter(island.points());
                weighted += a * 4 * Math.PI * a / (p * p);
                weight += a;
            }
            if (a >= 0.06 * landArea) {
                big++;
            }
        }
        double lakeArea = size.getWorldWidth() * size.getWorldHeight();
        return new Shape(land / (double) (land + water), weighted / weight, counted / lakeArea * 100_000,
            open / (double) water, maxSdf, big);
    }

    @Test
    void theArchipelagoIsRounderAndHasFarMoreOpenWaterThanALargeLake() {
        for (long seed : SEEDS) {
            Shape large = shape(map(LakeSize.LARGE, seed), LakeSize.LARGE);
            for (LakeSize size : new LakeSize[] {LakeSize.MEGA, LakeSize.GIGA}) {
                Shape huge = shape(map(size, seed), size);
                String what = size + " seed " + seed;
                // Rounder: smooth outlines with gentle bays, not fractal fringes.
                assertThat(large.compactness()).as("LARGE seed %d compactness", seed).isLessThan(0.45);
                assertThat(huge.compactness()).as("%s compactness", what).isGreaterThan(0.7)
                    .isGreaterThan(2 * large.compactness());
                // Less fragmented: far fewer islands per area, less land.
                assertThat(huge.islandsPer100k()).as("%s islands per 100k sq units", what)
                    .isLessThan(large.islandsPer100k() / 20);
                assertThat(huge.landShare()).as("%s land share", what).isBetween(0.04, 0.11)
                    .isLessThan(large.landShare() * 0.7);
                // Room to sail: most of the water far from any shore, wide open stretches.
                assertThat(large.openWater()).as("LARGE seed %d open water", seed).isLessThan(0.2);
                assertThat(huge.openWater()).as("%s open water", what).isGreaterThan(0.65);
                assertThat(huge.maxOpenRadius()).as("%s widest open water (radius)", what)
                    .isGreaterThan(size == LakeSize.GIGA ? 250 : 120);
            }
        }
    }

    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void aHandfulOfBigMainIslandsEachWithSmallSatellites(LakeSize size) {
        Archipelago.Spec spec = WorldMap.params(size).archipelago();
        for (long seed : SEEDS) {
            TerrainGenerator.Result terrain = TerrainGenerator.generate(seed, size.getWorldWidth(),
                size.getWorldHeight(), WorldMap.params(size));
            List<Archipelago.Main> mains = terrain.mains();
            assertThat(mains).as("%s seed %d main islands", size, seed)
                .hasSizeBetween(spec.minMain(), spec.maxMain());
            assertThat(shape(map(size, seed), size).bigIslands()).as("%s seed %d big islands", size, seed)
                .isEqualTo(mains.size());
            int[] islandOf = terrain.islandOf();
            TerrainGrid t = terrain.grid();
            for (Archipelago.Main main : mains) {
                int own = islandOf[nodeIndex(t, main.x(), main.y())];
                assertThat(own).as("%s seed %d: main island centre is land", size, seed).isNotNegative();
                // Small islands close by: a group, not a lone blob.
                java.util.Set<Integer> near = new java.util.HashSet<>();
                double reach = main.radius() * 2.6;
                for (int j = 0; j < t.rows(); j++) {
                    for (int i = 0; i < t.cols(); i++) {
                        int id = islandOf[j * t.cols() + i];
                        if (id >= 0 && id != own
                            && Math.hypot(i * t.cell() - main.x(), j * t.cell() - main.y()) < reach) {
                            near.add(id);
                        }
                    }
                }
                assertThat(near).as("%s seed %d: satellites of the island at (%s, %s)", size, seed, main.x(),
                    main.y()).isNotEmpty();
            }
            // ...and wide water between the main islands (coast to coast).
            WorldMap map = map(size, seed);
            for (int a = 0; a < mains.size(); a++) {
                for (int b = a + 1; b < mains.size(); b++) {
                    Archipelago.Main ma = mains.get(a);
                    Archipelago.Main mb = mains.get(b);
                    double gap = coastGap(outline(map, ma), outline(map, mb));
                    assertThat(gap).as("%s seed %d: water between main islands %d and %d", size, seed, a, b)
                        .isGreaterThan(Math.max(40, 0.3 * (ma.radius() + mb.radius())));
                }
            }
        }
    }

    /** The coastline polygon of a main island: the biggest one around its centre. */
    private static List<PointDto> outline(WorldMap map, Archipelago.Main main) {
        List<PointDto> best = null;
        double bestArea = 0;
        for (IslandDto island : map.islands()) {
            double a = area(island.points());
            if (a > bestArea && contains(island.points(), main.x(), main.y())) {
                best = island.points();
                bestArea = a;
            }
        }
        assertThat(best).as("outline of the main island at (%s, %s)", main.x(), main.y()).isNotNull();
        return best;
    }

    private static boolean contains(List<PointDto> poly, double x, double y) {
        boolean in = false;
        for (int i = 0, j = poly.size() - 1; i < poly.size(); j = i++) {
            PointDto a = poly.get(i);
            PointDto b = poly.get(j);
            if ((a.y() > y) != (b.y() > y) && x < (b.x() - a.x()) * (y - a.y()) / (b.y() - a.y()) + a.x()) {
                in = !in;
            }
        }
        return in;
    }

    private static double coastGap(List<PointDto> a, List<PointDto> b) {
        double best = Double.MAX_VALUE;
        for (PointDto p : a) {
            for (PointDto q : b) {
                best = Math.min(best, Math.hypot(p.x() - q.x(), p.y() - q.y()));
            }
        }
        return best;
    }

    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void allWaterIsReachableFromTheOpenLakeEdge(LakeSize size) {
        double margin = WorldMap.params(size).borderMargin();
        for (long seed : SEEDS) {
            TerrainGrid t = map(size, seed).terrain();
            int cols = t.cols();
            int rows = t.rows();
            boolean[] seen = new boolean[cols * rows];
            ArrayDeque<Integer> queue = new ArrayDeque<>();
            int water = 0;
            for (int j = 0; j < rows; j++) {
                for (int i = 0; i < cols; i++) {
                    double x = i * t.cell();
                    double y = j * t.cell();
                    boolean wet = t.heightNode(i, j) <= 0;
                    water += wet ? 1 : 0;
                    double edge = Math.min(Math.min(x, size.getWorldWidth() - x), Math.min(y, size.getWorldHeight() - y));
                    if (edge < margin * 0.5) {
                        assertThat(wet).as("%s seed %d: open water near the lake edge at (%s, %s)", size, seed, x, y)
                            .isTrue();
                    }
                    if (wet && (i == 0 || j == 0 || i == cols - 1 || j == rows - 1)) {
                        seen[j * cols + i] = true;
                        queue.add(j * cols + i);
                    }
                }
            }
            int reached = queue.size();
            while (!queue.isEmpty()) {
                int k = queue.poll();
                int i = k % cols;
                int j = k / cols;
                int[] next = {i > 0 ? k - 1 : -1, i < cols - 1 ? k + 1 : -1, j > 0 ? k - cols : -1,
                    j < rows - 1 ? k + cols : -1};
                for (int n : next) {
                    if (n >= 0 && !seen[n] && t.heightNode(n % cols, n / cols) <= 0) {
                        seen[n] = true;
                        reached++;
                        queue.add(n);
                    }
                }
            }
            assertThat(reached).as("%s seed %d: water reachable from the edge", size, seed).isEqualTo(water);
        }
    }

    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void harboursAllRoundTheBigIslandsLinkedByWaterways(LakeSize size) {
        for (long seed : SEEDS) {
            WorldMap map = map(size, seed);
            TerrainGrid t = map.terrain();
            List<PortDto> ports = map.dto().ports();
            assertThat(ports).as("%s seed %d harbours", size, seed)
                .hasSizeBetween(size == LakeSize.GIGA ? 18 : 7, 30);
            assertThat(ports.stream().map(PortDto::name).distinct().count()).as("unique names")
                .isEqualTo(ports.size());
            assertThat(map.dto().waterways()).as("%s seed %d waterways", size, seed)
                .hasSizeGreaterThanOrEqualTo(ports.size() - 2);
            // A harbour every so often: from no point of a big island's coast is the
            // nearest one farther than this.
            double limit = size == LakeSize.GIGA ? 260 : 160;
            TerrainGenerator.Result terrain = TerrainGenerator.generate(seed, size.getWorldWidth(),
                size.getWorldHeight(), WorldMap.params(size));
            for (Archipelago.Main main : terrain.mains()) {
                for (int a = 0; a < 72; a++) {
                    double ang = Math.PI * 2 * a / 72;
                    double r = 0;
                    while (r < main.radius() * 2 && t.isLand(main.x() + Math.cos(ang) * r, main.y() + Math.sin(ang) * r)) {
                        r += t.cell() * 0.5;
                    }
                    double cx = main.x() + Math.cos(ang) * r;
                    double cy = main.y() + Math.sin(ang) * r;
                    double nearest = ports.stream().mapToDouble(p -> Math.hypot(p.x() - cx, p.y() - cy)).min()
                        .orElseThrow();
                    assertThat(nearest).as("%s seed %d: harbour near the coast at (%s, %s)", size, seed, cx, cy)
                        .isLessThan(limit);
                }
            }
        }
    }

    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void oneLagoonPerMainIslandWhereItFits(LakeSize size) {
        int lagoons = 0;
        int mains = 0;
        for (long seed : SEEDS) {
            WorldMap map = map(size, seed);
            TerrainGrid t = map.terrain();
            int count = TerrainGenerator.generate(seed, size.getWorldWidth(), size.getWorldHeight(),
                WorldMap.params(size)).mains().size();
            mains += count;
            List<LagoonDto> list = map.dto().lagoons();
            lagoons += list.size();
            assertThat(list).hasSizeLessThanOrEqualTo(count);
            for (LagoonDto l : list) {
                assertThat(l.radius()).as("roomy for fast boards").isGreaterThan(size == LakeSize.GIGA ? 12 : 6);
                assertThat(t.keelSdfAt(l.x(), l.y())).as("%s keel clearance", l.name()).isNegative();
                assertThat(WorldMapTest.openToTheLake(t, l)).as("%s: boards can sail out", l.name()).isTrue();
                for (LagoonDto other : list) {
                    if (other != l) {
                        assertThat(Math.hypot(other.x() - l.x(), other.y() - l.y()))
                            .isGreaterThan(l.radius() + other.radius());
                    }
                }
            }
            assertThat(list.stream().map(LagoonDto::name).distinct().count()).isEqualTo(list.size());
        }
        assertThat(lagoons).as("%s lagoons on %d main islands", size, mains).isGreaterThanOrEqualTo(mains * 2 / 3);
    }

    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void generationIsFastDeterministicAndTheGridBounded(LakeSize size) {
        WorldMap.generate(11L, size); // warm-up (JIT)
        long start = System.nanoTime();
        WorldMap a = WorldMap.generate(42L, size);
        long ms = (System.nanoTime() - start) / 1_000_000;
        // Lake creation waits for this (outside the engine lock); ~0.2 s on a dev machine.
        assertThat(ms).as("%s generation time (ms)", size).isLessThan(1500);
        WorldMap b = WorldMap.generate(42L, size);
        assertThat(a.dto()).isEqualTo(b.dto());
        assertThat(a.islands()).isEqualTo(b.islands());
        assertThat(WorldMap.generate(43L, size).dto()).isNotEqualTo(a.dto());
        // Bounded terrain: at most ~600 nodes across, ~2.5 MB of floats per lake.
        TerrainGrid t = a.terrain();
        assertThat(t.cols()).isLessThanOrEqualTo(610);
        assertThat((long) t.cols() * t.rows()).isLessThan(210_000);
    }

    /** The geography goes to every client once per lake: islands + map, as the WebSocket handler sends it. */
    @Test
    void theGigaGeographyPayloadStaysUnderAMegabyte() throws Exception {
        ObjectMapper json = new ObjectMapper();
        for (long seed : SEEDS) {
            WorldMap map = map(LakeSize.GIGA, seed);
            String fragment = "\"islands\":" + json.writeValueAsString(map.islands()) + ",\"map\":"
                + json.writeValueAsString(map.dto());
            assertThat(fragment.length()).as("GIGA seed %d geography bytes", seed).isLessThan(600_000);
        }
    }

    /**
     * The coarse grids still put the coast the clients draw where the physics has
     * it: away from the lagoons' sand spits as close as on a LARGE lake (where the
     * polygon is off by up to ~0.3 units), at the spits within a quarter cell.
     */
    @ParameterizedTest
    @EnumSource(value = LakeSize.class, names = {"MEGA", "GIGA"})
    void theDrawnCoastIsWhereThePhysicsHasIt(LakeSize size) {
        for (long seed : SEEDS) {
            WorldMap map = map(size, seed);
            TerrainGrid t = map.terrain();
            for (IslandDto island : map.islands()) {
                for (PointDto p : island.points()) {
                    double off = Math.abs(t.sdfAt(p.x(), p.y()));
                    boolean spit = map.dto().lagoons().stream()
                        .anyMatch(l -> Math.hypot(l.x() - p.x(), l.y() - p.y()) < l.radius() * 1.6);
                    assertThat(off).as("%s seed %d coast point (%s, %s)", size, seed, p.x(), p.y())
                        .isLessThan(spit ? 0.27 * t.cell() : 0.35);
                }
            }
        }
    }

    // ---- helpers -------------------------------------------------------------------

    private static int nodeIndex(TerrainGrid t, double x, double y) {
        int i = (int) Math.round(x / t.cell());
        int j = (int) Math.round(y / t.cell());
        return j * t.cols() + i;
    }

    static double area(List<PointDto> p) {
        double s = 0;
        for (int k = 0; k < p.size(); k++) {
            PointDto a = p.get(k);
            PointDto b = p.get((k + 1) % p.size());
            s += a.x() * b.y() - b.x() * a.y();
        }
        return Math.abs(s) / 2;
    }

    static double perimeter(List<PointDto> p) {
        double s = 0;
        for (int k = 0; k < p.size(); k++) {
            PointDto a = p.get(k);
            PointDto b = p.get((k + 1) % p.size());
            s += Math.hypot(b.x() - a.x(), b.y() - a.y());
        }
        return s;
    }
}
