package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.weather.WeatherFeed;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class SimulationEngineTest {

    @Test
    void fillsSmallLakeToCapacityThenOpensAnother() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        int capacity = LakeSize.SMALL.getCapacity();
        Set<String> lakes = new HashSet<>();
        for (int i = 0; i <= capacity; i++) {
            lakes.add(engine.assignBoat("user-" + i, "P" + i));
        }
        assertThat(lakes).hasSize(2);
        assertThat(engine.listLakeSummaries())
            .extracting(SimulationEngine.LakeSummary::boats)
            .containsExactlyInAnyOrder(capacity, 1);
    }

    @Test
    void concurrentJoinsNeverOverflowALake() throws Exception {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        int players = 40;
        ExecutorService pool = Executors.newFixedThreadPool(8);
        CountDownLatch start = new CountDownLatch(1);
        for (int i = 0; i < players; i++) {
            String id = "user-" + i;
            pool.submit(() -> {
                start.await();
                return engine.assignBoat(id, id);
            });
        }
        start.countDown();
        pool.shutdown();
        assertThat(pool.awaitTermination(5, TimeUnit.SECONDS)).isTrue();

        assertThat(engine.listLakeSummaries())
            .allSatisfy(lake -> assertThat(lake.boats()).isLessThanOrEqualTo(lake.capacity()));
        assertThat(engine.listLakeSummaries().stream().mapToInt(SimulationEngine.LakeSummary::boats).sum())
            .isEqualTo(players);
    }

    @Test
    void joiningAFullLakeKeepsThePlayerWhereTheyAre() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        String full = null;
        for (int i = 0; i < LakeSize.SMALL.getCapacity(); i++) {
            full = engine.assignBoat("user-" + i, "P" + i);
        }
        String own = engine.createAndJoinLake("user-x", LakeSize.MEDIUM, false, 90.0, "Mój", null);
        assertThat(engine.joinExistingLake("user-x", full)).isEqualTo(own);
        assertThat(engine.lakeOf("user-x")).isEqualTo(own);
    }

    @Test
    void lastHumanLeavingRemovesTheLake() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        engine.assignBoat("user-1", "A");
        assertThat(engine.listLakeSummaries()).hasSize(1);
        engine.removeBoat("user-1");
        assertThat(engine.listLakeSummaries()).isEmpty();
        assertThat(engine.isAssigned("user-1")).isFalse();
    }

    @Test
    void lakeListIsPublishedAboutOncePerSecond() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        engine.assignBoat("user-1", "A");
        List<SimulationEngine.TickResult> results = new ArrayList<>();
        engine.addTickListener(results::add);
        engine.tick();
        engine.tick(); // same millisecond window -> skipped as a catch-up burst
        assertThat(results).hasSize(1);
        assertThat(results.get(0).lakes()).hasSize(1);
        assertThat(results.get(0).snapshots()).hasSize(1);
    }

    /** A jet ski at full throttle on its own large lake, and the snapshots the engine publishes. */
    private static final class Rig {
        final SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        final List<SimulationEngine.TickResult> results = new ArrayList<>();
        final String lake;
        final com.sailboats.simulation.model.BoatState boat;
        long nanos = 1_000_000_000L;
        long wall = 1_700_000_000_000L;

        Rig() {
            lake = engine.createAndJoinLake("user-1", LakeSize.LARGE, false, 90.0, "Test", null);
            engine.addTickListener(results::add);
            boat = engine.worldForTest(lake).boatForTest("user-1");
            boat.setVessel(com.sailboats.simulation.model.VesselClass.JETSKI);
            boat.setAnchored(false);
            boat.setX(10);
            boat.setY(3);
            boat.setHeading(0);
        }

        /** Advances both clocks by {@code ms} and runs the scheduler once. */
        void runAfter(long ms) {
            nanos += ms * 1_000_000L;
            wall += ms;
            engine.updateControls(new ControlInput("user-1", 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false,
                false, false, 1));
            engine.tick(nanos, wall);
        }

        long lastStamp() {
            return results.get(results.size() - 1).snapshots().get(lake).serverTime();
        }

        double lastX() {
            return results.get(results.size() - 1).snapshots().get(lake).boats().get(0).x();
        }
    }

    @Test
    void snapshotsAreStampedWithTheSimulationClockNotTheMomentTheRunStarted() {
        Rig rig = new Rig();
        for (int i = 0; i < 40; i++) {
            rig.runAfter(50); // up to speed
        }
        rig.boat.setSpeed(5.0);
        rig.boat.setX(10);
        long t0 = rig.lastStamp();
        // Runs that start 30 ms late, then on time again: every snapshot is still
        // exactly one 50 ms step on, with one step of travel in it.
        long[] gaps = {50, 80, 20, 50, 74, 26, 50};
        long stamp = t0;
        double x = rig.boat.getX();
        for (long gap : gaps) {
            int before = rig.results.size();
            rig.runAfter(gap);
            assertThat(rig.results).hasSize(before + 1);
            assertThat(rig.lastStamp() - stamp).as("after a %d ms gap", gap).isEqualTo(50);
            stamp = rig.lastStamp();
            double moved = rig.lastX() - x;
            assertThat(moved / 0.05).as("speed from one step").isBetween(4.5, 7.0);
            x = rig.lastX();
        }
    }

    @Test
    void aStalledRunCatchesUpTheStepsItMissedAndTheBurstAfterItDoesNothing() {
        Rig rig = new Rig();
        for (int i = 0; i < 40; i++) {
            rig.runAfter(50);
        }
        long t0 = rig.lastStamp();
        double x0 = rig.lastX();
        double speed = rig.boat.getSpeed();
        int before = rig.results.size();
        rig.runAfter(160); // a 110 ms stall (GC, CPU taken by the other services)
        assertThat(rig.results).hasSize(before + 1);
        assertThat(rig.lastStamp() - t0).as("three steps in one run").isEqualTo(150);
        assertThat((rig.lastX() - x0) / speed).as("three steps of travel").isCloseTo(0.15,
            org.assertj.core.data.Offset.offset(0.02));
        rig.runAfter(1); // scheduleAtFixedRate fires the missed runs back to back
        rig.runAfter(1);
        assertThat(rig.results).as("nothing left to do").hasSize(before + 1);
        rig.runAfter(38);
        assertThat(rig.lastStamp() - t0).as("and on time again").isEqualTo(200);
    }

    @Test
    void aVeryLongStallIsNotReplayedButTheClockResyncs() {
        Rig rig = new Rig();
        rig.runAfter(50);
        long t0 = rig.lastStamp();
        double x0 = rig.lastX();
        rig.runAfter(3000); // host suspended
        assertThat(rig.lastStamp()).as("back on the wall clock").isEqualTo(rig.wall);
        assertThat(rig.lastStamp() - t0).isGreaterThan(2000);
        assertThat(Math.abs(rig.lastX() - x0)).as("one step, not sixty").isLessThan(0.6);
    }

    @Test
    void controlsAreAppliedOnTheNextTick() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.SMALL, 42L, 90.0, false);
        world.addBoat("user-1", "A");
        world.updateControls(new ControlInput("user-1", 0.5, 0.8, 0.3, false));
        world.updateControls(new ControlInput("user-1", 2.0, Double.NaN, 0.3, false)); // latest wins, clamped
        BoatStateDto boat = world.tick(System.currentTimeMillis()).boats().get(0);
        assertThat(boat.rudder()).isEqualTo(1.0);
        assertThat(boat.sailTrim()).isEqualTo(0.0);
        assertThat(boat.anchored()).isFalse();
    }

    @Test
    void fireRespectsCooldownEvenWhenSpammed() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.SMALL, 42L, 90.0, false);
        world.addBoat("user-1", "A");
        for (int i = 0; i < 10; i++) {
            world.fire("user-1", "port", 1.0);
        }
        // One broadside = two cannonballs; the other nine orders hit the cooldown.
        // (Collect ids over a few ticks: a ball may already have hit a shore.)
        Set<String> ids = new HashSet<>();
        long now = System.currentTimeMillis();
        for (int t = 0; t < 3; t++) {
            world.tick(now + t * 50L).projectiles().forEach(p -> ids.add(p.id()));
        }
        assertThat(ids).hasSizeLessThanOrEqualTo(2);
    }

    @Test
    void sanitizeNameStripsControlCharsAndTruncates() {
        assertThat(SimulationEngine.sanitizeName(null)).isEqualTo(SimulationEngine.DEFAULT_BOAT_NAME);
        assertThat(SimulationEngine.sanitizeName("  \u0007 ")).isEqualTo(SimulationEngine.DEFAULT_BOAT_NAME);
        assertThat(SimulationEngine.sanitizeName("a".repeat(50))).hasSize(20);
    }
}
