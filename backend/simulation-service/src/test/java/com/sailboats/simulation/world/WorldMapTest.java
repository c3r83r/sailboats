package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.LagoonDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.common.dto.WaterwayDto;
import com.sailboats.common.dto.WaterwayMarkDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.api.Test;

class WorldMapTest {

    @ParameterizedTest
    @EnumSource(LakeSize.class)
    void generatesPlausibleGeographyForEverySize(LakeSize size) {
        for (long seed = 1; seed <= 6; seed++) {
            WorldMap map = WorldMap.generate(seed * 7919L, size);
            TerrainGrid t = map.terrain();
            double w = size.getWorldWidth();
            double h = size.getWorldHeight();

            // Land fraction near the target and an open-water margin at the edge.
            int land = 0;
            int total = 0;
            for (double y = 0.5; y < h; y += h / 60) {
                for (double x = 0.5; x < w; x += w / 100) {
                    total++;
                    if (t.isLand(x, y)) {
                        land++;
                    }
                }
            }
            double fraction = (double) land / total;
            assertThat(fraction).as("land fraction seed %d", seed).isBetween(0.03, 0.25);
            assertThat(t.isLand(1.0, 1.0)).isFalse();
            assertThat(t.isLand(w - 1.0, h - 1.0)).isFalse();

            // SDF sign agrees with the terrain height away from the coastline.
            for (double y = 1; y < h; y += h / 30) {
                for (double x = 1; x < w; x += w / 50) {
                    double sdf = t.sdfAt(x, y);
                    if (Math.abs(sdf) > t.cell() * 1.5) {
                        assertThat(Math.signum(sdf)).isEqualTo(-Math.signum(t.heightAt(x, y)));
                    }
                }
            }

            // Ports: quay on reachable water near shore, town on land.
            for (PortDto port : map.dto().ports()) {
                assertThat(t.sdfAt(port.x(), port.y())).as(port.name()).isBetween(0.5, 2.5);
                assertThat(t.keelSdfAt(port.x(), port.y())).as("%s reachable by keel", port.name()).isGreaterThan(0.5);
                assertThat(t.isLand(port.landX(), port.landY())).as(port.name()).isTrue();
                assertThat(port.name()).isNotBlank();
            }

            // Waterways keep clear of land; marks float.
            for (WaterwayDto way : map.dto().waterways()) {
                assertThat(way.points()).hasSizeGreaterThanOrEqualTo(2);
                for (int k = 1; k < way.points().size() - 1; k++) {
                    PointDto p = way.points().get(k);
                    assertThat(t.sdfAt(p.x(), p.y())).as("%s point %d", way.id(), k)
                        .isGreaterThan(HarborPlanner.CHANNEL_CLEARANCE * 0.5);
                    assertThat(t.keelSdfAt(p.x(), p.y())).as("%s point %d clear of lagoons", way.id(), k)
                        .isGreaterThan(HarborPlanner.CHANNEL_CLEARANCE * 0.5);
                }
                for (WaterwayMarkDto mark : way.marks()) {
                    assertThat(t.sdfAt(mark.x(), mark.y())).isPositive();
                    assertThat(mark.side()).isIn("port", "starboard");
                }
            }

            // Coastline polygons are closed rings with real area.
            assertThat(map.islands()).allSatisfy(island -> assertThat(island.points()).hasSizeGreaterThanOrEqualTo(3));
            byte[] heights = Base64.getDecoder().decode(map.dto().grid().heights());
            assertThat(heights).hasSize(map.dto().grid().cols() * map.dto().grid().rows());
        }
    }

