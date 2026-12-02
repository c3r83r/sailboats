package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;
import org.junit.jupiter.api.Test;

/** Surfing: paddling onto a front face, the pop-up window, the ride, the foil and its pump. */
class SurfingTest {

    private static final long T0 = 1_000_000;
    private static final SeaState.Depths DEEP = (x, y) -> 1e3;
    private static final double DT = 0.05;

    /** A running sea of the given wave height, waves travelling toward +y (90 deg). */
    private static SeaState sea(double waveHeight) {
        return sea(waveHeight, 4.31);
    }

    /** The same with the swell's period (s): a longer one runs faster. */
    private static SeaState sea(double waveHeight, double period) {
        SeaState sea = new SeaState();
        for (int t = 0; t <= 200; t++) {
            sea.update(T0 + t * 50L, 90, 5, waveHeight, period, false);
        }
        return sea;
    }

    private static BoatState surfer(VesselClass v, double y) {
        BoatState b = new BoatState();
        b.setVessel(v);
        b.setX(0);
        b.setY(y);
        b.setHeading(90);
        Surfing.reset(b);
        return b;
    }

    private static final class Run {
        final SeaState sea;
        final Surfing surfing = new Surfing();
        final BoatState boat;
        long now = T0 + 10_000;

        Run(SeaState sea, BoatState boat) {
            this.sea = sea;
            this.boat = boat;
        }

        void tick() {
            surfing.step(boat, sea, DEEP, now, DT);
            boat.setX(boat.getX() + surfing.velocity[0] * DT);
            boat.setY(boat.getY() + surfing.velocity[1] * DT);
            now += 50;
        }

        double t() {
            return boat.getSurfWave();
        }
    }

    /** A y where the wave face is at window position about t. */
    private static double faceAt(SeaState sea, long now, double t, SeaState.Depths depths) {
        double[] sw = new double[7];
        for (double y = 0; y < 100; y += 0.02) {
            sea.swellAt(0, y, now, depths, sw);
            double phi = sw[3] - 2 * Math.PI * Math.floor(sw[3] / (2 * Math.PI));
            double tt = (phi - Math.PI / 2) / Math.PI;
            if (Math.abs(tt - t) < 0.01) {
                return y;
            }
        }
        throw new IllegalStateException("no face");
    }

    private static double faceAt(SeaState sea, long now, double t) {
        return faceAt(sea, now, t, DEEP);
    }

    /** Paddles with the waves (they come from behind) and pops up in the middle of the window. */
    private static void paddleAndPop(Run run, double wantT) {
        run.boat.setThrottle(1);
        for (int i = 0; i < 20 * 40; i++) {
            run.tick();
            if (run.boat.getSurfCatch() >= 1 && run.t() <= wantT && run.t() >= 0.2) {
                run.boat.setJumpLatch(2);
                run.tick();
                return;
            }
        }
    }

