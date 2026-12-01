package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BuoyDto;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.weather.WeatherFeed;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Mega and giga lakes: game constants that scale with the area, and a lake that
 * keeps its players, bots and health buoys together instead of scattering them
 * over kilometres of open water.
 */
class ArchipelagoLakeTest {

    private static LakeWorld giga(boolean bots) {
        return new LakeWorld("giga", "Giga", LakeSize.GIGA, 4242L, 90.0, bots);
    }

    private static double distance(BoatState a, double x, double y) {
        return Math.hypot(a.getX() - x, a.getY() - y);
    }

    @Test
    void newcomersJoinNearThePlayersAlreadyThere() {
        LakeWorld world = giga(false);
        world.addBoat("user-0", "A");
        for (int i = 1; i < 12; i++) {
            world.addBoat("user-" + i, "P" + i);
            BoatState boat = world.boatForTest("user-" + i);
            double nearest = Double.MAX_VALUE;
            for (int k = 0; k < i; k++) {
                BoatState other = world.boatForTest("user-" + k);
                nearest = Math.min(nearest, distance(boat, other.getX(), other.getY()));
            }
            assertThat(nearest).as("user-%d joins near someone", i).isLessThan(45);
            assertThat(world.isLandForTest(boat.getX(), boat.getY())).isFalse();
        }
    }

    @Test
    void botsAppearNearThePlayersUpToTheSizeCap() {
        LakeWorld world = giga(true);
        world.addBoat("user-0", "A");
        world.addBoat("user-1", "B");
        world.tick(1_000_000);
        SimulationSnapshotDto snap = world.tick(1_000_050);
        List<com.sailboats.common.dto.BoatStateDto> bots = snap.boats().stream().filter(b -> b.bot()).toList();
        assertThat(bots).hasSize(2); // one per human
        for (var bot : bots) {
            double nearest = snap.boats().stream().filter(b -> !b.bot())
                .mapToDouble(h -> Math.hypot(h.x() - bot.x(), h.y() - bot.y())).min().orElseThrow();
            assertThat(nearest).as("bot %s near a player", bot.name()).isLessThan(100);
        }
        for (int i = 2; i < 30; i++) {
            world.addBoat("user-" + i, "P" + i);
        }
        assertThat(world.tick(1_000_100).boats().stream().filter(b -> b.bot()).count()).isEqualTo(10);
        LakeWorld mega = new LakeWorld("mega", "Mega", LakeSize.MEGA, 7L, 90.0, true);
        for (int i = 0; i < 20; i++) {
            mega.addBoat("user-" + i, "P" + i);
        }
        assertThat(mega.tick(1_000_000).boats().stream().filter(b -> b.bot()).count()).isEqualTo(8);
        LakeWorld large = new LakeWorld("large", "Duży", LakeSize.LARGE, 7L, 90.0, true);
        for (int i = 0; i < 20; i++) {
            large.addBoat("user-" + i, "P" + i);
        }
        assertThat(large.tick(1_000_000).boats().stream().filter(b -> b.bot()).count()).as("LARGE unchanged")
            .isEqualTo(5);
    }

    @Test
    void healthBuoysSpawnNearThePlayersScaleWithThemAndAreTakenBackWhenNobodyIsNear() {
        LakeWorld world = giga(false);
        world.addBoat("user-0", "A");
        BoatState a = world.boatForTest("user-0");
        long now = System.currentTimeMillis();
        for (int t = 0; t < 40; t++) {
            world.tick(now);
            now += 5_000;
        }
        List<BuoyDto> buoys = world.tick(now).buoys();
        assertThat(buoys).as("three per player").hasSize(3);
        for (BuoyDto b : buoys) {
            assertThat(distance(a, b.x(), b.y())).isBetween(20.0, 125.0);
        }
        world.addBoat("user-1", "B");
        world.addBoat("user-2", "C");
        for (int t = 0; t < 40; t++) {
            world.tick(now);
            now += 5_000;
        }
        assertThat(world.tick(now).buoys()).hasSize(9);
        // Everyone sails off to the other end of the lake: the old buoys go, new ones follow.
        double farX = a.getX() > 1260 ? 200 : 2300;
        for (int i = 0; i < 3; i++) {
            BoatState b = world.boatForTest("user-" + i);
            b.setX(farX + i * 3);
            b.setY(700);
        }
        for (int t = 0; t < 60; t++) {
            world.tick(now);
            now += 5_000;
        }
        List<BuoyDto> after = world.tick(now).buoys();
        assertThat(after).hasSize(9);
        for (BuoyDto b : after) {
            assertThat(distance(a, b.x(), b.y())).isLessThan(400);
        }
    }

