package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.AirfieldDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

/**
 * The aircraft's landing sites: a helipad and a grass field on flat land clear
 * of the towns, a hill launch looking down a slope, a seaplane slipway with
 * open water ahead - generated with the map and sent with it.
 */
class AirfieldsTest {

    private static final long[] SEEDS = {1L, 7L, 42L, 1234L};

    @Test
    void everyLakeGetsAHelipadAFieldAHillLaunchAndASlipway() {
        for (LakeSize size : List.of(LakeSize.MEDIUM, LakeSize.LARGE)) {
            for (long seed : SEEDS) {
                WorldMap map = WorldMap.generate(seed, size);
                Set<String> kinds = map.airfields().stream().map(Airfields.Site::kind).collect(Collectors.toSet());
                assertThat(kinds).as("%s seed %d: %s", size, seed, map.airfields())
                    .contains(Airfields.HELIPAD, Airfields.FIELD, Airfields.LAUNCH, Airfields.SEAPLANE);
                assertSitesValid(map, size);
            }
        }
    }

    @Test
    void theArchipelagosAndTheSmallLakeGetValidSitesToo() {
        for (LakeSize size : List.of(LakeSize.SMALL, LakeSize.MEGA)) {
            WorldMap map = WorldMap.generate(7L, size);
            assertThat(map.airfields()).as(size.name()).isNotEmpty();
            assertSitesValid(map, size);
        }
    }

    @Test
    void theSitesTravelWithTheMap() {
        WorldMap map = WorldMap.generate(7L, LakeSize.LARGE);
        List<AirfieldDto> dtos = map.dto().airfields();
        assertThat(dtos).hasSameSizeAs(map.airfields());
        for (int i = 0; i < dtos.size(); i++) {
            Airfields.Site s = map.airfields().get(i);
            AirfieldDto d = dtos.get(i);
            assertThat(d.kind()).isEqualTo(s.kind());
            assertThat(d.x()).isEqualTo(s.x());
            assertThat(d.y()).isEqualTo(s.y());
            assertThat(d.heading()).isEqualTo(s.heading());
            assertThat(d.size()).isEqualTo(s.size());
        }
        // Deterministic from the seed, like the harbours.
        assertThat(WorldMap.generate(7L, LakeSize.LARGE).airfields()).isEqualTo(map.airfields());
    }

    @Test
    void groundHeightFollowsTheClientsRelief() {
        WorldMap map = WorldMap.generate(7L, LakeSize.MEDIUM);
        TerrainGrid t = map.terrain();
        double peak = Airfields.peakMetres(t.cell());
        assertThat(peak).isEqualTo(13.0, org.assertj.core.data.Offset.offset(0.01)); // 2.6 scene units on MEDIUM
        assertThat(Airfields.peakMetres(LakeSize.GIGA.getWorldWidth() / 600)).isEqualTo(23.0,
            org.assertj.core.data.Offset.offset(0.01));
        double highest = 0;
        for (double y = 1; y < LakeSize.MEDIUM.getWorldHeight(); y += 0.5) {
            for (double x = 1; x < LakeSize.MEDIUM.getWorldWidth(); x += 0.5) {
                double g = Airfields.groundMetres(t, x, y);
                assertThat(g).isBetween(0.0, peak + 0.2);
                if (!t.isLand(x, y)) {
                    assertThat(g).isZero();
                }
                highest = Math.max(highest, g);
            }
        }
        assertThat(highest).as("hills").isGreaterThan(0.3 * peak);
    }

    private static void assertSitesValid(WorldMap map, LakeSize size) {
        TerrainGrid t = map.terrain();
        double w = size.getWorldWidth();
        double h = size.getWorldHeight();
        double peak = 0; // the highest ground this lake has
        for (double y = 0; y < h; y += t.cell()) {
            for (double x = 0; x < w; x += t.cell()) {
                peak = Math.max(peak, Airfields.groundMetres(t, x, y));
            }
        }
        for (Airfields.Site s : map.airfields()) {
            String what = size + " " + s;
            assertThat(s.x()).as(what).isBetween(1.0, w - 1);
            assertThat(s.y()).as(what).isBetween(1.0, h - 1);
            double rad = Math.toRadians(s.heading());
            switch (s.kind()) {
                case Airfields.HELIPAD, Airfields.FIELD -> {
                    assertThat(t.sdfAt(s.x(), s.y())).as(what + " inland").isLessThan(-0.9);
                    double lo = Double.MAX_VALUE;
                    double hi = 0;
                    for (int k = 0; k < 8; k++) {
                        double a = Math.PI * k / 4;
                        double g = Airfields.groundMetres(t, s.x() + Math.cos(a) * s.size(), s.y() + Math.sin(a) * s.size());
                        lo = Math.min(lo, g);
                        hi = Math.max(hi, g);
                    }
                    // A field is a flat meadow; a pad is levelled (raised on a plinth where the land gives no flat spot).
                    assertThat(hi - lo).as(what + " flat").isLessThan(Airfields.FIELD.equals(s.kind()) ? 1.7 : 6.0);
                    for (PortDto p : map.dto().ports()) {
                        assertThat(Math.hypot(p.landX() - s.x(), p.landY() - s.y())).as(what + " clear of " + p.name())
                            .isGreaterThan(2.8 + 0.6);
                    }
                }
                case Airfields.LAUNCH -> {
                    assertThat(t.isLand(s.x(), s.y())).as(what + " on land").isTrue();
                    double here = Airfields.groundMetres(t, s.x(), s.y());
                    double below = Airfields.groundMetres(t, s.x() + Math.cos(rad) * 6, s.y() + Math.sin(rad) * 6);
                    assertThat(here).as(what + " high").isGreaterThan(0.25 * peak);
                    assertThat(here - below).as(what + " a slope to fly off").isGreaterThan(0.6);
                }
                case Airfields.SEAPLANE -> {
                    assertThat(t.sdfAt(s.x(), s.y())).as(what + " afloat").isGreaterThan(0.5);
                    double run = t.distanceToLand(s.x(), s.y(), Math.cos(rad), Math.sin(rad), 40);
                    assertThat(run).as(what + " open water ahead").isGreaterThan(Math.min(8, 0.3 * h));
                    // The ramp comes down from land behind it.
                    double bx = s.x() - Math.cos(rad) * (s.size() + 1.0);
                    double by = s.y() - Math.sin(rad) * (s.size() + 1.0);
                    assertThat(t.isLand(bx, by)).as(what + " land behind").isTrue();
                }
                default -> throw new AssertionError("unknown kind " + what);
            }
        }
    }
}
