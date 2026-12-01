package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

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
}
