package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WaveSystemDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The lake's waves (SeaState): one surface for the physics and the clients,
 * a pure function of the server clock, that carries the boats.
 */
class SeaStateTest {

    private static final long T0 = 1_000_000;
    private static final SeaState.Depths DEEP = (x, y) -> 1e3;

    /** A sea already running: `seconds` of the same weather. */
    private static SeaState sea(double windDir, double knots, double waveHeight, double period, int seconds) {
        SeaState sea = new SeaState();
        for (int t = 0; t <= seconds * 20; t++) {
            sea.update(T0 + t * 50L, windDir, knots, waveHeight, period, false);
        }
        return sea;
    }

    @Test
    void theSurfaceIsAPureFunctionOfTheServerClockAndTheClientsFormula() {
        SeaState a = sea(90, 5, 1.33, 4.31, 10);
        SeaState b = sea(90, 5, 1.33, 4.31, 10);
        long now = T0 + 123_456;
        assertThat(a.openHeight(12.3, 45.6, now)).isEqualTo(b.openHeight(12.3, 45.6, now));

        // The fair-weather sea (scale 1, nominal wind): the three trains of wave-field.ts.
        List<WaveSystemDto> sent = a.snapshot();
        assertThat(sent).hasSize(1);
        WaveSystemDto s = sent.get(0);
        assertThat(s.kScale()).isEqualTo(1.0);
        assertThat(s.swell()).isEqualTo(1.0);
        assertThat(s.ripple()).isEqualTo(1.0);
        double x = 12.3;
        double y = 45.6;
        double tau = (now - s.epoch()) / 1000.0;
        // Waves travelling toward 90 deg: along = y, cross = -x.
        double expected = 0.075 * Math.sin(y * 0.42 - 1.05 * tau)
            + 0.038 * Math.sin(y * 0.8 + -x * 0.3 - 1.5 * tau + 2.1)
            + 0.02 * Math.sin(-x * 0.7 + 0.7 * tau + 4.2);
        assertThat(a.openHeight(x, y, now)).isCloseTo(expected, within(1e-9));
        // Golden value for the client's spec (wave-field.spec.ts, "draws the server's sea").
        assertThat(a.openHeight(3, 4, s.epoch() + 2500)).isCloseTo(-0.0508027, within(1e-6));
    }

    @Test
    void aWindShiftBuildsANewSeaWhileTheOldOneDiesAwayWithoutAJump() {
        SeaState sea = sea(90, 5, 1.33, 4.31, 5);
        int revision = sea.revision();
        double last = sea.openHeight(20, 20, T0 + 5000);
        double biggestStep = 0;
        long now = T0 + 5000;
        // The wind swings 60 degrees and stays there.
        for (int t = 1; t <= 120 * 20; t++) {
            now += 50;
            sea.update(now, 150, 5, 1.33, 4.31, false);
            double h = sea.openHeight(20, 20, now);
            biggestStep = Math.max(biggestStep, Math.abs(h - last));
            last = h;
        }
        assertThat(sea.revision()).as("new systems were born and old ones died").isGreaterThan(revision);
        // Nothing but the waves' own motion from one tick to the next (amplitude 0.13 x w ~1.5 x 0.05 s).
        assertThat(biggestStep).isLessThan(0.02);
        List<SeaState.WaveSystem> now2 = sea.systemsForTest();
        assertThat(now2).isNotEmpty().hasSizeLessThanOrEqualTo(SeaState.MAX_SYSTEMS);
        assertThat(now2.get(now2.size() - 1).direction).as("the sea follows the wind").isCloseTo(150.0, within(SeaState.NEW_SEA_TURN_DEG));
    }

    @Test
    void theAmplitudeFollowsTheWeatherButTheWavesKeepTheirPhase() {
        SeaState sea = sea(90, 5, 1.33, 4.31, 5);
        long epoch = sea.snapshot().get(0).epoch();
        long now = T0 + 5000;
        for (int t = 0; t < 30 * 20; t++) {
            now += 50;
            sea.update(now, 90, 5, 5.5, 4.31, false); // a gale's height, the same period
        }
        List<WaveSystemDto> sent = sea.snapshot();
        assertThat(sent).hasSize(1);
        assertThat(sent.get(0).epoch()).as("the same system, grown").isEqualTo(epoch);
        assertThat(sent.get(0).swell()).isGreaterThan(3.5);
    }

