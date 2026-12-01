package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Jet ski: throttle and handlebar, no sails; shallow draught; light in a collision. */
class JetSkiTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;

    private static LakeWeatherDto weather(long now, double knots, double waveHeight) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            waveHeight, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    /** A jet ski afloat in the open strip along the lake edge, heading +x, anchor up. */
    private static BoatState jetSki(LakeWorld world) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(VesselClass.JETSKI);
        boat.setX(6);
        boat.setY(3);
        boat.setHeading(0);
        boat.setAnchored(false);
        return boat;
    }

    private static ControlInput helm(double handlebar, double throttle) {
        return new ControlInput(ID, handlebar, 0, 0, false, 0, 0, false, false, false, 0, 0, false, false, false,
            throttle);
    }

    private static long run(LakeWorld world, long from, int ticks, double knots, double waves, ControlInput input) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            world.updateControls(input);
            world.tick(now, weather(now, knots, waves));
            now += 50;
        }
        return now;
    }

    @Test
    void theThrottleDrivesItWithoutAnyWind() {
        LakeWorld world = lake();
        BoatState boat = jetSki(world);
        run(world, T0, 80, 0.2, 0.1, helm(0, 1));
        assertThat(boat.getSpeed()).as("near top speed after four seconds").isGreaterThan(5.5)
            .isLessThanOrEqualTo(VesselClass.JETSKI.maxSpeed());
        assertThat(boat.isPlaning()).isTrue();
        assertThat(boat.getX()).as("ran along its heading").isGreaterThan(20);
        assertThat(boat.getHeel()).as("upright going straight").isCloseTo(0, org.assertj.core.data.Offset.offset(0.5));
    }

    @Test
    void closingTheThrottleLetsItGlideToAStop() {
        LakeWorld world = lake();
        BoatState boat = jetSki(world);
        long now = run(world, T0, 80, 0.2, 0.1, helm(0, 1));
        double fast = boat.getSpeed();
        now = run(world, now, 10, 0.2, 0.1, helm(0, 0));
        assertThat(boat.getSpeed()).as("still gliding half a second later").isBetween(fast * 0.5, fast * 0.95);
        run(world, now, 200, 0.2, 0.1, helm(0, 0));
        assertThat(boat.getSpeed()).as("and stopped in the end").isLessThan(0.1);
        assertThat(boat.isPlaning()).isFalse();
    }

    @Test
    void itSteersWithTheJetSoItBarelyTurnsWithTheThrottleClosed() {
        LakeWorld a = lake();
        BoatState powered = jetSki(a);
        long now = run(a, T0, 40, 0.2, 0.1, helm(0, 0.6));
        double before = powered.getHeading();
        run(a, now, 20, 0.2, 0.1, helm(1, 0.6));
        double poweredTurn = Math.abs(KiteFlight.wrap(powered.getHeading() - before));

        LakeWorld b = lake();
        BoatState coasting = jetSki(b);
        now = run(b, T0, 40, 0.2, 0.1, helm(0, 0.6));
        before = coasting.getHeading();
        run(b, now, 20, 0.2, 0.1, helm(1, 0));
        double coastingTurn = Math.abs(KiteFlight.wrap(coasting.getHeading() - before));

        assertThat(poweredTurn).as("a second of full lock under power").isGreaterThan(40);
        assertThat(coastingTurn).as("off the throttle").isLessThan(poweredTurn * 0.4);
    }

    @Test
    void itLeansIntoTheTurn() {
        LakeWorld world = lake();
        BoatState boat = jetSki(world);
        long now = run(world, T0, 60, 0.2, 0.1, helm(0, 0.8));
        now = run(world, now, 16, 0.2, 0.1, helm(1, 0.8)); // handlebar to starboard
        assertThat(boat.getHeel()).as("leans to starboard in a turn to starboard").isGreaterThan(8);
        run(world, now, 16, 0.2, 0.1, helm(-1, 0.8));
        assertThat(boat.getHeel()).as("and over to port").isLessThan(-8);
        assertThat(boat.isCapsized()).isFalse();
    }

    @Test
    void reverseBrakesAndThenBacksItUpSlowly() {
        LakeWorld world = lake();
        BoatState boat = jetSki(world);
        long now = run(world, T0, 60, 0.2, 0.1, helm(0, 1));
        double x = boat.getX();
        now = run(world, now, 60, 0.2, 0.1, helm(0, -1));
        assertThat(boat.isReversing()).isTrue();
        assertThat(boat.getSpeed()).as("slow astern").isBetween(0.2, 0.75);
        double stopped = boat.getX();
        assertThat(stopped).as("braked within a few lengths").isLessThan(x + 8);
        run(world, now, 40, 0.2, 0.1, helm(0, -1));
        assertThat(boat.getX()).as("backing up").isLessThan(stopped);
    }

    @Test
    void aChopSlowsItDown() {
        LakeWorld flat = lake();
        BoatState a = jetSki(flat);
        run(flat, T0, 120, 3, 0.1, helm(0, 1));
        LakeWorld rough = lake();
        BoatState b = jetSki(rough);
        run(rough, T0, 120, 3, 2.0, helm(0, 1));
        assertThat(b.getSpeed()).isLessThan(a.getSpeed() * 0.9);
    }

    @Test
    void theAnchorHoldsItAndTheSnapshotCarriesTheThrottle() {
        LakeWorld world = lake();
        BoatState boat = jetSki(world);
        boat.setAnchored(true);
        double x = boat.getX();
        ControlInput anchored = new ControlInput(ID, 0, 0, 0, true, 0, 0, false, false, false, 0, 0, false, false,
            false, 1);
        long now = T0;
        BoatStateDto dto = null;
        for (int t = 0; t < 40; t++) {
            world.updateControls(anchored);
            dto = world.tick(now, weather(now, 6, 0.2)).boats().get(0);
            now += 50;
        }
        assertThat(boat.getX()).as("held by the anchor").isEqualTo(x);
        assertThat(dto.vessel()).isEqualTo("jetski");
        assertThat(dto.throttle()).isEqualTo(1.0);
        assertThat(dto.anchored()).isTrue();
        assertThat(dto.rigDown()).as("no board fields").isNull();
        assertThat(dto.engineDown()).as("no outboard fields").isNull();

        world.fire(ID, "port", 1.0);
        assertThat(world.tick(now, weather(now, 6, 0.2)).projectiles()).as("unarmed").isEmpty();
    }

    @Test
    void itRidesOverALagoonBarThatGroundsAKeelboat() {
        LakeWorld world = null;
        for (long seed = 1; seed < 60 && world == null; seed++) {
            LakeWorld w = new LakeWorld("lake", "Test", LakeSize.MEDIUM, seed, 90.0, false);
            if (!w.lagoonsForTest().isEmpty()) {
                world = w;
            }
        }
        assertThat(world).isNotNull();
        double[] lagoon = world.lagoonsForTest().get(0);
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(VesselClass.JETSKI);
        boat.setX(lagoon[0]);
        boat.setY(lagoon[1]);
        boat.setAnchored(false);
        long now = T0;
        for (int t = 0; t < 20; t++) {
            world.updateControls(helm(0, 0));
            world.tick(now);
            now += 50;
        }
        assertThat(world.inShoalForTest(boat.getX(), boat.getY())).as("stays in the lagoon").isTrue();
        assertThat(boat.getHealth()).isEqualTo(100.0);
    }

    @Test
    void rammingAYachtHurtsTheJetSkiNotTheYacht() {
        LakeWorld world = lake();
        BoatState ski = jetSki(world);
        world.addBoat("yacht", "Jacht");
        BoatState yacht = world.boatForTest("yacht");
        yacht.setX(ski.getX() + 1.0);
        yacht.setY(ski.getY());
        yacht.setHeading(90);
        yacht.setAnchored(true);
        ski.setSpeed(5);
        world.updateControls(helm(0, 1));
        world.tick(T0, weather(T0, 2, 0.1));
        world.tick(T0 + 50, weather(T0 + 50, 2, 0.1));
        assertThat(yacht.getHealth()).as("barely dented").isGreaterThan(60);
        assertThat(ski.getHealth()).as("the light hull takes it").isLessThan(yacht.getHealth());
    }

    @Test
    void aNewJetSkiLaunchesFromAHarbourAtAnchor() {
        LakeWorld world = lake();
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        world.chooseVessel(ID, VesselClass.JETSKI);
        world.tick(T0, weather(T0, 6, 0.2));
        assertThat(boat.getVessel()).isEqualTo(VesselClass.JETSKI);
        assertThat(boat.isAnchored()).isTrue();
        assertThat(world.isLandForTest(boat.getX(), boat.getY())).isFalse();
        assertThat(VesselClass.fromId("jetski", null)).isEqualTo(VesselClass.JETSKI);
        assertThat(VesselClass.JETSKI.armed()).isFalse();
    }
}
