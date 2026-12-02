package com.sailboats.weather.model;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WeatherStateDto;
import org.junit.jupiter.api.Test;

/** A winter lake's weather: cold, snow instead of rain, no thunder, a frozen (waveless) lake; gales as ever. */
class WinterWeatherTest {

    private static final long T0 = 1_700_000_000_000L;

    private static LakeWeatherRequest lake(long seed, Season season, WeatherSettingsDto settings) {
        return new LakeWeatherRequest("lake-" + seed, seed, 84, 47.25, 90, T0, settings, season);
    }

    private static long at(double minutes) {
        return T0 + (long) (minutes * 60 / WeatherModel.TIME_SCALE * 1000);
    }

    @Test
    void winterIsFrostyAndSummerIsNot() {
        double winterMin = Double.MAX_VALUE;
        double winterMax = -Double.MAX_VALUE;
        double winterSum = 0;
        int n = 0;
        double summerMin = Double.MAX_VALUE;
        for (long seed = 1; seed <= 40; seed++) {
            WeatherModel winter = new WeatherModel(lake(seed, Season.WINTER, null));
            WeatherModel summer = new WeatherModel(lake(seed, Season.SUMMER, null));
            for (int m = 0; m <= 24 * 60; m += 20) { // a whole game day
                winter.update(at(m));
                summer.update(at(m));
                double t = winter.latest().state().temperature();
                winterMin = Math.min(winterMin, t);
                winterMax = Math.max(winterMax, t);
                winterSum += t;
                n++;
                summerMin = Math.min(summerMin, summer.latest().state().temperature());
            }
        }
        assertThat(winterMin).as("coldest winter reading").isGreaterThanOrEqualTo(-12.0);
        assertThat(winterMax).as("warmest winter reading").isLessThanOrEqualTo(2.0).isGreaterThan(-2.0);
        assertThat(winterSum / n).as("mean winter temperature").isBetween(-7.0, -1.0);
        assertThat(winterMin).as("a clear winter night freezes hard").isLessThan(-7.0);
        assertThat(summerMin).as("summer stays above freezing").isGreaterThan(2.0);
    }

    @Test
    void itSnowsInsteadOfRainingAndTheLakeHasNoWaves() {
        // A fixed gale: plenty of wind and precipitation.
        WeatherSettingsDto gale = new WeatherSettingsDto("fixed", "gale", null);
        WeatherModel winter = new WeatherModel(lake(3, Season.WINTER, gale));
        WeatherModel summer = new WeatherModel(lake(3, Season.SUMMER, gale));
        for (int m = 0; m <= 120; m += 2) {
            winter.update(at(m));
            summer.update(at(m));
        }
        WeatherStateDto w = winter.latest().state();
        WeatherStateDto s = summer.latest().state();
        assertThat(w.precipitation()).isEqualTo(WeatherStateDto.SNOW);
        assertThat(s.precipitation()).isEqualTo(WeatherStateDto.RAIN);
        assertThat(w.rain()).as("it does come down").isGreaterThan(0.3);
        assertThat(w.windKnots()).as("a gale is a gale").isCloseTo(s.windKnots(), org.assertj.core.data.Offset.offset(1.5));
        assertThat(w.waveHeight()).as("frozen: no sea").isZero();
        assertThat(w.wavePeriod()).isZero();
        assertThat(s.waveHeight()).isGreaterThan(3.0);
        assertThat(w.visibility()).as("snow hides the shore sooner").isLessThan(s.visibility());
        assertThat(winter.season()).isEqualTo(Season.WINTER);
    }

    @Test
    void winterHasNoThunderstorms() {
        int lightning = 0;
        int thunder = 0;
        for (long seed = 1; seed <= 60; seed++) {
            WeatherModel model = new WeatherModel(lake(seed, Season.WINTER,
                new WeatherSettingsDto("dynamic", null, "very_dynamic")));
            for (int m = 0; m <= 360; m += 3) {
                model.update(at(m));
                lightning += model.latest().lightning().size();
                thunder += "thunderstorm".equals(model.latest().state().regime()) ? 1 : 0;
                assertThat(model.latest().state().warnings()).doesNotContain("thunderstorm");
            }
            assertThat(model.timeline().segments()).noneMatch(seg -> seg.regime() == Regime.THUNDERSTORM);
        }
        assertThat(thunder).isZero();
        assertThat(lightning).isZero();
        // Asked for fixed thunder in winter: heavy snow showers instead.
        WeatherModel fixed = new WeatherModel(lake(9, Season.WINTER, new WeatherSettingsDto("fixed", "thunderstorm", null)));
        fixed.update(at(1));
        assertThat(fixed.latest().state().regime()).isEqualTo("showers");
        assertThat(fixed.latest().state().precipitation()).isEqualTo("snow");
    }

    @Test
    void theSeasonTravelsInTheLeaseAndOlderSendersMeanSummer() throws Exception {
        ObjectMapper json = new ObjectMapper();
        LakeWeatherRequest winter = lake(5, Season.WINTER, null);
        String text = json.writeValueAsString(winter);
        assertThat(text).contains("\"season\":\"winter\"");
        assertThat(json.readValue(text, LakeWeatherRequest.class)).isEqualTo(winter);
        LakeWeatherRequest old = json.readValue(
            "{\"lakeId\":\"a\",\"seed\":1,\"width\":28,\"height\":15.75,\"prevailingDirection\":90,\"createdAtMs\":0}",
            LakeWeatherRequest.class);
        assertThat(old.season()).isNull();
        assertThat(new WeatherModel(old).season()).isEqualTo(Season.SUMMER);
        // A state without a precipitation type (from an older weather service) still reads.
        WeatherStateDto state = json.readValue("{\"regime\":\"fair\",\"rain\":0.4}", WeatherStateDto.class);
        assertThat(state.rain()).isEqualTo(0.4);
        assertThat(state.precipitation()).isNull();
    }
}
