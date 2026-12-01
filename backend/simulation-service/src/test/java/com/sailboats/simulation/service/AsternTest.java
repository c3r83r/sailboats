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

/**
 * The outboard's reverse gear: a keelboat backs up slowly, stern first; going
 * astern brakes her way first; the rudder works the other way round; the lake
 * edge, a shore and another hull stop a boat that backs into them.
 */
class AsternTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    private static final double CALM = 0.2;

    /** Wind blowing toward +y; flat water. */
    private static LakeWeatherDto weather(long now, double knots) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.1, 0, 0, 40,
            0.05, 2, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    /** A keelboat in the open strip along the lake edge, bow to +x (wind on the beam), anchor up, sails down. */
    private static BoatState boat(LakeWorld world, VesselClass vessel, double x) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(x);
        boat.setY(3);
        boat.setHeading(0);
        boat.setAnchored(false);
        return boat;
    }

    private static ControlInput helm(double rudder, double sheet, boolean engineDown, boolean engineOn, double throttle) {
        return new ControlInput(ID, rudder, sheet, sheet * 0.5, false, 0, 0, false, false, false, 0, 0, false,
            engineDown, engineOn, throttle);
    }

    /** Engine lowered and running, sails down, rudder amidships. */
    private static ControlInput motor(double throttle) {
        return helm(0, 0, true, true, throttle);
    }

    private static long run(LakeWorld world, long from, int ticks, double knots, ControlInput input) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            world.updateControls(input);
            world.tick(now, weather(now, knots));
            now += 50;
        }
        return now;
    }

    /** Signed speed along the bow: - = astern. */
    private static double way(BoatState boat) {
        return boat.isReversing() ? -boat.getSpeed() : boat.getSpeed();
    }

    @Test
    void fullAsternBacksEachKeelboatUpSlowlySternFirst() {
        for (VesselClass vessel : List.of(VesselClass.SLOOP, VesselClass.SCHOONER, VesselClass.OMEGA)) {
            LakeWorld world = lake();
            BoatState boat = boat(world, vessel, 20);
            run(world, T0, 300, CALM, motor(-1));
            assertThat(boat.isReversing()).as("%s making sternway", vessel).isTrue();
            assertThat(boat.getSpeed()).as("%s slowly: a fraction of its speed ahead", vessel)
                .isBetween(0.35 * vessel.motorSpeed(), 0.45 * vessel.motorSpeed());
            assertThat(boat.getX()).as("%s stern first, against its heading", vessel).isLessThan(20 - 4);
            assertThat(Math.abs(KiteFlight.wrap(boat.getHeading()))).as("%s holds its heading", vessel).isLessThan(0.5);

            LakeWorld half = lake();
            BoatState slower = boat(half, vessel, 20);
            run(half, T0, 300, CALM, motor(-0.5));
            assertThat(slower.isReversing()).isTrue();
            assertThat(slower.getSpeed()).as("%s half astern", vessel)
                .isCloseTo(boat.getSpeed() / 2, org.assertj.core.data.Offset.offset(0.03));
        }
    }

    @Test
    void asternBrakesFarHarderThanCoastingThenGathersSternway() {
        LakeWorld coastLake = lake();
        BoatState coasting = boat(coastLake, VesselClass.SLOOP, 6);
        long now = run(coastLake, T0, 100, CALM, motor(1));
        double full = coasting.getSpeed();
        assertThat(full).as("full ahead").isGreaterThan(1.2);
        run(coastLake, now, 40, CALM, motor(0));
        assertThat(coasting.getSpeed()).as("two seconds in neutral: she carries her way").isGreaterThan(0.4 * full);

        LakeWorld brakeLake = lake();
        BoatState braking = boat(brakeLake, VesselClass.SLOOP, 6);
        now = run(brakeLake, T0, 100, CALM, motor(1));
        double x = braking.getX();
        int ticks = 0;
        while (way(braking) > 0 && ticks < 200) {
            now = run(brakeLake, now, 1, CALM, motor(-1));
            ticks++;
        }
        assertThat(ticks * 0.05).as("seconds from full ahead to a stop").isBetween(1.0, 3.0);
        double stopX = braking.getX();
        assertThat(stopX - x).as("she stops within a boat length (1.5)").isLessThan(1.5);
        run(brakeLake, now, 60, CALM, motor(-1));
        assertThat(braking.isReversing()).as("then gathers sternway").isTrue();
        assertThat(braking.getSpeed()).isGreaterThan(0.8 * VesselClass.SLOOP.motorAsternSpeed());
        assertThat(braking.getX()).as("backing up").isLessThan(stopX - 0.5);
    }

    @Test
    void aheadStopsTheSternwayFirstThenDrivesHerAhead() {
        LakeWorld glideLake = lake();
        BoatState gliding = boat(glideLake, VesselClass.SLOOP, 20);
        long now = run(glideLake, T0, 200, CALM, motor(-1));
        run(glideLake, now, 10, CALM, motor(0));
        assertThat(way(gliding)).as("half a second in neutral: still backing").isLessThan(-0.3);

        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.SLOOP, 20);
        now = run(world, T0, 200, CALM, motor(-1));
        now = run(world, now, 10, CALM, motor(1));
        assertThat(Math.abs(way(boat))).as("full ahead kills the sternway at once").isLessThan(0.1);
        run(world, now, 40, CALM, motor(1));
        assertThat(boat.isReversing()).isFalse();
        assertThat(boat.getSpeed()).as("and drives her ahead").isGreaterThan(0.6);
    }

    @Test
    void asternTheRudderWorksTheOtherWayRoundAndWeaker() {
        // Ahead at the speed she backs up at full astern, the same starboard helm (45 deg).
        LakeWorld aheadLake = lake();
        BoatState ahead = boat(aheadLake, VesselClass.SLOOP, 20);
        double sameSpeed = VesselClass.SLOOP.motorAsternSpeed() / VesselClass.SLOOP.motorSpeed();
        long now = run(aheadLake, T0, 200, CALM, motor(sameSpeed));
        double aheadSpeed = ahead.getSpeed();
        double before = ahead.getHeading();
        run(aheadLake, now, 20, CALM, helm(0.75, 0, true, true, sameSpeed));
        double aheadTurn = KiteFlight.wrap(ahead.getHeading() - before);

        LakeWorld asternLake = lake();
        BoatState astern = boat(asternLake, VesselClass.SLOOP, 20);
        now = run(asternLake, T0, 200, CALM, motor(-1));
        assertThat(astern.isReversing()).isTrue();
        assertThat(astern.getSpeed()).isCloseTo(aheadSpeed, org.assertj.core.data.Offset.offset(0.02));
        before = astern.getHeading();
        run(asternLake, now, 20, CALM, helm(0.75, 0, true, true, -1));
        double asternTurn = KiteFlight.wrap(astern.getHeading() - before);

        assertThat(aheadTurn).as("ahead the bow follows the helm to starboard").isGreaterThan(20);
        assertThat(asternTurn).as("astern the bow swings to port (the stern to starboard)").isLessThan(-8);
        assertThat(-asternTurn).as("and the rudder bites less").isLessThan(0.7 * aheadTurn);
    }

    @Test
    void theRudderNeedsWayOnAstern() {
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.SLOOP, 20);
        long now = run(world, T0, 20, CALM, helm(0.75, 0, true, true, 0));
        assertThat(Math.abs(KiteFlight.wrap(boat.getHeading()))).as("dead in the water: no steering").isLessThan(0.01);
        now = run(world, now, 4, CALM, helm(0.75, 0, true, true, -1));
        double early = Math.abs(KiteFlight.wrap(boat.getHeading()));
        assertThat(early).as("hardly any as she starts to back").isLessThan(1.0);
        run(world, now, 60, CALM, helm(0.75, 0, true, true, -1));
        assertThat(KiteFlight.wrap(boat.getHeading())).as("but she answers once she has sternway").isLessThan(-20);
    }

    @Test
    void nothingHappensAsternWithTheEngineUpOrOffAndTheAnchorHolds() {
        List<ControlInput> idle = List.of(
            helm(0, 0, false, true, -1),  // raised (it cannot run up out of the water)
            helm(0, 0, true, false, -1),  // lowered, stopped
            helm(0, 0, false, false, -1));
        for (ControlInput input : idle) {
            LakeWorld world = lake();
            BoatState boat = boat(world, VesselClass.SLOOP, 20);
            run(world, T0, 200, CALM, input);
            assertThat(boat.isReversing()).isFalse();
            assertThat(boat.getSpeed()).isLessThan(0.01);
            assertThat(Math.abs(boat.getX() - 20)).as("only the faint drift").isLessThan(0.05);
        }
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.SLOOP, 20);
        boat.setAnchored(true);
        ControlInput anchored = new ControlInput(ID, 0, 0, 0, true, 0, 0, false, false, false, 0, 0, false,
            true, true, -1);
        run(world, T0, 100, 6, anchored);
        assertThat(boat.getX()).isEqualTo(20.0);
        assertThat(boat.getSpeed()).isZero();
        assertThat(boat.isReversing()).isFalse();
    }

    @Test
    void sailsNeverDriveHerAsternButAddUpWithTheEngine() {
        // A breeze on the beam: the sails alone, then the same sails with the engine full astern.
        LakeWorld sailLake = lake();
        BoatState sailing = boat(sailLake, VesselClass.SLOOP, 6);
        run(sailLake, T0, 200, 6, helm(0, 0.6, false, false, 0));
        LakeWorld bothLake = lake();
        BoatState both = boat(bothLake, VesselClass.SLOOP, 6);
        run(bothLake, T0, 200, 6, helm(0, 0.6, true, true, -1));
        assertThat(both.isReversing()).as("the sails keep her going ahead").isFalse();
        assertThat(both.getSpeed()).as("but slower by about the engine's pull astern")
            .isCloseTo(sailing.getSpeed() - VesselClass.SLOOP.motorAsternSpeed(), org.assertj.core.data.Offset.offset(0.15));

        // In a light air the engine wins, but she backs up slower than under the engine alone.
        LakeWorld lightLake = lake();
        BoatState light = boat(lightLake, VesselClass.SLOOP, 20);
        run(lightLake, T0, 300, 2, helm(0, 0.6, true, true, -1));
        assertThat(light.isReversing()).isTrue();
        assertThat(light.getSpeed()).isLessThan(VesselClass.SLOOP.motorAsternSpeed() - 0.2);

        // Backing, engine off and sails drawing: the sails stop her and drive her ahead, never astern.
        LakeWorld stopLake = lake();
        BoatState stopped = boat(stopLake, VesselClass.SLOOP, 20);
        long now = run(stopLake, T0, 200, 6, motor(-1));
        assertThat(stopped.isReversing()).isTrue();
        run(stopLake, now, 200, 6, helm(0, 0.6, true, false, 0));
        assertThat(stopped.isReversing()).isFalse();
        assertThat(stopped.getSpeed()).isGreaterThan(0.3);
    }

    @Test
    void backingIntoTheLakeEdgeLosesHerWayThereAndSheMotorsOffAgain() {
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.SLOOP, 0.8); // stern toward the edge at x = 0
        long now = run(world, T0, 120, CALM, motor(-1));
        assertThat(boat.getX()).as("held at the edge").isGreaterThanOrEqualTo(0.0).isLessThan(0.05);
        assertThat(boat.getSpeed()).as("the way she carried into the edge is gone").isLessThan(0.1);
        run(world, now, 40, CALM, motor(1));
        assertThat(boat.isReversing()).isFalse();
        assertThat(boat.getX()).as("and off she goes ahead").isGreaterThan(0.6);
    }

    @Test
    void backingOntoAShoreIsPushedOffAndScrapesTheHull() {
        LakeWorld world = lake();
        double[] shore = null;
        // Open water to the west of a shore: the sloop backs onto it, bow to the west.
        for (double y = 6; y < 140 && shore == null; y += 1) {
            for (double x = 8; x < 250 && shore == null; x += 0.25) {
                if (world.isLandForTest(x, y) && clearWater(world, x - 3, x - 0.25, y)) {
                    shore = new double[] {x, y};
                }
            }
        }
        assertThat(shore).as("a shore with open water west of it").isNotNull();
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setX(shore[0] - 1.5);
        boat.setY(shore[1]);
        boat.setHeading(180);
        boat.setAnchored(false);
        long now = T0;
        for (int t = 0; t < 160; t++) {
            world.updateControls(new ControlInput(ID, 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false,
                true, true, -1));
            world.tick(now, weather(now, CALM));
            now += 50;
            assertThat(world.isLandForTest(boat.getX(), boat.getY())).as("tick %d: never left on land", t).isFalse();
        }
        assertThat(boat.getX()).as("reached the shore").isGreaterThan(shore[0] - 0.9);
        assertThat(boat.getHealth()).as("the hull scraped").isLessThan(100.0);
        assertThat(boat.getSpeed()).as("stopped against it").isLessThan(VesselClass.SLOOP.motorAsternSpeed() * 0.8);
    }

    private static boolean clearWater(LakeWorld world, double fromX, double toX, double y) {
        for (double x = fromX; x <= toX; x += 0.25) {
            for (double dy = -1; dy <= 1; dy += 0.5) {
                if (world.isLandForTest(x, y + dy) || world.inShoalForTest(x, y + dy)) {
                    return false;
                }
            }
        }
        return true;
    }

    @Test
    void backingIntoAnotherBoatStopsAgainstItAndTheHitCounts() {
        LakeWorld world = lake();
        BoatState backing = boat(world, VesselClass.SLOOP, 20);
        world.addBoat("other", "Ola");
        BoatState other = world.boatForTest("other");
        other.setX(17.6); // astern of her, beam on
        other.setY(3);
        other.setHeading(90);
        other.setAnchored(true);
        long now = T0;
        double reach = 2 * VesselClass.SLOOP.collisionRadius();
        double minGap = Double.MAX_VALUE;
        double speedAtContact = -1;
        for (int t = 0; t < 120; t++) {
            world.updateControls(motor(-1));
            double before = backing.getSpeed();
            world.tick(now, weather(now, CALM));
            now += 50;
            double gap = Math.hypot(backing.getX() - other.getX(), backing.getY() - other.getY());
            minGap = Math.min(minGap, gap);
            if (speedAtContact < 0 && other.getHealth() < 100) {
                speedAtContact = before;
                assertThat(backing.getSpeed()).as("her stern stops against the other hull").isLessThan(0.1);
            }
        }
        assertThat(speedAtContact).as("she hit it backing at speed").isGreaterThan(0.3);
        assertThat(other.getHealth()).as("the hull she backed into took the hit").isLessThan(100.0);
        assertThat(backing.getHealth()).as("and so did her stern").isLessThan(100.0);
        assertThat(minGap).as("the hulls never pass through each other").isGreaterThan(reach - 0.1);
    }

    @Test
    void theSnapshotCarriesTheSignedThrottleAndTheSternway() {
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.SLOOP, 20);
        long now = run(world, T0, 100, CALM, motor(-0.5));
        BoatStateDto dto = world.tick(now, weather(now, CALM)).boats().get(0);
        assertThat(dto.throttle()).isEqualTo(-0.5);
        assertThat(dto.reversing()).isTrue();
        assertThat(dto.speed()).isPositive();

        now = run(world, now + 50, 100, CALM, motor(1));
        dto = world.tick(now, weather(now, CALM)).boats().get(0);
        assertThat(boat.isReversing()).isFalse();
        assertThat(dto.reversing()).as("omitted going ahead").isNull();
        assertThat(dto.throttle()).isEqualTo(1.0);
    }
}