    /**
     * Polish inland buoyage: one direction per waterway (south to north, or east to west when it
     * runs mostly east-west), red cans ("starboard") on the right of it, green cones ("port") on
     * the left - along the whole channel, so the colours never swap sides halfway.
     */
    @Test
    void buoyageRunsOneWayPerWaterwayWithRedToStarboard() {
        int checked = 0;
        for (LakeSize size : LakeSize.values()) {
            for (long seed = 1; seed <= 6; seed++) {
                WorldMap map = WorldMap.generate(seed * 7919L, size);
                for (WaterwayDto way : map.dto().waterways()) {
                    List<PointDto> pts = way.points();
                    PointDto a = pts.get(0);
                    PointDto b = pts.get(pts.size() - 1);
                    double dx = b.x() - a.x();
                    double dy = b.y() - a.y();
                    // The rule itself: north is -y, west is -x.
                    int sign = Math.abs(dy) >= Math.abs(dx) ? (dy <= 0 ? 1 : -1) : (dx <= 0 ? 1 : -1);
                    double runX = dx * sign;
                    double runY = dy * sign;
                    if (Math.abs(runY) >= Math.abs(runX)) {
                        assertThat(runY).as("%s runs south to north", way.id()).isLessThanOrEqualTo(0);
                    } else {
                        assertThat(runX).as("%s runs east to west", way.id()).isLessThanOrEqualTo(0);
                    }
                    for (WaterwayMarkDto mark : way.marks()) {
                        double side = sideOfChannel(pts, mark.x(), mark.y()) * sign;
                        if (mark.side().equals("starboard")) {
                            assertThat(side).as("%s red can at (%s, %s) on the right", way.id(), mark.x(), mark.y())
                                .isPositive();
                        } else {
                            assertThat(side).as("%s green cone at (%s, %s) on the left", way.id(), mark.x(), mark.y())
                                .isNegative();
                        }
                        checked++;
                    }
                }
            }
        }
        assertThat(checked).as("marks checked").isGreaterThan(20);
    }

    /**
     * Which side of the polyline (in its listed order) a point lies on: + right, - left (y points
     * south, so "right" of a heading (tx, ty) is (-ty, tx)). Uses the nearest segment.
     */
    private static double sideOfChannel(List<PointDto> pts, double x, double y) {
        double best = Double.MAX_VALUE;
        double side = 0;
        for (int k = 1; k < pts.size(); k++) {
            PointDto p = pts.get(k - 1);
            PointDto q = pts.get(k);
            double sx = q.x() - p.x();
            double sy = q.y() - p.y();
            double len2 = sx * sx + sy * sy;
            if (len2 < 1e-12) {
                continue;
            }
            double f = Math.max(0, Math.min(1, ((x - p.x()) * sx + (y - p.y()) * sy) / len2));
            double nx = p.x() + sx * f;
            double ny = p.y() + sy * f;
            double d = Math.hypot(x - nx, y - ny);
            if (d < best) {
                best = d;
                side = (x - nx) * -sy + (y - ny) * sx;
            }
        }
        return side;
    }

    @Test
    void isDeterministicPerSeed() {
        WorldMap a = WorldMap.generate(42L, LakeSize.MEDIUM);
        WorldMap b = WorldMap.generate(42L, LakeSize.MEDIUM);
        assertThat(a.dto()).isEqualTo(b.dto());
        assertThat(a.islands()).isEqualTo(b.islands());
        assertThat(WorldMap.generate(43L, LakeSize.MEDIUM).dto()).isNotEqualTo(a.dto());
    }

    @Test
    void largeLakesGetHarboursAndChannels() {
        int ports = 0;
        int waterways = 0;
        for (long seed = 1; seed <= 5; seed++) {
            WorldMap map = WorldMap.generate(seed, LakeSize.LARGE);
            ports += map.dto().ports().size();
            waterways += map.dto().waterways().size();
        }
        assertThat(ports).as("ports over 5 large lakes").isGreaterThanOrEqualTo(10);
        assertThat(waterways).as("waterways over 5 large lakes").isGreaterThanOrEqualTo(5);
    }

    @Test
    void generationIsFastEnoughForLakeCreation() {
        long start = System.nanoTime();
        WorldMap.generate(99L, LakeSize.LARGE);
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertThat(ms).as("LARGE lake generation time (ms)").isLessThan(1500);
    }

