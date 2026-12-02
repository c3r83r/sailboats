package com.sailboats.weather.model;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WeatherStateDto;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Which clouds the sky holds in distinct weather (podręcznik s. 132-139). */
class CloudSelectionTest {

    private static final long T0 = 1_700_000_000_000L;
    private static final List<String> DECKS = List.of("nimbostratus", "cirrocumulus", "altostratus", "cirrostratus",
        "cirrus", "stratocumulus", "stratus");

    private static WeatherModel model(long seed, Season season, String fixedRegime) {
        WeatherSettingsDto settings = fixedRegime == null ? null : new WeatherSettingsDto("fixed", fixedRegime, null);
        return new WeatherModel(new LakeWeatherRequest("lake-" + seed, seed, 84, 47.25, 90, T0, settings, season));
    }

    private static long at(double minutes) {
        return T0 + (long) (minutes * 60 / WeatherModel.TIME_SCALE * 1000);
    }

    private static WeatherStateDto stateAt(WeatherModel model, double minutes) {
        model.update(at(minutes));
        return model.latest().state();
    }

    /** Lives through the weather every half game minute (5 real seconds) up to {@code minutes}. */
    private static WeatherStateDto runTo(WeatherModel model, double from, double minutes) {
        for (double gm = from; gm < minutes; gm += 0.5) {
            model.update(at(gm));
        }
        return stateAt(model, minutes);
    }

    private static long cells(WeatherStateDto w, String type) {
        return w.clouds().stream().filter(c -> c.type().equals(type)).count();
    }

    private static boolean night(double hour) {
        return hour >= 23 || hour < 4;
    }

    @Test
    void aSettledHighHasAClearBlueSky() {
        for (long seed = 1; seed <= 5; seed++) {
            WeatherModel calm = model(seed, Season.SUMMER, "calm");
            for (double gm = 0; gm <= 18 * 60; gm += 0.5) {
                WeatherStateDto w = stateAt(calm, gm);
                assertThat(w.clouds()).as("seed %d at %.1f h", seed, w.timeOfDay()).isEmpty();
                assertThat(w.sky()).isEmpty();
                assertThat(w.layers().stratus() + w.layers().altostratus() + w.layers().cirrus()).isZero();
                assertThat(w.cloudCover()).isLessThanOrEqualTo(0.05);
            }
        }
    }

    @Test
    void fairWeatherCumulusBuildByDayAndAreGoneAtNight() {
        for (long seed = 1; seed <= 4; seed++) {
            WeatherModel fair = model(seed, Season.SUMMER, "fair");
            int afternoons = 0;
            int nights = 0;
            for (double gm = 0; gm <= 20 * 60; gm += 0.5) {
                WeatherStateDto w = stateAt(fair, gm);
                double hour = w.timeOfDay();
                // No decks at all: no cirrus without a front coming.
                assertThat(w.layers().cirrus()).as("seed %d at %.1f h", seed, hour).isZero();
                assertThat(w.layers().altostratus()).isZero();
                assertThat(w.layers().stratus()).isZero();
                assertThat(w.sky()).doesNotContainAnyElementsOf(DECKS);
                if (hour >= 14 && hour < 16 && gm >= 60) {
                    afternoons++;
                    assertThat(cells(w, "cumulus")).as("seed %d at %.1f h", seed, hour).isGreaterThanOrEqualTo(4);
                    assertThat(w.sky()).containsExactly("cumulus");
                    assertThat(cells(w, "congestus") + cells(w, "cumulonimbus")).isZero();
                }
                if (night(hour)) {
                    nights++;
                    assertThat(w.clouds()).as("seed %d at %.1f h", seed, hour).isEmpty();
                    assertThat(w.sky()).isEmpty();
                    assertThat(w.cloudCover()).isLessThan(0.1);
                }
            }
            assertThat(afternoons).isPositive();
            assertThat(nights).isPositive();
        }
    }

    @Test
    void settledWeatherHasNoCirrusUnlessAFrontIsComing() {
        int samples = 0;
        for (long seed = 1; seed <= 40; seed++) {
            WeatherTimeline t = model(seed, Season.SUMMER, null).timeline();
            t.extendTo(48 * 60);
            List<WeatherTimeline.Segment> segs = t.segments();
            for (int i = 0; i + 1 < segs.size(); i++) {
                WeatherTimeline.Segment s = segs.get(i);
                if (!s.regime().settled()) {
                    continue;
                }
                double quiet = segs.get(i + 1).start() - WeatherTimeline.HERALD_CIRRUS_MINUTES;
                for (double m = s.start() + WeatherTimeline.TRANSITION_MINUTES + 1; m < quiet; m += 7) {
                    WeatherTimeline.Conditions c = t.at(m);
                    assertThat(c.cirrus()).as("seed %d %s at %.0f", seed, s.regime(), m).isZero();
                    assertThat(c.altostratus()).isZero();
                    assertThat(c.cirrocumulus()).isZero();
                    samples++;
                }
            }
        }
        assertThat(samples).isGreaterThan(1000);
    }

