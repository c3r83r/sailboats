package com.sailboats.simulation.weather;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.CloudCellDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.service.LakeWorld;
import java.util.List;
import org.assertj.core.data.Offset;
import org.junit.jupiter.api.Test;

class LocalWeatherTest {

    static LakeWeatherDto weather(long now, String regime, double knots, double gustiness,
                                  List<CloudCellDto> clouds, List<LightningDto> lightning) {
        WeatherStateDto state = new WeatherStateDto(10, 12, regime, 90, knots, knots * (1 + gustiness), 1000, -1,
            15, 0.5, 0, 0, 30, 0.5, 3, new CloudLayersDto(0, 0, 0), clouds, List.of());
        return new LakeWeatherDto("lake", now, 77L, state, null, lightning);
    }

    @Test
    void fallsBackToFairWeatherWithoutAFeed() {
        LocalWeather w = new LocalWeather(45, 28);
        w.beginTick(1_000_000, null);
        LocalWeather.WindSample s = w.windAt(10, 5);
        assertThat(s.knots()).isBetween(LocalWeather.FALLBACK_KNOTS * 0.45, LocalWeather.FALLBACK_KNOTS * 1.5);
        assertThat(s.dirDeg()).isCloseTo(45, org.assertj.core.data.Offset.offset(0.5));
        assertThat(w.feed()).isNull();
    }

    @Test
    void staleFeedIsIgnored() {
        LocalWeather w = new LocalWeather(45, 28);
        long now = 2_000_000;
        w.beginTick(now, weather(now - LocalWeather.STALE_AFTER_MS - 1, "gale", 13, 0.5, List.of(), List.of()));
        assertThat(w.feed()).isNull();
    }

    @Test
    void stormCellPushesWindOutward() {
        LocalWeather w = new LocalWeather(90, 28);
        long now = 3_000_000;
        CloudCellDto cb = new CloudCellDto("c1", "cumulonimbus", 14, 8, 4, 6, 30, 0, 0, 1, 1);
        w.beginTick(now, weather(now, "thunderstorm", 9, 0.0, List.of(cb), List.of()));
        // Wind blows toward +y (90 deg). Downwind of the cell the outflow adds to
        // it, upwind it opposes it.
        double downwind = w.windAt(14, 8 + 4).knots();
        double upwind = w.windAt(14, 8 - 4).knots();
        assertThat(downwind).isGreaterThan(upwind + 6);
        // Sideways, the outflow turns the wind away from the cell.
        double east = w.windAt(14 + 4, 8).dirDeg();
        assertThat(east).isLessThan(90);
    }

    /** x-component (toward +x) of a wind sample. */
    private static double u(LocalWeather.WindSample s) {
        return Math.cos(Math.toRadians(s.dirDeg())) * s.knots();
    }

    private static CloudCellDto cb(double life) {
        // r = 4 at (40, 40), drifting east (+x).
        return new CloudCellDto("cb", "cumulonimbus", 40, 40, 4, 6, 30, 0.2, 0, life, life);
    }

    @Test
    void approachingCumulonimbusDrawsTheWindTowardIt() {
        // Podręcznik s. 138: ahead of a big Cb the wind blows toward the cloud.
        LocalWeather w = new LocalWeather(90, 84);
        long now = 6_000_000;
        w.beginTick(now, weather(now, "thunderstorm", 4, 0.0, List.of(cb(1)), List.of()));
        assertThat(w.phaseOf("cb")).isEqualTo(LocalWeather.Phase.MATURE);
        // Ambient wind blows toward +y; 2.5 radii ahead of the cell it gains a
        // component back toward the cell (-x) ...
        assertThat(u(w.windAt(40 + 2.5 * 4, 40))).isLessThan(-1.5);
        // ... but not behind it, nor far ahead.
        assertThat(w.windAt(40 - 2.5 * 4, 40).dirDeg()).isCloseTo(90, Offset.offset(0.5));
        assertThat(w.windAt(40 + 4.5 * 4, 40).dirDeg()).isCloseTo(90, Offset.offset(0.5));
        // Closer in, the gust front blows out of the cell, hardest ahead of it.
        double outAhead = u(w.windAt(40 + 1.2 * 4, 40));
        double outBehind = u(w.windAt(40 - 1.2 * 4, 40));
        assertThat(outAhead).isGreaterThan(3);
        assertThat(outBehind).isLessThan(0);
        assertThat(outAhead).isGreaterThan(-outBehind * 1.5);
    }

    @Test
    void growingCumulonimbusOnlyDrawsAirIn() {
        LocalWeather w = new LocalWeather(90, 84);
        long now = 7_000_000;
        w.beginTick(now, weather(now, "showers", 4, 0.0, List.of(cb(0.5)), List.of()));
        w.beginTick(now + 1000, weather(now + 1000, "showers", 4, 0.0, List.of(cb(0.6)), List.of()));
        assertThat(w.phaseOf("cb")).isEqualTo(LocalWeather.Phase.GROWING);
        // No gust front yet: under the edge of the cell the wind is the ambient one.
        LocalWeather.WindSample under = w.windAt(40, 40 + 4);
        assertThat(under.knots()).isCloseTo(4, Offset.offset(0.01));
        assertThat(under.dirDeg()).isCloseTo(90, Offset.offset(0.5));
        // The updraft already pulls air in ahead of it.
        assertThat(u(w.windAt(40 + 2.5 * 4, 40))).isLessThan(-0.5);
    }

    @Test
    void dissipatingCumulonimbusOnlyBlowsOut() {
        LocalWeather w = new LocalWeather(90, 84);
        long now = 8_000_000;
        w.beginTick(now, weather(now, "showers", 4, 0.0, List.of(cb(1)), List.of()));
        w.beginTick(now + 1000, weather(now + 1000, "showers", 4, 0.0, List.of(cb(0.8)), List.of()));
        assertThat(w.phaseOf("cb")).isEqualTo(LocalWeather.Phase.DECAYING);
        assertThat(w.windAt(40 + 2.5 * 4, 40).dirDeg()).isCloseTo(90, Offset.offset(0.5));
        assertThat(u(w.windAt(40 + 1.2 * 4, 40))).isGreaterThan(2);
    }

    @Test
    void lightningIsReportedOnce() {
        LocalWeather w = new LocalWeather(90, 28);
        LightningDto strike = new LightningDto("lt-1", 5, 5, 1);
        long now = 4_000_000;
        assertThat(w.beginTick(now, weather(now, "thunderstorm", 9, 0.3, List.of(), List.of(strike)))).hasSize(1);
        assertThat(w.beginTick(now + 50, weather(now, "thunderstorm", 9, 0.3, List.of(), List.of(strike)))).isEmpty();
    }

    @Test
    void botsReefInAGaleInsteadOfCapsizing() {
        LakeWorld world = new LakeWorld("lake", "Sztorm", LakeSize.MEDIUM, 1234L, 90.0, true);
        world.addBoat("user-1", "Ala");
        long now = 5_000_000;
        boolean anyCapsized = false;
        for (int t = 0; t < 600; t++) { // 30 s of game
            long tick = now + t * 50L;
            var snap = world.tick(tick, weather(tick, "gale", 13, 0.5, List.of(), List.of()));
            anyCapsized |= snap.boats().stream().anyMatch(b -> b.bot() && b.capsized());
        }
        assertThat(anyCapsized).as("a bot capsized in a gale").isFalse();
    }
}