    @Test
    void lagoonsAreShallowBoardSpotsThatKeelboatsCannotEnter() {
        int lagoons = 0;
        for (LakeSize size : LakeSize.values()) {
            for (long seed = 1; seed <= 6; seed++) {
                WorldMap map = WorldMap.generate(seed * 7919L, size);
                TerrainGrid t = map.terrain();
                for (LagoonDto l : map.dto().lagoons()) {
                    assertThat(l.name()).isNotBlank();
                    assertThat(l.radius()).isPositive();
                    // Knee-deep water: a rider stands, a keel grounds.
                    assertThat(t.sdfAt(l.x(), l.y())).as("%s is water", l.name()).isPositive();
                    assertThat(t.heightAt(l.x(), l.y())).as("%s depth", l.name()).isBetween(-0.08, 0.0);
                    assertThat(t.keelSdfAt(l.x(), l.y())).as("%s keel clearance", l.name()).isNegative();
                    assertThat(t.inShoal(l.x(), l.y())).isTrue();
                    assertThat(openToTheLake(t, l)).as("%s: boards can always sail out", l.name()).isTrue();
                }
                assertThat(map.lagoons()).hasSameSizeAs(map.dto().lagoons());
                if (size.isArchipelago()) {
                    continue; // one per main island there: see ArchipelagoMapTest
                }
                lagoons += map.dto().lagoons().size();
                assertThat(map.dto().lagoons()).as("one big lagoon per lake").hasSizeLessThanOrEqualTo(1);
                for (LagoonDto l : map.dto().lagoons()) {
                    assertThat(l.radius()).as("roomy for fast boards").isGreaterThanOrEqualTo(
                        0.5 * 3.2 * Math.pow(size.getWorldWidth() / 28.0, 0.7) - 0.01);
                }
            }
        }
        assertThat(lagoons).as("SMALL..LARGE lakes with a lagoon (of 18)").isGreaterThanOrEqualTo(12);
    }

    /**
     * SMALL, MEDIUM and LARGE generate exactly as before the archipelago lakes
     * were added: fingerprints (SHA-256 of the client DTOs and the coastline
     * polygons) of maps generated with the previous generator. Identical on
     * JDK 21 and 25. Only change these on purpose: a different value means
     * every existing seed now builds a different lake.
     */
    @Test
    void theClassicSizesGenerateExactlyAsBefore() throws Exception {
        String[][] expected = {
            {"SMALL", "1", "2d0df56bd9cd032e"}, {"SMALL", "42", "891a1c25e4466293"},
            {"SMALL", "209458", "28b8db7778383f48"},
            {"MEDIUM", "1", "c484830bc77535b0"}, {"MEDIUM", "42", "09f125d408e9f659"},
            {"MEDIUM", "209458", "41cf64a2487b11d0"},
            {"LARGE", "1", "467086b3e064c813"}, {"LARGE", "42", "8b1e6f02fbda74f5"},
            {"LARGE", "209458", "8a4e422ee27b959f"},
        };
        for (String[] e : expected) {
            WorldMap map = WorldMap.generate(Long.parseLong(e[1]), LakeSize.valueOf(e[0]));
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            // The geography as it was: the aircraft's landing sites (the last component) came later.
            String dto = map.dto().toString();
            dto = dto.substring(0, dto.lastIndexOf(", airfields=")) + "]";
            md.update(dto.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            md.update((byte) '|');
            md.update(map.islands().toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            assertThat(java.util.HexFormat.of().formatHex(md.digest()).substring(0, 16))
                .as("%s seed %s", e[0], e[1]).isEqualTo(e[2]);
        }
    }

    /** A channel of at least 3 cells of water from the lagoon centre to the lake edge. */
    static boolean openToTheLake(TerrainGrid t, LagoonDto l) {
        float[] h = new float[t.cols() * t.rows()];
        for (int j = 0; j < t.rows(); j++) {
            for (int i = 0; i < t.cols(); i++) {
                h[j * t.cols() + i] = t.heightNode(i, j);
            }
        }
        int ci = (int) Math.round(l.x() / t.cell());
        int cj = (int) Math.round(l.y() / t.cell());
        return TerrainGenerator.reachableFromEdge(h, t.cols(), t.rows(), cj * t.cols() + ci, true);
    }

    @ParameterizedTest
    @EnumSource(LakeSize.class)
    void reliefIsGentleWithLowFlatCoasts(LakeSize size) {
        for (long seed = 1; seed <= 4; seed++) {
            TerrainGrid t = WorldMap.generate(seed * 104729L, size).terrain();
            double maxHeight = 0;
            double coastSum = 0;
            int coastCount = 0;
            double beach = 0.5 * Math.sqrt(size.getWorldWidth() / 28.0);
            for (int j = 0; j < t.rows(); j++) {
                for (int i = 0; i < t.cols(); i++) {
                    double hgt = t.heightNode(i, j);
                    if (hgt <= 0) {
                        continue;
                    }
                    maxHeight = Math.max(maxHeight, hgt);
                    if (-t.sdfNode(i, j) < beach) {
                        coastSum += hgt;
                        coastCount++;
                    }
                }
            }
            assertThat(maxHeight).as("highest hill").isLessThanOrEqualTo(0.75);
            assertThat(coastCount).isPositive();
            assertThat(coastSum / coastCount).as("mean height along the shore").isLessThan(0.06);
        }
    }
}
