package com.sailboats.simulation.world;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.SurfSpotDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Surf spots: generated with the map, in open water away from the harbours, deterministic from the seed. */
class SurfSpotsTest {

    @Test
    void everyLakeGetsAtLeastOneSurfSpotInOpenWaterAndTheDtoCarriesThem() {
        for (LakeSize size : new LakeSize[] {LakeSize.MEDIUM, LakeSize.LARGE}) {
            for (long seed : new long[] {1, 7, 42}) {
                WorldMap map = WorldMap.generate(seed, size);
                List<SurfSpotDto> spots = map.dto().surfSpots();
                assertThat(spots).as(size + " seed " + seed).isNotEmpty();
                assertThat(spots).hasSizeLessThanOrEqualTo(3);
                assertThat(map.surfSpots()).hasSameSizeAs(spots);
                for (SurfSpotDto s : spots) {
                    assertThat(map.terrain().sdfAt(s.x(), s.y())).isGreaterThan(s.radius());
                    assertThat(s.kind()).isIn("reef", "point", "beach");
                    assertThat(s.name()).isNotBlank();
                }
            }
        }
    }

    @Test
    void theSpotsAreTheSameForTheSameSeed() {
        assertThat(WorldMap.generate(5, LakeSize.LARGE).dto().surfSpots())
            .isEqualTo(WorldMap.generate(5, LakeSize.LARGE).dto().surfSpots());
    }
}
