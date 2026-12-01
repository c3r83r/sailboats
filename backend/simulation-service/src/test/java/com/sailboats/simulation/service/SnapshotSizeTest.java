package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import org.junit.jupiter.api.Test;

/** Snapshots go out 20 times a second: vessel-specific fields only where they apply. */
class SnapshotSizeTest {

    private final ObjectMapper json = new ObjectMapper();

    @Test
    void aKeelboatCarriesNoBoardFieldsAndStaysSmall() throws Exception {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        String sloop = json.writeValueAsString(world.tick(1_000_000).boats().get(0));
        assertThat(sloop).doesNotContain("kite", "rake", "airborne", "jump", "walking");
        assertThat(sloop.length()).as(sloop).isLessThan(420);
    }

    @Test
    void aKiteCarriesItsWindowButNoEngine() throws Exception {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(VesselClass.KITE);
        String kite = json.writeValueAsString(world.tick(1_000_000).boats().get(0));
        assertThat(kite).contains("\"kiteAngle\"", "\"kiteHeading\"", "\"rigDown\"").doesNotContain("engine", "throttle");
    }
}
