package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import org.junit.jupiter.api.Test;

/** Changing craft: in place when the new one fits there, else from the harbour; the same craft back to port on request. */
class VesselChangeTest {

    private static final long T0 = 1_000_000;
    /** Open water along the top edge of this lake (deep, clear of land: FoilTest flies foils here). */
    private static final double X = 60;
    private static final double Y = 4.5;

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState boatAt(LakeWorld world, VesselClass vessel, double x, double y, double heading) {
        world.addBoat("p", "Ala");
        BoatState boat = world.boatForTest("p");
        boat.setVessel(vessel);
        boat.setX(x);
        boat.setY(y);
        boat.setHeading(heading);
        boat.setAnchored(false);
        return boat;
    }

    private static LakeWorld lakeWithLagoon() {
        for (long seed = 1; seed < 60; seed++) {
            LakeWorld world = new LakeWorld("lake", "Test", LakeSize.MEDIUM, seed, 90.0, false);
            if (!world.lagoonsForTest().isEmpty()) {
                return world;
            }
        }
        throw new AssertionError("no MEDIUM lake with a lagoon in 60 seeds");
    }

    @Test
    void hereTheNewCraftIsLaunchedWhereThePlayerWasOnTheSameHeading() {
        LakeWorld world = lake();
        BoatState boat = boatAt(world, VesselClass.SLOOP, X, Y, 123);
        world.chooseVessel("p", VesselClass.WINDSURF, LakeWorld.Launch.HERE);
        BoatStateDto dto = world.tick(T0).boats().get(0);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.WINDSURF);
        assertThat(boat.getX()).isCloseTo(X, within(0.2));
        assertThat(boat.getY()).isCloseTo(Y, within(0.2));
        assertThat(boat.getHeading()).isCloseTo(123, within(1.0));
        assertThat(dto.vesselNote()).isEqualTo(LakeWorld.VESSEL_NOTE_HERE);
    }

    @Test
    void aKeelThatDoesNotFitOnALagoonShoalIsLaunchedFromPortAndTheDeckIsTold() {
        LakeWorld world = lakeWithLagoon();
        double[] lagoon = world.lagoonsForTest().get(0);
        assertThat(world.inShoalForTest(lagoon[0], lagoon[1])).isTrue();
        BoatState boat = boatAt(world, VesselClass.WINDSURF, lagoon[0], lagoon[1], 0);
        world.chooseVessel("p", VesselClass.SCHOONER, LakeWorld.Launch.HERE);
        BoatStateDto dto = world.tick(T0).boats().get(0);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.SCHOONER);
        assertThat(world.inShoalForTest(boat.getX(), boat.getY())).as("not on the bar").isFalse();
        assertThat(Math.hypot(boat.getX() - lagoon[0], boat.getY() - lagoon[1])).isGreaterThan(1.0);
        assertThat(dto.vesselNote()).isEqualTo(LakeWorld.VESSEL_NOTE_HARBOUR);
    }

    @Test
    void aWreckIsTowedToPortEvenWhenAskedForInPlace() {
        LakeWorld world = lake();
        BoatState boat = boatAt(world, VesselClass.SLOOP, X, Y, 0);
        boat.setSunk(true);
        world.chooseVessel("p", VesselClass.WINDSURF, LakeWorld.Launch.HERE);
        BoatStateDto dto = world.tick(T0).boats().get(0);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.WINDSURF);
        assertThat(boat.isSunk()).isFalse();
        assertThat(Math.hypot(boat.getX() - X, boat.getY() - Y)).isGreaterThan(1.0);
        assertThat(dto.vesselNote()).isEqualTo(LakeWorld.VESSEL_NOTE_HARBOUR);
    }

    @Test
    void theSameCraftChangesNothingByDefaultButTheHarbourButtonTakesItBackToPort() {
        LakeWorld world = lake();
        BoatState boat = boatAt(world, VesselClass.SLOOP, X, Y, 0);
        world.chooseVessel("p", VesselClass.SLOOP, LakeWorld.Launch.DEFAULT);
        world.tick(T0);
        assertThat(Math.hypot(boat.getX() - X, boat.getY() - Y)).isLessThan(0.2);
        world.chooseVessel("p", VesselClass.SLOOP, LakeWorld.Launch.HERE);
        world.tick(T0 + 50);
        assertThat(Math.hypot(boat.getX() - X, boat.getY() - Y)).as("already that craft, here").isLessThan(0.2);
        world.chooseVessel("p", VesselClass.SLOOP, LakeWorld.Launch.HARBOUR);
        BoatStateDto dto = world.tick(T0 + 100).boats().get(0);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.SLOOP);
        assertThat(Math.hypot(boat.getX() - X, boat.getY() - Y)).as("back in port").isGreaterThan(2.0);
        assertThat(dto.vesselNote()).isNull();
    }
}
