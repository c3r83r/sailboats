package com.sailboats.weather.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.data.Offset.offset;

import com.sailboats.common.dto.ForecastDto;
import com.sailboats.common.dto.ForecastEntryDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import java.util.Arrays;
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
    void wavesFollowTheBeaufortScale() {
        // Probable heights of a well-developed sea (Met Office), in knots as the players see them.
        assertThat(WeatherModel.beaufortWave(0)).isZero();
        assertThat(WeatherModel.beaufortWave(9)).isCloseTo(0.6, offset(1e-9)); // force 3
        assertThat(WeatherModel.beaufortWave(19)).isCloseTo(2.0, offset(1e-9)); // force 5
        assertThat(WeatherModel.beaufortWave(37)).isCloseTo(5.5, offset(1e-9)); // force 8, gale
        assertThat(WeatherModel.beaufortWave(40)).isBetween(5.5, 7.0); // 40 kn: big waves
        assertThat(WeatherModel.beaufortWave(52)).isCloseTo(9.0, offset(1e-9)); // force 10, storm
        assertThat(WeatherModel.beaufortWave(90)).isCloseTo(14.0, offset(1e-9)); // hurricane: no further
        // Rising with the wind all the way.
        for (double kn = 1; kn < 70; kn += 1) {
            assertThat(WeatherModel.beaufortWave(kn + 1)).isGreaterThan(WeatherModel.beaufortWave(kn));
        }
    }

    @Test
    void aGaleRaisesAHighSeaAndACalmLeavesItFlat() {
        // Gale (14.5 game knots ~ 36 kn) on one lake, calm on another: run until the sea has built up.
        double gale = 0;
        double calm = Double.MAX_VALUE;
        for (long seed = 1; seed <= 60; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            for (int m = 0; m <= 240; m += 2) {
                model.update(at(m));
                var s = model.latest().state();
                if ("gale".equals(s.regime()) && m > 60) {
                    gale = Math.max(gale, s.waveHeight());
                }
                if ("calm".equals(s.regime()) && m > 60) {
                    calm = Math.min(calm, s.waveHeight());
                }
            }
        }
        assertThat(gale).as("a gale's sea, m").isGreaterThan(4.0);
        assertThat(calm).as("a calm's sea, m").isLessThan(0.6);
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
        // Long range is still better than a random guess among the regimes.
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

    /** HUD tendency thresholds in game hPa/h, mirrored from {@code weather-format.ts}. */
    private static final double HUD_FALL = -5;
    private static final double HUD_FAST_FALL = -12;

    @Test
    void barometerFallsBeforeAGale() {
        int falling = 0;
        int fastFalling = 0;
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
            if (model.latest().state().pressureTrend() <= HUD_FAST_FALL) {
                fastFalling++;
            }
        }
        assertThat(cases).isGreaterThan(5);
        assertThat(falling / (double) cases).as("pressure falling ahead of a gale").isGreaterThan(0.7);
        assertThat(fastFalling / (double) cases).as("HUD shows a fast fall ahead of a gale").isGreaterThan(0.7);
    }

    @Test
    void aFastFallingBarometerIsRareAndHeraldsRoughWeather() {
        // The model's fronts sweep 10-30 hPa within minutes of game time, so the
        // HUD categories are game-scaled; a "fast fall" must still mean trouble.
        int samples = 0;
        int falls = 0;
        int fastFalls = 0;
        int rough = 0;
        for (long seed = 1; seed <= 20; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            for (double gm = 0; gm < 12 * 60; gm += 1) {
                model.update(at(gm));
                if (gm < 60) {
                    continue;
                }
                double trend = model.latest().state().pressureTrend();
                samples++;
                falls += trend <= HUD_FALL ? 1 : 0;
                if (trend <= HUD_FAST_FALL) {
                    fastFalls++;
                    boolean trouble = false;
                    for (double ahead = 0; ahead <= 60; ahead += 5) {
                        Regime r = model.timeline().at(gm + ahead).regime();
                        trouble |= r == Regime.SHOWERS || r == Regime.THUNDERSTORM || r == Regime.GALE
                            || r == Regime.HURRICANE;
                    }
                    rough += trouble ? 1 : 0;
                }
            }
        }
        assertThat(fastFalls / (double) samples).as("share of time with a fast fall").isBetween(0.01, 0.12);
        assertThat(falls / (double) samples).as("share of time with any fall").isLessThan(0.4);
        assertThat(rough / (double) fastFalls).as("fast falls followed by showers, storm or gale").isGreaterThan(0.8);
    }

    @Test
    void warmFrontRainsSteadilyWhileShowersComeFromCells() {
        WeatherModel overcast = new WeatherModel(lake(4, new WeatherSettingsDto("fixed", "overcast", null)));
        WeatherModel showers = new WeatherModel(lake(4, new WeatherSettingsDto("fixed", "showers", null)));
        for (double gm = 0; gm <= 30; gm += 1) {
            overcast.update(at(gm));
            showers.update(at(gm));
        }
        // Nimbostratus: lake-wide rain, no convective towers.
        assertThat(overcast.latest().state().rain()).isGreaterThanOrEqualTo(0.3);
        assertThat(overcast.cellCount(WeatherModel.CellType.CONGESTUS)).isZero();
        assertThat(overcast.cellCount(WeatherModel.CellType.CUMULONIMBUS)).isZero();
        assertThat(overcast.latest().forecast().entries())
            .allSatisfy(e -> assertThat(e.precipProbability()).isGreaterThanOrEqualTo(0.9));
        // Showers fall from congestus and cumulonimbus.
        assertThat(showers.cellCount(WeatherModel.CellType.CONGESTUS)
            + showers.cellCount(WeatherModel.CellType.CUMULONIMBUS)).isPositive();
    }

    @Test
    void stateAndForecastFollowTheThermalCycle() {
        int checked = 0;
        for (long seed = 1; seed <= 200 && checked < 5; seed++) {
            WeatherModel model = new WeatherModel(lake(seed));
            WeatherTimeline t = model.timeline();
            t.extendTo(30 * 60);
            // A calm or fair night, well inside its segment.
            WeatherTimeline.Segment night = t.segments().stream()
                .filter(seg -> seg.regime() == Regime.CALM || seg.regime() == Regime.FAIR)
                .filter(seg -> seg.start() >= 60 && seg.end() - seg.start() >= 60)
                .filter(seg -> {
                    double hour = t.hourAt((seg.start() + seg.end()) / 2);
                    return hour >= 21 || hour < 6;
                })
                .findFirst().orElse(null);
            if (night == null) {
                continue;
            }
            double mid = (night.start() + night.end()) / 2;
            double nominal = night.regime().windKnots * night.strength();
            double planned = t.at(mid).windKnots();
            model.update(at(mid));
            assertThat(model.latest().state().windKnots()).as("seed %d %s", seed, night.regime())
                .isCloseTo(planned, offset(0.02))
                .isLessThan(nominal * 0.8); // night floor 75% of the regime wind
            ForecastEntryDto block = model.latest().forecast().entries().get(0);
            assertThat(block.windKnots()).as("forecast, seed %d", seed).isLessThan(nominal * 0.8);
            checked++;
        }
        assertThat(checked).isGreaterThanOrEqualTo(3);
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
        // Dynamic weather keeps a known starting regime, and only a known one.
        assertThat(WeatherSettingsDto.normalize(new WeatherSettingsDto("dynamic", " Hurricane", "slow")))
            .isEqualTo(new WeatherSettingsDto("dynamic", "hurricane", "slow"));
        assertThat(WeatherSettingsDto.normalize(new WeatherSettingsDto("dynamic", "tornado", null)))
            .isEqualTo(WeatherSettingsDto.DEFAULT);
    }

    @Test
    void aHurricaneBlowsAtHurricaneForceAndRaisesAHugeSea() {
        WeatherModel hurricane = new WeatherModel(lake(5, new WeatherSettingsDto("fixed", "hurricane", null)));
        WeatherModel gale = new WeatherModel(lake(5, new WeatherSettingsDto("fixed", "gale", null)));
        for (double gm = 0; gm <= 60; gm += 1) {
            hurricane.update(at(gm));
            gale.update(at(gm));
        }
        var s = hurricane.latest().state();
        assertThat(s.regime()).isEqualTo("hurricane");
        // Force 12 on the HUD (64 kn and more), gusting higher still.
        assertThat(s.windKnots() * WeatherModel.DISPLAY_KNOTS).as("wind, kn").isGreaterThanOrEqualTo(64.0);
        assertThat(s.gustKnots()).isGreaterThan(s.windKnots() * 1.2);
        // The Beaufort sea of a hurricane: well over 12 m, far above a gale's.
        assertThat(s.waveHeight()).as("sea, m").isGreaterThan(12.0);
        assertThat(s.waveHeight()).isGreaterThan(gale.latest().state().waveHeight() * 1.8);
        assertThat(s.wavePeriod()).as("period, s").isGreaterThan(8.0);
        // A deep low, torrential rain, poor visibility; the warning replaces the gale's.
        assertThat(s.pressure()).isLessThan(970.0);
        assertThat(s.rain()).isGreaterThanOrEqualTo(0.8);
        assertThat(s.visibility()).isLessThan(gale.latest().state().visibility());
        assertThat(s.warnings()).contains("hurricane").doesNotContain("gale");
        assertThat(gale.latest().state().warnings()).contains("gale").doesNotContain("hurricane");
    }

    @Test
    void aHurricaneOnlyGrowsOutOfAGaleAndBlowsOutIntoOne() {
        for (Regime r : Regime.values()) {
            for (double hour = 0; hour < 24; hour += 1) {
                double w = r.transitionWeight(Regime.HURRICANE, hour);
                if (r == Regime.GALE) {
                    assertThat(w).as("gale -> hurricane at %s h", hour).isPositive()
                        .isLessThan(r.transitionWeight(Regime.BREEZY, hour) / 3); // rare
                } else {
                    assertThat(w).as("%s -> hurricane", r).isZero();
                }
            }
        }
        double toGale = Regime.HURRICANE.transitionWeight(Regime.GALE, 12);
        for (Regime next : Regime.values()) {
            if (next != Regime.GALE) {
                assertThat(Regime.HURRICANE.transitionWeight(next, 12)).as("hurricane -> %s", next).isLessThan(toGale);
            }
        }
    }

    @Test
    void aDynamicLakeCanStartWithTheWeatherOfYourChoice() {
        for (String start : WeatherSettingsDto.REGIMES) {
            WeatherModel model = new WeatherModel(lake(8, new WeatherSettingsDto("dynamic", start, "dynamic")));
            model.update(at(1));
            assertThat(model.latest().state().regime()).as("start").isEqualTo(start);
            // ... and then the weather moves on as on any dynamic lake.
            model.timeline().extendTo(24 * 60);
            assertThat(model.timeline().segments().get(0).end()).as("%s lasts", start).isLessThan(24 * 60);
            assertThat(model.timeline().segments().stream().map(WeatherTimeline.Segment::regime).distinct().count())
                .as("%s: regimes in a day", start).isGreaterThan(2);
        }
        // Without a choice the lake opens gently, as before.
        for (long seed = 1; seed <= 30; seed++) {
            WeatherModel model = new WeatherModel(lake(seed, new WeatherSettingsDto("dynamic", null, "dynamic")));
            assertThat(model.timeline().segments().get(0).regime()).as("seed %d", seed)
                .isIn(Regime.CALM, Regime.FAIR, Regime.BREEZY);
        }
    }

    /**
     * A GIGA lake (2520 x 1417.5): the sky still goes to every client once a
     * second, so the cells stay capped (a little above a large lake's) and one
     * update stays cheap; and the cells cover the whole lake, not just the
     * stretch they reach drifting in from the upwind edge before they die.
     */
    @Test
    void aGigaLakeKeepsItsSkyBoundedAndSpreadOverTheWholeLake() throws Exception {
        com.fasterxml.jackson.databind.ObjectMapper json = new com.fasterxml.jackson.databind.ObjectMapper();
        for (String regime : List.of("thunderstorm", "showers", "fair")) {
            WeatherModel model = new WeatherModel(new LakeWeatherRequest("giga", 9, 2520, 1417.5, 90, T0,
                new WeatherSettingsDto("fixed", regime, null)));
            int maxCells = 0;
            int maxBytes = 0;
            long nanos = 0;
            int updates = 1800; // half an hour of real time, once a second
            for (int s = 0; s < updates; s++) {
                long t0 = System.nanoTime();
                model.update(T0 + s * 1000L);
                nanos += System.nanoTime() - t0;
                var state = model.latest().state();
                maxCells = Math.max(maxCells, state.clouds().size());
                if (s % 60 == 0) {
                    maxBytes = Math.max(maxBytes, json.writeValueAsString(model.latest()).length());
                }
            }
            assertThat(maxCells).as("%s: cloud cells", regime).isPositive().isLessThanOrEqualTo(180);
            assertThat(maxBytes).as("%s: weather update bytes", regime).isLessThan(32_000);
            assertThat(nanos / (double) updates / 1e6).as("%s: ms per update", regime).isLessThan(2.0);
            // Thirds of the lake along the drift of the cells: every one has clouds.
            var clouds = model.latest().state().clouds();
            // As tall as on a large lake at most: the 3D view sees ~70 units through its haze.
            assertThat(clouds).allSatisfy(c -> assertThat(c.top()).isLessThanOrEqualTo(34 * Math.pow(10, 0.25) + 0.01));
            double vx = clouds.get(0).vx();
            double vy = clouds.get(0).vy();
            double len = Math.hypot(vx, vy);
            double ux = vx / len;
            double uy = vy / len;
            // Extent of the lake along the drift: the corners projected onto it.
            double from = Math.min(Math.min(0, 2520 * ux), Math.min(1417.5 * uy, 2520 * ux + 1417.5 * uy));
            double to = Math.max(Math.max(0, 2520 * ux), Math.max(1417.5 * uy, 2520 * ux + 1417.5 * uy));
            int[] thirds = new int[3];
            for (var c : clouds) {
                double along = (c.x() * ux + c.y() * uy - from) / (to - from);
                if (along >= 0 && along < 1) {
                    thirds[(int) (along * 3)]++;
                }
            }
            assertThat(Arrays.stream(thirds).min().orElse(0))
                .as("%s: cells per third of the lake, upwind to downwind %s", regime, Arrays.toString(thirds))
                .isGreaterThanOrEqualTo(2);
        }
    }

    private static int changesInADay(WeatherSettingsDto settings, long seed) {
        WeatherModel model = new WeatherModel(lake(seed, settings));
        model.timeline().extendTo(24 * 60);
        return (int) model.timeline().segments().stream().filter(seg -> seg.start() < 24 * 60).count() - 1;
    }
}
