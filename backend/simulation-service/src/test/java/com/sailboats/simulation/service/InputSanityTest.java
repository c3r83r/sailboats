package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Hostile or broken client input must never reach the physics as NaN / Infinity. */
class InputSanityTest {

    private static LakeWeatherDto weather(long now) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "breezy", 90, 9, 11, 1012, 0, 18, 0.3, 0, 0, 40,
            0.6, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    @Test
    void nonFiniteControlValuesAreClampedForEveryVessel() {
        double[] bad = {Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, 1e308, -1e308};
        for (VesselClass vessel : VesselClass.values()) {
            LakeWorld world = new LakeWorld("lake", "Test", LakeSize.MEDIUM, 3L, 90.0, false);
            world.addBoat("user-1", "Ala");
            BoatState boat = world.boatForTest("user-1");
            boat.setVessel(vessel);
            boat.setAnchored(false);
            long now = 1_000_000;
            for (int t = 0; t < 60; t++) {
                double v = bad[t % bad.length];
                world.updateControls(new ControlInput("user-1", v, v, v, false, v, v, t % 7 == 0, t % 5 == 0,
                    t % 3 == 0, v, v, t % 2 == 0, true, true, v));
                world.tick(now, weather(now));
                now += 50;
            }
            double[] values = {boat.getX(), boat.getY(), boat.getHeading(), boat.getSpeed(), boat.getHeel(),
                boat.getRudder(), boat.getSailTrim(), boat.getHeelLoad(), boat.getRake(), boat.getKiteAngle(),
                boat.getKiteElevation(), boat.getKiteHeading(), boat.getKiteSteer(), boat.getKiteShift(),
                boat.getJumpZ(), boat.getJumpVz(), boat.getThrottle(), boat.getWalkInput()};
            for (double value : values) {
                assertThat(Double.isFinite(value)).as("%s: %s", vessel, java.util.Arrays.toString(values)).isTrue();
            }
        }
    }

    @Test
    void switchingVesselClearsJumpWalkKiteAndEngineState() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.MEDIUM, 3L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(VesselClass.KITE);
        boat.setAirborne(true);
        boat.setJumpZ(4);
        boat.setWalking(true);
        boat.setSwimming(true);
        boat.setKiteShift(20);
        boat.setEngineOn(true);
        boat.setEngineDown(true);
        world.chooseVessel("user-1", VesselClass.SLOOP);
        world.tick(1_000_000, weather(1_000_000));
        assertThat(boat.getVessel()).isEqualTo(VesselClass.SLOOP);
        assertThat(boat.isAirborne()).isFalse();
        assertThat(boat.getJumpZ()).isZero();
        assertThat(boat.isWalking()).isFalse();
        assertThat(boat.isSwimming()).isFalse();
        assertThat(boat.getKiteShift()).isZero();
        assertThat(boat.isEngineOn()).isFalse();
        assertThat(boat.isEngineDown()).isFalse();
    }
}