    @Test
    void aWarmFrontIsHeraldedByCirrusCirrostratusAndAltostratusThenRainsFromNimbostratus() {
        int checked = 0;
        for (long seed = 1; seed <= 300 && checked < 4; seed++) {
            WeatherModel model = model(seed, Season.SUMMER, null);
            WeatherTimeline.Segment front = find(model, (prev, s) -> s.regime().warmFront() && prev.regime().settled()
                && prev.end() - prev.start() >= 130);
            if (front == null) {
                continue;
            }
            double start = front.start();
            WeatherStateDto before = stateAt(model, start - 120);
            assertThat(before.layers().cirrus()).as("seed %d", seed).isZero();
            WeatherStateDto ci = runTo(model, start - 120, start - 70);
            assertThat(ci.sky()).as("seed %d", seed).contains("cirrus").doesNotContain("altostratus", "nimbostratus");
            WeatherStateDto cs = runTo(model, start - 70, start - 30);
            assertThat(cs.layers().cirrus()).isGreaterThanOrEqualTo(WeatherModel.CIRROSTRATUS);
            assertThat(cs.sky()).as("seed %d", seed).containsSubsequence("altostratus", "cirrostratus");
            assertThat(cs.rain()).isZero();
            WeatherStateDto ns = runTo(model, start - 30, start + 20);
            assertThat(ns.rain()).isGreaterThanOrEqualTo(0.3);
            assertThat(ns.sky()).as("seed %d", seed).containsExactly("nimbostratus"); // the decks above are hidden
            checked++;
        }
        assertThat(checked).isGreaterThanOrEqualTo(3);
    }

    @Test
    void aColdFrontIsHeraldedByCirrocumulusAndStratocumulus() {
        int checked = 0;
        for (long seed = 1; seed <= 300 && checked < 4; seed++) {
            WeatherModel model = model(seed, Season.SUMMER, null);
            WeatherTimeline.Segment front = find(model, (prev, s) -> s.regime().coldFront() && prev.regime().settled()
                && prev.end() - prev.start() >= 90);
            if (front == null) {
                continue;
            }
            double start = front.start();
            WeatherStateDto early = runTo(model, start - 70, start - 45);
            assertThat(early.layers().cirrocumulus()).as("seed %d", seed).isGreaterThan(0.1);
            assertThat(early.sky()).contains("cirrocumulus").doesNotContain("stratocumulus", "cirrus");
            WeatherStateDto late = runTo(model, start - 45, start - 8);
            assertThat(late.sky()).as("seed %d", seed).containsSubsequence("cirrocumulus", "stratocumulus");
            assertThat(late.layers().stratocumulus()).isGreaterThan(0.15).isLessThanOrEqualTo(late.layers().stratus());
            assertThat(late.rain()).isZero();
            checked++;
        }
        assertThat(checked).isGreaterThanOrEqualTo(3);
    }

    @Test
    void steadyRainFallsFromNimbostratus() {
        WeatherModel overcast = model(4, Season.SUMMER, "overcast");
        for (double gm = 0; gm <= 30; gm += 0.5) {
            overcast.update(at(gm));
        }
        WeatherStateDto w = overcast.latest().state();
        assertThat(w.sky()).containsExactly("nimbostratus");
        assertThat(w.layers().stratus()).isGreaterThanOrEqualTo(0.85);
        assertThat(w.layers().stratocumulus()).isZero();
        assertThat(w.clouds()).isEmpty();
    }

    @Test
    void aThunderstormIsACumulonimbusWithItsTowers() {
        WeatherModel storm = model(7, Season.SUMMER, "thunderstorm");
        int updates = 0;
        int cumulonimbus = 0;
        for (double gm = 0; gm <= 60; gm += 0.5) {
            WeatherStateDto w = stateAt(storm, gm);
            updates++;
            cumulonimbus += !w.sky().isEmpty() && w.sky().get(0).equals("cumulonimbus") ? 1 : 0;
            // Scud, anvil debris and young cumulus are not named: the storm says it all.
            assertThat(w.sky()).as("at %.1f", gm).doesNotContainAnyElementsOf(DECKS).doesNotContain("cumulus");
        }
        assertThat(cumulonimbus).as("updates naming a cumulonimbus first").isGreaterThan(updates * 9 / 10);
    }