    @Test
    void aSunkBoatRelaunchesFromTheHarbourNearestToWhereItSank() {
        LakeWorld world = giga(false);
        world.addBoat("user-0", "A");
        BoatState boat = world.boatForTest("user-0");
        List<double[]> docks = world.docksForTest();
        assertThat(docks).hasSizeGreaterThan(10);
        for (int k = 0; k < docks.size(); k += 7) {
            double[] dock = docks.get(k);
            boat.setX(dock[0] + 6);
            boat.setY(dock[1] + 6);
            boat.setSunk(true);
            boat.setSunkAt(0);
            world.tick(System.currentTimeMillis());
            assertThat(boat.isSunk()).isFalse();
            double[] nearest = docks.stream()
                .min(java.util.Comparator.comparingDouble(d -> Math.hypot(d[0] - dock[0] - 6, d[1] - dock[1] - 6)))
                .orElseThrow();
            assertThat(distance(boat, nearest[0], nearest[1])).as("relaunched at harbour %d", k).isLessThan(2.5);
        }
    }

    /** One tick thread runs every lake at 20 Hz: a full GIGA lake must cost little of it. */
    @Test
    void aFullGigaLakeTicksInAFewMilliseconds() {
        LakeWorld world = giga(true);
        for (int i = 0; i < LakeSize.GIGA.getCapacity(); i++) {
            world.addBoat("user-" + i, "P" + i);
        }
        long now = 1_000_000;
        for (int t = 0; t < 40; t++) { // warm-up
            world.tick(now);
            now += 50;
        }
        for (int i = 0; i < LakeSize.GIGA.getCapacity(); i++) {
            world.updateControls(new ControlInput("user-" + i, 0.2, 0.9, 0.6, false, 0, 0, false, false, false, 0, 0,
                false, false, false, 0));
        }
        long start = System.nanoTime();
        int ticks = 200;
        for (int t = 0; t < ticks; t++) {
            world.tick(now);
            now += 50;
        }
        double ms = (System.nanoTime() - start) / 1e6 / ticks;
        assertThat(world.tick(now).boats()).hasSize(70);
        assertThat(ms).as("ms per tick, 60 players + 10 bots on GIGA").isLessThan(10);
    }

    @Test
    void theEngineCreatesMegaAndGigaLakes() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        engine.assignBoat("user-1", "A");
        String mega = engine.createAndJoinLake("user-1", LakeSize.MEGA, true, 90.0, null, null);
        assertThat(engine.lakeOf("user-1")).isEqualTo(mega);
        String giga = engine.createAndJoinLake("user-1", LakeSize.GIGA, false, null, " ", null);
        assertThat(engine.listLakeSummaries()).singleElement().satisfies(lake -> {
            assertThat(lake.id()).isEqualTo(giga);
            assertThat(lake.size()).isEqualTo("GIGA");
            assertThat(lake.name()).isEqualTo("Giga akwen");
            assertThat(lake.capacity()).isEqualTo(60);
        });
        assertThat(LakeSize.fromString("mega", LakeSize.SMALL)).isEqualTo(LakeSize.MEGA);
        assertThat(LakeSize.fromString(" Giga ", LakeSize.SMALL)).isEqualTo(LakeSize.GIGA);
        assertThat(engine.worldForTest(giga).weatherRequest().width()).isEqualTo(2520.0);
    }
}
