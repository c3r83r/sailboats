package com.sailboats.weather.model;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.ForecastDto;
import com.sailboats.common.dto.ForecastEntryDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class WeatherModelTest {

    private static final long T0 = 1_700_000_000_000L;

    private static LakeWeatherRequest lake(long seed) {
        return new LakeWeatherRequest("lake-" + seed, seed, 84, 47.25, 90, T0, null);
    }

    /** Real millis at which the game clock shows {@code minutes}. */
    private static long at(double minutes) {
        return T0 + (long) (minutes * 60 / WeatherModel.TIME_SCALE * 1000);
    }

    @Test
    void aModelRebuiltMidLifeStartsWithASettledBarometer() {
        // weather-service restarted: the lake was created hours ago (real time).
        for (long seed = 1; seed <= 8; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            for (int s = 0; s < 120; s++) {
                model.update(at(600) + s * 1000L); // two real minutes after the restart
                assertThat(Math.abs(model.latest().state().pressureTrend()))
                    .as("seed %d after %d s", seed, s).isLessThan(150.0); // the restart sweep was ~450
            }
        }
    }

    @Test
    void timelineIsDeterministicPerSeed() {
        WeatherModel a = new WeatherModel(lake(5));
        WeatherModel b = new WeatherModel(lake(5));
        assertThat(a.timeline().segments()).isEqualTo(b.timeline().segments());
        assertThat(new WeatherModel(lake(6)).timeline().segments()).isNotEqualTo(a.timeline().segments());
    }

    @Test
    void producesAPlausibleState() {
        WeatherModel model = new WeatherModel(lake(11));
        model.update(at(1));
        LakeWeatherDto dto = model.latest();
        assertThat(dto.state().windKnots()).isBetween(0.5, 20.0);
        assertThat(dto.state().gustKnots()).isGreaterThanOrEqualTo(dto.state().windKnots());
        assertThat(dto.state().pressure()).isBetween(980.0, 1030.0);
        assertThat(dto.state().timeOfDay()).isBetween(9.0, 14.5);
        assertThat(dto.forecast().entries()).hasSize(WeatherModel.FORECAST_BLOCKS);
    }

    @Test
    void forecastsGetWorseWithLeadTime() {
        int blocks = WeatherModel.FORECAST_BLOCKS;
        int[] hits = new int[blocks];
        int runs = 300;
        for (long seed = 1; seed <= runs; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            double gm = 0;
            ForecastDto forecast = model.issueForecast(gm);
            for (int b = 0; b < blocks; b++) {
                ForecastEntryDto e = forecast.entries().get(b);
                String truth = WeatherModel.name(model.timeline().at((e.fromMinutes() + e.toMinutes()) / 2).regime());
                if (truth.equals(e.regime())) {
                    hits[b]++;
                }
            }
        }
        double first = hits[0] / (double) runs;
        double last = hits[blocks - 1] / (double) runs;
        assertThat(first).as("short-range accuracy").isGreaterThan(0.8);
        assertThat(last).as("long-range accuracy").isLessThan(first);
        // Long range is still better than a random guess among 8 regimes.
        assertThat(last).isGreaterThan(0.25);
    }

    @Test
    void thunderstormsBringCumulonimbusAndLightning() {
        for (long seed = 1; seed < 400; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            double stormStart = -1;
            for (var seg : model.timeline().segments()) {
                if (seg.regime() == Regime.THUNDERSTORM && seg.start() < 240) {
                    stormStart = seg.start();
                    break;
                }
            }
            if (stormStart < 0) {
                continue;
            }
            Set<String> strikes = new HashSet<>();
            boolean sawCb = false;
            // Step through the storm once per real second.
            for (double gm = stormStart - 5; gm < stormStart + 30; gm += WeatherModel.TIME_SCALE / 60.0) {
                model.update(at(gm));
                List<LightningDto> l = model.latest().lightning();
                l.forEach(s -> strikes.add(s.id()));
                sawCb |= model.cellCount(WeatherModel.CellType.CUMULONIMBUS) > 0;
            }
            assertThat(sawCb).as("cumulonimbus during storm (seed %d)", seed).isTrue();
            assertThat(strikes).as("lightning during storm (seed %d)", seed).isNotEmpty();
            assertThat(model.latest().state().warnings()).isNotNull();
            return;
        }
        throw new AssertionError("no thunderstorm found in 400 seeds");
    }

    @Test
    void barometerFallsBeforeAGale() {
        int falling = 0;
        int cases = 0;
        for (long seed = 1; seed < 300 && cases < 20; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            double galeStart = -1;
            for (var seg : model.timeline().segments()) {
                if (seg.regime() == Regime.GALE && seg.start() > 60 && seg.start() < 300) {
                    galeStart = seg.start();
                    break;
                }
            }
            if (galeStart < 0) {
                continue;
            }
            cases++;
            // Run the model up to 10 game minutes before the gale.
            for (double gm = galeStart - 70; gm <= galeStart - 10; gm += 1) {
                model.update(at(gm));
            }
            if (model.latest().state().pressureTrend() < 0) {
                falling++;
            }
        }
        assertThat(cases).isGreaterThan(5);
        assertThat(falling / (double) cases).as("pressure falling ahead of a gale").isGreaterThan(0.7);
    }

    private static LakeWeatherRequest lake(long seed, WeatherSettingsDto settings) {
        return new LakeWeatherRequest("lake-" + seed, seed, 84, 47.25, 90, T0, settings);
    }

    @Test
    void fixedWeatherNeverChanges() {
        for (String regime : WeatherSettingsDto.REGIMES) {
            WeatherModel model = new WeatherModel(lake(3, new WeatherSettingsDto("fixed", regime, null)));
            model.timeline().extendTo(24 * 60);
            assertThat(model.timeline().segments()).hasSize(1);
            assertThat(WeatherModel.name(model.timeline().at(10 * 60).regime())).isEqualTo(regime);
            model.update(at(30));
            assertThat(model.latest().state().regime()).isEqualTo(regime);
            assertThat(model.latest().forecast().entries())
                .allSatisfy(e -> assertThat(e.regime()).isEqualTo(regime));
        }
    }

    @Test
    void paceControlsHowOftenTheWeatherChanges() {
        double slow = 0;
        double veryDynamic = 0;
        for (long seed = 1; seed <= 50; seed++) {
            slow += changesInADay(new WeatherSettingsDto("dynamic", null, "slow"), seed);
            veryDynamic += changesInADay(new WeatherSettingsDto("dynamic", null, "very_dynamic"), seed);
        }
        assertThat(veryDynamic).isGreaterThan(slow * 2.5);
    }

    @Test
    void unknownSettingsFallBackToDynamic() {
        WeatherSettingsDto s = WeatherSettingsDto.normalize(new WeatherSettingsDto("chaos", "tornado", "warp"));
        assertThat(s).isEqualTo(WeatherSettingsDto.DEFAULT);
        assertThat(WeatherSettingsDto.normalize(new WeatherSettingsDto("FIXED", "Tornado", null)).regime())
            .isEqualTo("fair");
    }

    private static int changesInADay(WeatherSettingsDto settings, long seed) {
        WeatherModel model = new WeatherModel(lake(seed, settings));
        model.timeline().extendTo(24 * 60);
        return (int) model.timeline().segments().stream().filter(seg -> seg.start() < 24 * 60).count() - 1;
    }
}
