package com.sailboats.weather.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.data.Offset.offset;

import com.sailboats.common.dto.WeatherSettingsDto;
import java.util.List;
import org.junit.jupiter.api.Test;

class WeatherTimelineTest {

    private static WeatherTimeline timeline(long seed) {
        WeatherTimeline t = new WeatherTimeline(seed, 10, Regime.FAIR, WeatherSettingsDto.DEFAULT);
        t.extendTo(48 * 60);
        return t;
    }

    @Test
    void warmFrontIsHeraldedByCirrusThenAltostratus() {
        int checked = 0;
        for (long seed = 1; seed <= 200 && checked < 10; seed++) {
            WeatherTimeline t = timeline(seed);
            List<WeatherTimeline.Segment> segs = t.segments();
            for (int i = 1; i < segs.size(); i++) {
                WeatherTimeline.Segment front = segs.get(i);
                WeatherTimeline.Segment before = segs.get(i - 1);
                if (front.regime() != Regime.OVERCAST || before.end() - before.start() < 110) {
                    continue;
                }
                Regime sky = before.regime();
                double start = front.start();
                // Two hours out the sky is still the old one.
                WeatherTimeline.Conditions early = t.at(start - 100);
                assertThat(early.cirrus()).isCloseTo(sky.cirrus, offset(0.01));
                assertThat(early.altostratus()).isCloseTo(sky.altostratus, offset(0.01));
                // Cirrus thickens first (Ci -> Cs) ...
                WeatherTimeline.Conditions cs = t.at(start - 50);
                assertThat(cs.cirrus()).as("seed %d", seed).isGreaterThan(0.7);
                assertThat(cs.altostratus()).isLessThan(sky.altostratus + 0.05);
                // ... then an altostratus sheet spreads, still without rain.
                WeatherTimeline.Conditions as = t.at(start - 5);
                assertThat(as.altostratus()).isGreaterThan(0.5);
                assertThat(as.rain()).isCloseTo(sky.rain, offset(1e-9));
                assertThat(as.stratus()).isCloseTo(sky.stratus, offset(1e-9));
                // No jump when the front itself starts blending in.
                assertThat(t.at(start + 0.01).cirrus()).isCloseTo(t.at(start - 0.01).cirrus(), offset(0.01));
                assertThat(t.at(start + 0.01).altostratus()).isCloseTo(t.at(start - 0.01).altostratus(), offset(0.01));
                // Nimbostratus: steady rain, no showers, little gustiness.
                WeatherTimeline.Conditions ns = t.at(start + 20);
                assertThat(ns.rain()).isGreaterThanOrEqualTo(0.3);
                assertThat(ns.convectiveRain()).isZero();
                assertThat(ns.gustiness()).isLessThanOrEqualTo(0.2);
                checked++;
            }
        }
        assertThat(checked).isGreaterThanOrEqualTo(5);
    }

    @Test
    void windBacksIntoAWarmFrontAndVeersIntoShowers() {
        int backed = 0;
        int veered = 0;
        for (long seed = 1; seed <= 100; seed++) {
            List<WeatherTimeline.Segment> segs = timeline(seed).segments();
            for (int i = 1; i < segs.size(); i++) {
                double shift = segs.get(i).windOffset() - segs.get(i - 1).windOffset();
                if (segs.get(i).regime() == Regime.OVERCAST) {
                    assertThat(shift).isLessThanOrEqualTo(0);
                    backed += shift < 0 ? 1 : 0;
                } else if (segs.get(i).regime() == Regime.SHOWERS) {
                    // Convective showers come with cold air: a slight veer, not a warm-front backing.
                    assertThat(shift).isBetween(0.0, 20.0);
                    veered += shift > 0 ? 1 : 0;
                }
            }
        }
        assertThat(backed).isGreaterThan(20);
        assertThat(veered).isGreaterThan(20);
    }

    @Test
    void coldFrontsBringCumulonimbusNotAStratusDeck() {
        assertThat(Regime.GALE.stratus).isLessThanOrEqualTo(0.35);
        assertThat(Regime.GALE.convective).isGreaterThan(0.5);
        assertThat(Regime.SHOWERS.convective).isEqualTo(1.0);
        assertThat(Regime.OVERCAST.rain).isGreaterThanOrEqualTo(0.3);
        assertThat(Regime.OVERCAST.wet()).isTrue();
        assertThat(Regime.OVERCAST.convective).isZero();
    }

    @Test
    void thermalWindFollowsTheSun() {
        // Podręcznik s. 130: calm morning, maximum at 13-14 h, calm evening.
        double peakHour = 0;
        double peak = 0;
        for (double h = 0; h < 24; h += 0.25) {
            double f = WeatherTimeline.diurnal(Regime.FAIR, h, 0.3);
            if (f > peak) {
                peak = f;
                peakHour = h;
            }
        }
        assertThat(peakHour).isBetween(13.0, 14.0);
        double morning = WeatherTimeline.diurnal(Regime.FAIR, 7, 0.3);
        double evening = WeatherTimeline.diurnal(Regime.FAIR, 20, 0.3);
        assertThat(peak).isGreaterThan(morning * 1.4);
        assertThat(evening).isCloseTo(morning, offset(1e-9));
        assertThat(WeatherTimeline.diurnal(Regime.CALM, 3, 0.1)).isCloseTo(0.75, offset(0.01));
        // Clouds cut the heating.
        assertThat(WeatherTimeline.diurnal(Regime.FAIR, 13.5, 0.9)).isLessThan(WeatherTimeline.diurnal(Regime.FAIR, 13.5, 0.1));
        // Fronts do not care about the time of day.
        for (Regime r : List.of(Regime.OVERCAST, Regime.SHOWERS, Regime.THUNDERSTORM, Regime.GALE, Regime.FOG)) {
            assertThat(WeatherTimeline.diurnal(r, 4, 0.9)).isEqualTo(1.0);
        }
    }

    @Test
    void fixedWeatherKeepsASteadyWindAllDay() {
        WeatherTimeline t = new WeatherTimeline(9, 10, Regime.FAIR, new WeatherSettingsDto("fixed", "fair", null));
        assertThat(t.at(0).windKnots()).isEqualTo(t.at(12 * 60).windKnots());
    }
}
