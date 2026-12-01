package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.LakeSize;
import org.junit.jupiter.api.Test;

class HarbourTest {

    private static LakeWorld lakeWithHarbour() {
        for (long seed = 1; seed < 50; seed++) {
            LakeWorld world = new LakeWorld("lake", "Port", LakeSize.MEDIUM, seed, 90.0, false);
            if (!world.docksForTest().isEmpty()) {
                return world;
            }
        }
        throw new AssertionError("no lake with a harbour");
    }

    @Test
    void anchoredBoatAtAQuayIsRepaired() {
        LakeWorld world = lakeWithHarbour();
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        double[] dock = world.docksForTest().get(0);
        boat.setX(dock[0]);
        boat.setY(dock[1]);
        boat.setAnchored(true);
        boat.setHealth(50);
        long now = System.currentTimeMillis();
        for (int t = 0; t < 100; t++) { // 5 s
            world.tick(now + t * 50L);
        }
        assertThat(boat.getHealth()).isBetween(65.0, 75.0); // ~4 HP/s
        assertThat(boat.isRepairing()).isTrue();
    }

    @Test
    void sunkBoatsRespawnNearAHarbour() {
        LakeWorld world = lakeWithHarbour();
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setSunk(true);
        boat.setSunkAt(0);
        world.tick(System.currentTimeMillis());
        assertThat(boat.isSunk()).isFalse();
        double nearest = world.docksForTest().stream()
            .mapToDouble(d -> Math.hypot(d[0] - boat.getX(), d[1] - boat.getY())).min().orElseThrow();
        assertThat(nearest).isLessThan(2.5);
    }
}
