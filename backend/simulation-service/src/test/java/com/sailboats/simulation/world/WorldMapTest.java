package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.LagoonDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.common.dto.WaterwayDto;
import com.sailboats.common.dto.WaterwayMarkDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.Base64;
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
                    lagoons++;
                    assertThat(l.name()).isNotBlank();
                    assertThat(l.radius()).isPositive();
                    // Knee-deep water: a rider stands, a keel grounds.
                    assertThat(t.sdfAt(l.x(), l.y())).as("%s is water", l.name()).isPositive();
                    assertThat(t.heightAt(l.x(), l.y())).as("%s depth", l.name()).isBetween(-0.08, 0.0);
                    assertThat(t.keelSdfAt(l.x(), l.y())).as("%s keel clearance", l.name()).isNegative();
                    assertThat(t.inShoal(l.x(), l.y())).isTrue();
                }
                assertThat(map.lagoons()).hasSameSizeAs(map.dto().lagoons());
                assertThat(map.dto().lagoons()).as("one big lagoon per lake").hasSizeLessThanOrEqualTo(1);
                for (LagoonDto l : map.dto().lagoons()) {
                    assertThat(l.radius()).as("roomy for fast boards").isGreaterThanOrEqualTo(
                        0.5 * 3.2 * Math.pow(size.getWorldWidth() / 28.0, 0.7) - 0.01);
                    assertThat(openToTheLake(t, l)).as("%s: boards can always sail out", l.name()).isTrue();
                }
            }
        }
        assertThat(lagoons).as("lakes with a lagoon (of 18)").isGreaterThanOrEqualTo(12);
    }

    /** A channel of at least 3 cells of water from the lagoon centre to the lake edge. */
    private static boolean openToTheLake(TerrainGrid t, LagoonDto l) {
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
