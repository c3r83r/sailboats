package com.sailboats.weather.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.LakeWeatherRequest;
import java.util.List;
import org.junit.jupiter.api.Test;

class LakeWeatherRegistryTest {

    private static LakeWeatherRequest lake(String id) {
        return new LakeWeatherRequest(id, 42, 28, 15.75, 90, System.currentTimeMillis(), null);
    }

    @Test
    void leaseCreatesLakesAndReturnsTheirWeather() {
        LakeWeatherRegistry registry = new LakeWeatherRegistry(60_000);
        var out = registry.lease(List.of(lake("a"), lake("b")));
        assertThat(out).extracting(dto -> dto.lakeId()).containsExactlyInAnyOrder("a", "b");
        assertThat(registry.current("a")).isPresent();
    }

    @Test
    void lakesThatAreNoLongerReportedExpire() {
        LakeWeatherRegistry registry = new LakeWeatherRegistry(1000);
        registry.lease(List.of(lake("a")));
        registry.tick(System.currentTimeMillis() + 5000);
        assertThat(registry.size()).isZero();
    }

    @Test
    void megaAndGigaLakesGetWeatherToo() {
        LakeWeatherRegistry registry = new LakeWeatherRegistry(60_000);
        long now = System.currentTimeMillis();
        var out = registry.lease(List.of(
            new LakeWeatherRequest("mega", 1, 840, 472.5, 90, now, null),
            new LakeWeatherRequest("giga", 2, 2520, 1417.5, 90, now, null),
            new LakeWeatherRequest("too-big", 3, 9000, 5000, 90, now, null)));
        assertThat(out).extracting(dto -> dto.lakeId()).containsExactlyInAnyOrder("mega", "giga");
    }

    @Test
    void invalidRequestsAreIgnored() {
        LakeWeatherRegistry registry = new LakeWeatherRegistry(60_000);
        var bad = new LakeWeatherRequest("", 1, -5, 10, Double.NaN, 0, null);
        assertThat(registry.lease(List.of(bad))).isEmpty();
        assertThat(registry.size()).isZero();
    }
}