    @Test
    void morningFogLiftsIntoStratusThatBreaksUpIntoStratocumulus() {
        int checked = 0;
        for (long seed = 1; seed <= 400 && checked < 3; seed++) {
            WeatherModel model = model(seed, Season.SUMMER, null);
            WeatherTimeline.Segment clear = find(model, (prev, s) -> prev.regime() == Regime.FOG
                && prev.end() - prev.start() >= 40 && s.regime().settled() && s.end() - s.start() >= 130);
            if (clear == null) {
                continue;
            }
            WeatherStateDto fog = stateAt(model, clear.start() - 15);
            assertThat(fog.fog()).as("seed %d", seed).isGreaterThanOrEqualTo(0.5);
            assertThat(fog.sky()).containsExactly("stratus"); // a cloud lying on the water ...
            assertThat(fog.layers().altostratus() + fog.layers().cirrus()).isZero(); // ... under a clear sky
            WeatherStateDto lifted = runTo(model, clear.start() - 15, clear.start() + 12);
            assertThat(lifted.fog()).as("seed %d", seed).isLessThan(0.5);
            assertThat(lifted.layers().stratus()).isGreaterThan(0.5);
            assertThat(lifted.sky()).contains("stratus");
            WeatherStateDto broken = runTo(model, clear.start() + 12, clear.start() + 30);
            assertThat(broken.sky()).as("seed %d", seed).contains("stratocumulus").doesNotContain("stratus");
            WeatherStateDto gone = runTo(model, clear.start() + 30, clear.start() + WeatherTimeline.FOG_LIFT_MINUTES + 5);
            assertThat(gone.layers().stratus()).as("seed %d", seed).isZero();
            checked++;
        }
        assertThat(checked).isGreaterThanOrEqualTo(3);
    }

    @Test
    void winterGrowsFewCumulusUnderAGreyDeckAndNoCumulonimbus() {
        long winterCumulus = 0;
        long summerCumulus = 0;
        for (long seed = 1; seed <= 3; seed++) {
            WeatherModel winter = model(seed, Season.WINTER, "fair");
            WeatherModel summer = model(seed, Season.SUMMER, "fair");
            for (double gm = 0; gm <= 8 * 60; gm += 0.5) {
                WeatherStateDto w = stateAt(winter, gm);
                WeatherStateDto s = stateAt(summer, gm);
                assertThat(w.sky()).as("seed %d at %.1f h", seed, w.timeOfDay()).contains("stratocumulus");
                assertThat(w.layers().stratocumulus()).isGreaterThanOrEqualTo(0.3);
                assertThat(w.layers().cirrus()).isZero();
                if (w.timeOfDay() >= 14 && w.timeOfDay() < 16 && gm >= 60) {
                    winterCumulus += cells(w, "cumulus");
                    summerCumulus += cells(s, "cumulus");
                }
            }
        }
        assertThat(summerCumulus).isPositive();
        assertThat(winterCumulus).as("winter's weak sun").isLessThan(summerCumulus / 2);
        // A calm winter high is clear (and frosty) ...
        WeatherStateDto calm = stateAt(model(2, Season.WINTER, "calm"), 30);
        assertThat(calm.sky()).isEmpty();
        assertThat(calm.layers().stratus()).isZero();
        // ... snow showers come from towering cumulus, never from a cumulonimbus ...
        WeatherModel showers = model(3, Season.WINTER, "showers");
        for (double gm = 0; gm <= 60; gm += 0.5) {
            WeatherStateDto w = stateAt(showers, gm);
            assertThat(w.sky()).doesNotContain("cumulonimbus");
            assertThat(cells(w, "cumulonimbus")).isZero();
        }
        assertThat(showers.latest().state().sky()).contains("congestus");
        // ... and steady snow from nimbostratus.
        WeatherStateDto snow = stateAt(model(5, Season.WINTER, "overcast"), 20);
        assertThat(snow.precipitation()).isEqualTo(WeatherStateDto.SNOW);
        assertThat(snow.sky()).containsExactly("nimbostratus");
    }

    @Test
    void theSkyNamesWhatIsThereWithTheNamesOfTheProtocol() {
        for (long seed = 1; seed <= 6; seed++) {
            WeatherModel model = model(seed, seed % 2 == 0 ? Season.WINTER : Season.SUMMER, null);
            for (double gm = 0; gm <= 24 * 60; gm += 0.5) {
                WeatherStateDto w = stateAt(model, gm);
                assertThat(w.sky()).isSubsetOf(WeatherStateDto.CLOUD_GENERA).doesNotHaveDuplicates();
                double decks = Math.max(w.layers().stratus(), Math.max(w.layers().altostratus(), w.layers().cirrus()));
                if (decks >= 0.15) {
                    assertThat(w.sky()).as("seed %d at %.1f, %s", seed, gm, w.layers()).isNotEmpty();
                }
                assertThat(w.layers().stratocumulus()).isLessThanOrEqualTo(w.layers().stratus());
                assertThat(w.layers().cirrocumulus()).isLessThanOrEqualTo(w.layers().cirrus());
            }
        }
    }

    private interface Pair {
        boolean test(WeatherTimeline.Segment prev, WeatherTimeline.Segment s);
    }

    /** The first segment of the plan, from two and a half hours in, that matches with its predecessor. */
    private static WeatherTimeline.Segment find(WeatherModel model, Pair match) {
        WeatherTimeline t = model.timeline();
        t.extendTo(48 * 60);
        List<WeatherTimeline.Segment> segs = t.segments();
        for (int i = 1; i < segs.size(); i++) {
            if (segs.get(i).start() >= 150 && match.test(segs.get(i - 1), segs.get(i))) {
                return segs.get(i);
            }
        }
        return null;
    }
}