    @Test
    void aPaddlerAtTheRightPhaseCatchesTheFaceAndIsCarriedAtTheWavesSpeed() {
        SeaState sea = sea(1.33);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.9));
        paddleAndPop(run, 0.5);
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.RIDING);
        double[] sw = new double[7];
        sea.swellAt(0, 0, run.now, DEEP, sw);
        double c = sw[2];
        double y0 = run.boat.getY();
        long t0 = run.now;
        for (int i = 0; i < 20 * 8; i++) {
            run.tick();
        }
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.RIDING);
        double mean = (run.boat.getY() - y0) / ((run.now - t0) / 1000.0);
        assertThat(mean).isBetween(0.75 * c, 1.3 * c);
    }

    @Test
    void aLongFastSwellIsCaughtWithAStrongPaddleAndTheFacesPush() {
        SeaState sea = sea(1.0, 9.0);
        double[] sw = new double[7];
        sea.swellAt(0, 0, T0 + 10_000, DEEP, sw);
        assertThat(sw[2]).as("the swell runs at over 2.5x the paddle").isGreaterThan(2.5 * Surfing.PADDLE_MAX);
        assertThat(sw[5]).isGreaterThanOrEqualTo(Surfing.MIN_WAVE_M);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.9));
        paddleAndPop(run, 0.6);
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.RIDING);
    }

    @Test
    void theDeckIsToldWhereTheSwellTravelsRelativeToTheBoard() {
        SeaState sea = sea(1.33);
        double[] sw = new double[7];
        sea.swellAt(0, 0, T0 + 10_000, DEEP, sw);
        double travel = Math.toDegrees(Math.atan2(sw[1], sw[0]));
        // Lined up: the board points where the swell travels, the wave comes from behind.
        BoatState with = surfer(VesselClass.SURFING, 0);
        with.setHeading(travel);
        new Surfing().step(with, sea, DEEP, T0 + 10_000, DT);
        assertThat(with.getSurfDir()).isCloseTo(0, within(0.5));
        // The swell goes off to the right (the heading grows toward it, as D turns the board).
        BoatState across = surfer(VesselClass.SURFING, 0);
        across.setHeading(travel - 90);
        new Surfing().step(across, sea, DEEP, T0 + 10_000, DT);
        assertThat(across.getSurfDir()).isCloseTo(90, within(0.5));
        // Paddling into it.
        BoatState against = surfer(VesselClass.SURFING, 0);
        against.setHeading(travel + 180);
        new Surfing().step(against, sea, DEEP, T0 + 10_000, DT);
        assertThat(Math.abs(against.getSurfDir())).isCloseTo(180, within(0.5));
    }

    @Test
    void theDropInStraightDownASteepFaceIsNotANoseDiveYet() {
        SeaState sea = sea(5.5);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.5));
        run.boat.setSurfState(Surfing.RIDING);
        run.boat.setSurfSince(run.now);
        run.boat.setSpeed(3);
        for (int i = 0; i < 20; i++) { // the first second after the pop-up
            run.tick();
        }
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.RIDING);
    }

    @Test
    void aLatePopUpOnASteepFaceThatIsNotBreakingOnlyMissesTheWave() {
        SeaState sea = sea(3.0);
        BoatState b = surfer(VesselClass.SURFING, faceAt(sea, T0 + 10_000, 0.04));
        double[] sw = new double[7];
        sea.swellAt(b.getX(), b.getY(), T0 + 10_000, DEEP, sw);
        assertThat(sw[4]).as("steep").isGreaterThan(Surfing.LATE_WIPEOUT_SLOPE);
        assertThat(sw[6]).as("unbroken in deep water").isZero();
        b.setSpeed(1.3);
        b.setJumpLatch(2);
        new Surfing().step(b, sea, DEEP, T0 + 10_000, DT);
        assertThat(b.getSurfState()).isEqualTo(Surfing.PADDLE);
        assertThat(b.getSurfNote()).isEqualTo("late");
    }

    @Test
    void aPaddlerWhoIsTooSlowIsLeftBehind() {
        SeaState sea = sea(1.33);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.5));
        run.boat.setThrottle(0);
        run.boat.setJumpLatch(2);
        run.tick();
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
        assertThat(run.boat.getSurfNote()).isEqualTo("slow");
        for (int i = 0; i < 20 * 15; i++) {
            run.tick();
        }
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
    }

    @Test
    void tooEarlyAndTooLateTheWavePassesUnder() {
        SeaState sea = sea(1.33);
        Run early = new Run(sea, surfer(VesselClass.SURFING, 0));
        early.boat.setY(faceAt(sea, early.now, 0.95));
        early.boat.setSpeed(1.3);
        early.boat.setJumpLatch(2);
        early.tick();
        assertThat(early.boat.getSurfNote()).isEqualTo("early");
        assertThat(early.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
        Run late = new Run(sea, surfer(VesselClass.SURFING, 0));
        late.boat.setY(faceAt(sea, late.now, 0.02));
        late.boat.setSpeed(1.3);
        late.boat.setJumpLatch(2);
        late.tick();
        assertThat(late.boat.getSurfNote()).isEqualTo("late");
        assertThat(late.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
    }

    @Test
    void aLatePopUpOnASteepBreakingFaceIsAWipeout() {
        SeaState sea = sea(1.33);
        SeaState.Depths shallow = (x, y) -> 0.2;
        BoatState b = surfer(VesselClass.SURFING, faceAt(sea, T0 + 10_000, 0.04, shallow));
        b.setSpeed(1.3);
        b.setJumpLatch(2);
        new Surfing().step(b, sea, shallow, T0 + 10_000, DT);
        assertThat(b.getSurfState()).isEqualTo(Surfing.WIPEOUT);
    }

    @Test
    void smallWavesCannotBeCaught() {
        SeaState sea = sea(0.25);
        double[] sw = new double[7];
        sea.swellAt(0, 0, T0 + 10_000, DEEP, sw);
        assertThat(sw[5]).isLessThan(Surfing.MIN_WAVE_M);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.4));
        run.boat.setSpeed(1.3);
        run.boat.setJumpLatch(2);
        run.tick();
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
        assertThat(run.boat.getSurfNote()).isEqualTo("small");
    }

    @Test
    void wavesNearASurfSpotAreBiggerAndBreakWhileTheOpenSeaIsUnchanged() {
        SeaState plain = sea(1.33);
        SeaState spotted = sea(1.33);
        spotted.setSpots(java.util.List.of(new double[] {0, 100, 10}));
        long now = T0 + 10_000;
        double[] a = new double[7];
        double[] b = new double[7];
        // Far away: identical surface.
        assertThat(spotted.heightAt(3, 0, now, DEEP)).isEqualTo(plain.heightAt(3, 0, now, DEEP));
        // On the rim the swell is boosted well over the plain sea.
        double maxPlain = 0;
        double maxSpot = 0;
        double maxBreak = 0;
        for (double y = 85; y <= 115; y += 0.05) {
            plain.swellAt(0, y, now, DEEP, a);
            spotted.swellAt(0, y, now, DEEP, b);
            maxPlain = Math.max(maxPlain, a[5]);
            maxSpot = Math.max(maxSpot, b[5]);
            maxBreak = Math.max(maxBreak, b[6]);
        }
        assertThat(maxSpot).isGreaterThan(2 * maxPlain);
        assertThat(maxBreak).isGreaterThan(0.8);
        assertThat(plain.swellAt(0, 100, now, DEEP, a)).isTrue();
        assertThat(a[6]).isZero();
        // On the reef's top the wave has broken down.
        spotted.swellAt(0, 100, now, DEEP, b);
        assertThat(b[5]).isLessThan(maxSpot / 2);
    }

    @Test
    void aSurferPaddlesSlowly() {
        Run run = new Run(sea(1.33), surfer(VesselClass.SURFING, 0));
        run.boat.setThrottle(1);
        run.boat.setHeading(0);
        for (int i = 0; i < 20 * 20; i++) {
            run.tick();
            assertThat(run.boat.getSpeed()).isLessThanOrEqualTo(1.5 * Surfing.PADDLE_MAX + 1e-9);
        }
        assertThat(run.boat.getSpeed()).isGreaterThan(0.8);
    }

    /** Seconds a foil rider stays up on flat water, pumping or not. */
    private static double flightSeconds(boolean pump) {
        SeaState flat = new SeaState();
        flat.update(T0, 90, 5, 0.01, 4.31, true); // frozen: a flat sea
        BoatState b = surfer(VesselClass.FOILSURFING, 0);
        b.setSurfState(Surfing.RIDING);
        b.setSpeed(2.4);
        b.setFoilLift(1);
        Run run = new Run(flat, b);
        double up = 0;
        for (int i = 0; i < 20 * 120; i++) {
            run.boat.setAirLift(pump && (i % 16) < 3 ? 1 : 0); // a stroke every 0.8 s
            run.tick();
            if (!Surfing.RIDING.equals(run.boat.getSurfState()) || !Surfing.flying(run.boat)) {
                break;
            }
            up += DT;
        }
        return up;
    }

    @Test
    void theFoilStaysUpLongerWithPumping() {
        double coasting = flightSeconds(false);
        double pumping = flightSeconds(true);
        assertThat(coasting).isGreaterThan(2).isLessThan(30);
        assertThat(pumping).isGreaterThan(coasting + 20);
    }

    @Test
    void theFoilTouchesDownWhenTooSlow() {
        SeaState flat = new SeaState();
        flat.update(T0, 90, 5, 0.01, 4.31, true);
        BoatState b = surfer(VesselClass.FOILSURFING, 0);
        b.setSurfState(Surfing.RIDING);
        b.setSpeed(0.7);
        b.setFoilLift(1);
        Run run = new Run(flat, b);
        for (int i = 0; i < 20 * 5; i++) {
            run.tick();
        }
        assertThat(Surfing.flying(run.boat)).isFalse();
    }

    @Test
    void aNoseDiveOnASteepFaceIsAWipeoutAndThenThePaddlingResumes() {
        SeaState sea = sea(5.5);
        Run run = new Run(sea, surfer(VesselClass.SURFING, 0));
        run.boat.setY(faceAt(sea, run.now, 0.5));
        run.boat.setSurfState(Surfing.RIDING);
        run.boat.setSurfSince(run.now - 5_000); // riding a while, past the drop-in: now pointed straight down
        run.boat.setSpeed(3);
        boolean wiped = false;
        for (int i = 0; i < 20 * 5 && !wiped; i++) {
            run.tick();
            wiped = Surfing.WIPEOUT.equals(run.boat.getSurfState());
        }
        assertThat(wiped).isTrue();
        for (int i = 0; i < 20 * 4; i++) {
            run.tick();
        }
        assertThat(run.boat.getSurfState()).isEqualTo(Surfing.PADDLE);
    }
}