    @Test
    void theWavesPileUpInTheShallowsAndDieAtTheWaterline() {
        SeaState sea = sea(90, 5, 1.33, 4.31, 1);
        double breaking = sea.amplitude() / SeaState.BREAKER_RATIO;
        assertThat(sea.shoreFactor(0)).isZero();
        assertThat(sea.shoreFactor(breaking * 0.5)).isCloseTo(0.5, within(1e-9));
        assertThat(sea.shoreFactor(breaking * 1.0)).isCloseTo(1.0, within(1e-9));
        assertThat(sea.shoreFactor(breaking * 1.3)).isGreaterThan(1.2);
        assertThat(sea.shoreFactor(1e3)).isEqualTo(1.0);
        // The lake bed the client draws: dry land, a beach, open water.
        assertThat(SeaState.depthOf(0.1, false)).isZero();
        assertThat(SeaState.depthOf(-0.05, false)).isBetween(0.2, 0.3);
        assertThat(SeaState.depthOf(-0.5, false)).isGreaterThan(4.0);
        assertThat(SeaState.depthOf(-0.5, true)).isCloseTo(SeaState.depthOf(-0.5, false) * 0.25, within(1e-9));
    }

    @Test
    void aHullAsFastAsTheWavesSpeedsUpDownTheFaceAndFallsBackOnTheBack() {
        // A gale sea travelling toward +y.
        SeaState sea = sea(90, 10, 5.5, 8, 2);
        WaveSystemDto s = sea.snapshot().get(0);
        double k = SeaState.SWELL_K * s.kScale();
        double w = SeaState.SWELL_W * Math.sqrt(s.kScale());
        double celerity = w / k;
        long now = s.epoch() + 40_000;
        double tau = (now - s.epoch()) / 1000.0;
        // The swell's front face is a quarter wave ahead of a crest (phase pi), its back a quarter behind (phase 0).
        double front = (Math.PI + w * tau) / k;
        double back = (w * tau) / k;
        double[] out = new double[3];
        double down = 0;
        double up = 0;
        // Averaged across the crests (the chop and the ripple vary along x).
        for (double x = 0; x < 30; x += 0.5) {
            sea.carry(x, front, Math.toRadians(90), 0.8, celerity, now, DEEP, out);
            down += out[2];
            sea.carry(x, back, Math.toRadians(90), 0.8, celerity, now, DEEP, out);
            up += out[2];
        }
        assertThat(down).as("speeds up running down the front face").isPositive();
        assertThat(up).as("falls back on the back of the wave ahead").isNegative();
        // On the crest the water itself runs with the wave; in the trough it runs back.
        double crestY = (Math.PI / 2 + w * tau) / k;
        double troughY = (-Math.PI / 2 + w * tau) / k;
        double crest = 0;
        double trough = 0;
        for (double x = 0; x < 30; x += 0.5) {
            sea.carry(x, crestY, 0, 0.8, 0, now, DEEP, out);
            crest += out[1];
            sea.carry(x, troughY, 0, 0.8, 0, now, DEEP, out);
            trough += out[1];
        }
        assertThat(crest).isPositive();
        assertThat(trough).isNegative();
    }

    @Test
    void aLongHullRidesOverShortWavesThatShakeASmallOne() {
        SeaState sea = sea(90, 5, 2.0, 3, 2);
        double[] out = new double[3];
        double board = 0;
        double trimaran = 0;
        long now = T0 + 60_000;
        for (int i = 0; i < 400; i++) {
            double x = i * 0.37;
            double y = i * 0.61;
            sea.carry(x, y, Math.toRadians(90), 0.8, 3, now, DEEP, out);
            board += Math.abs(out[2]);
            sea.carry(x, y, Math.toRadians(90), 6.2, 3, now, DEEP, out);
            trimaran += Math.abs(out[2]);
        }
        assertThat(trimaran).isLessThan(board * 0.6);
    }

    @Test
    void theClientsGetTheSeaWithTheSnapshotAndTheIceHasNone() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.SMALL, 7L, 90.0, false);
        long now = T0;
        List<WaveSystemDto> got = null;
        for (int t = 0; t < 30; t++) {
            SimulationSnapshotDto snap = world.tick(now, weather(now, 2.0));
            if (snap.sea() != null) {
                got = snap.sea();
            }
            now += 50;
        }
        assertThat(got).isNotNull().isNotEmpty();
        assertThat(got.get(0).swell()).isGreaterThan(1.0);
        assertThat(world.seaHeightForTest(30, 30)).isNotZero();
    }

    private static LakeWeatherDto weather(long now, double waveHeight) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, 6, 6, 1015, 0, 18, 0.2, 0, 0, 40,
            waveHeight, 5, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }
}
