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

/** Ballasted keelboats heel and round up but never capsize; dinghies do (podręcznik s. 12, 39). */
class StabilityTest {

    private static LakeWeatherDto gale(long now) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "gale", 90, 14, 14, 990, 0, 14, 0.9, 0.3, 0, 20,
            1.5, 5, new CloudLayersDto(0.3, 0.4, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    /** A hurricane: 26 game knots (65 kn on the HUD) gusting 35, a 13 m sea. */
    private static LakeWeatherDto hurricane(long now) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "hurricane", 90, 26, 35, 960, 0, 10, 1.0, 0.9, 0.3, 18,
            13.4, 9.3, new CloudLayersDto(0.5, 0.9, 0), List.of(), List.of("hurricane"));
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    @Test
    void aHurricaneKeepsEveryBoatInOnePiece() {
        // Bots and a player in every kind of vessel, a minute of hurricane.
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, true);
        VesselClass[] vessels = VesselClass.values();
        for (int i = 0; i < vessels.length; i++) {
            world.addBoat("user-" + i, "Gracz " + i);
            BoatState boat = world.boatForTest("user-" + i);
            boat.setVessel(vessels[i]);
            boat.setAnchored(false);
        }
        long now = 1_000_000;
        for (int t = 0; t < 1200; t++) {
            for (int i = 0; i < vessels.length; i++) {
                world.updateControls(new ControlInput("user-" + i, (t / 100 % 2 == 0 ? 1 : -1) * 0.5, 1.0, 0.8, false));
            }
            var snap = world.tick(now, hurricane(now));
            now += 50;
            assertThat(snap.boats()).isNotEmpty().allSatisfy(b -> {
                assertThat(Double.isFinite(b.x()) && Double.isFinite(b.y())).as("%s position", b.boatId()).isTrue();
                assertThat(Double.isFinite(b.speed()) && Double.isFinite(b.heading())).as("%s speed", b.boatId())
                    .isTrue();
            });
        }
        for (VesselClass v : new VesselClass[] {VesselClass.SLOOP, VesselClass.SCHOONER}) {
            int i = java.util.Arrays.asList(vessels).indexOf(v);
            assertThat(world.boatForTest("user-" + i).isCapsized()).as(v.name()).isFalse();
        }
    }

    /** Sheeted in hard on a beam reach in a gale, for {@code ticks}. */
    private static BoatState overpressed(VesselClass vessel, int ticks) {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(vessel);
        boat.setAnchored(false);
        long now = 1_000_000;
        for (int t = 0; t < ticks; t++) {
            boat.setX(3);
            boat.setY(3);
            world.updateControls(new ControlInput("user-1", 0, 1.0, 1.0, false));
            world.tick(now, gale(now));
            now += 50;
        }
        return boat;
    }

    @Test
    void ballastedKeelboatsLieOverAndRoundUpButNeverCapsize() {
        for (VesselClass v : new VesselClass[] {VesselClass.SLOOP, VesselClass.SCHOONER}) {
            BoatState boat = overpressed(v, 400);
            assertThat(boat.isCapsized()).as(v.name()).isFalse();
            assertThat(Math.abs(boat.getHeel())).as(v.name() + " heel").isLessThan(65);
        }
    }

    @Test
    void anOverpressedDinghyCapsizes() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(VesselClass.OMEGA);
        boat.setAnchored(false);
        boolean capsized = false;
        long now = 1_000_000;
        for (int t = 0; t < 400 && !capsized; t++) {
            boat.setX(3);
            boat.setY(3);
            boat.setHeading(0);
            world.updateControls(new ControlInput("user-1", 0, 1.0, 1.0, false));
            world.tick(now, gale(now));
            now += 50;
            capsized = boat.isCapsized();
        }
        assertThat(capsized).isTrue();
        // Righted: the heeling load is dropped so it does not go straight back over.
        for (int t = 0; t < 120; t++) {
            world.tick(now, gale(now));
            now += 50;
        }
        assertThat(boat.isCapsized()).isFalse();
        assertThat(boat.getHeelLoad()).isZero();
    }

    @Test
    void aGybeWithTheMainLetOutInABreezeSlamsTheBoat() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(VesselClass.SLOOP);
        boat.setAnchored(false);
        long now = 1_000_000;
        // Running nearly dead downwind (wind blows toward +y, from 270) with the main eased.
        boat.setHeading(85);
        for (int t = 0; t < 120; t++) {
            boat.setX(3);
            boat.setY(3);
            world.updateControls(new ControlInput("user-1", 0, 0.8, 0.1, false));
            world.tick(now, gale(now));
            now += 50;
        }
        double before = boat.getSpeed();
        boat.setHeading(95); // across the wind: the boom swings over
        world.updateControls(new ControlInput("user-1", 0, 0.8, 0.1, false));
        world.tick(now, gale(now));
        assertThat(boat.getSpeed()).isLessThan(before * 0.7);
        assertThat(Math.abs(boat.getHeel())).isGreaterThan(20);
    }
}
