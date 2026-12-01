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

/** The outboard: lowered / raised, on / off, gets a keelboat home through a calm. */
class EngineTest {

    private static LakeWeatherDto calm(long now) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "calm", 90, 0.2, 0.2, 1015, 0, 18, 0.1, 0, 0, 40,
            0.05, 2, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static ControlInput engine(boolean down, boolean on, double throttle) {
        return new ControlInput("user-1", 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false, down, on, throttle);
    }

    private static double motorFor(VesselClass vessel, ControlInput input, int ticks) {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(vessel);
        boat.setX(3);
        boat.setY(3);
        boat.setHeading(270); // straight into the (light) wind
        boat.setAnchored(false);
        long now = 1_000_000;
        for (int t = 0; t < ticks; t++) {
            world.updateControls(input);
            boat.setY(3);
            boat.setHeading(270);
            world.tick(now, calm(now));
            now += 50;
        }
        return boat.getSpeed();
    }

    @Test
    void outboardMotorsAKeelboatThroughACalmEvenHeadToWind() {
        assertThat(motorFor(VesselClass.SLOOP, engine(true, true, 1), 200)).isGreaterThan(1.0);
        assertThat(motorFor(VesselClass.SLOOP, engine(true, true, 0.5), 200)).isBetween(0.4, 0.9);
        assertThat(motorFor(VesselClass.SLOOP, engine(true, true, 0), 200)).as("neutral").isLessThan(0.1);
    }

    @Test
    void theEngineOnlyRunsLoweredAndBoardsHaveNone() {
        assertThat(motorFor(VesselClass.SLOOP, engine(false, true, 1), 200)).as("raised").isLessThan(0.1);
        assertThat(motorFor(VesselClass.SLOOP, engine(true, false, 1), 200)).as("off").isLessThan(0.1);
        assertThat(VesselClass.KITE.hasEngine()).isFalse();
        assertThat(VesselClass.WINDSURF.hasEngine()).isFalse();
        assertThat(VesselClass.OMEGA.hasEngine()).isTrue();
    }
}
