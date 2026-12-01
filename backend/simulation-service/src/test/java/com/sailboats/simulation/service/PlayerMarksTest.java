package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.MarkDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.weather.WeatherFeed;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Buoys the players drop: ten private ones (1..10, seen only by their owner)
 * and three shared ones (I..III, seen by everyone); on water only; gone when
 * the player leaves the lake.
 */
class PlayerMarksTest {

    private static final String ALA = "user-1";
    private static final String OLA = "user-2";
    private static final long T0 = 1_000_000;

    private static LakeWorld lake() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.SMALL, 42L, 90.0, false);
        world.addBoat(ALA, "Ala");
        world.addBoat(OLA, "Ola");
        return world;
    }

    /** The k-th spot of open water along the lake edge (the edge is always water), to the mm like a mark. */
    private static double[] water(LakeWorld world, int k) {
        double x = Math.round((1.0 + k * 0.7) * 1000) / 1000.0;
        double y = 0.8;
        assertThat(world.isLandForTest(x, y)).as("water at %s, %s", x, y).isFalse();
        return new double[] {x, y};
    }

    /** A spot well inside an island (land around it too). */
    private static double[] land(LakeWorld world) {
        double w = LakeSize.SMALL.getWorldWidth();
        double h = LakeSize.SMALL.getWorldHeight();
        for (double y = 1; y < h - 1; y += 0.25) {
            for (double x = 1; x < w - 1; x += 0.25) {
                if (world.isLandForTest(x, y) && world.isLandForTest(x + 0.2, y) && world.isLandForTest(x - 0.2, y)
                    && world.isLandForTest(x, y + 0.2) && world.isLandForTest(x, y - 0.2)) {
                    return new double[] {x, y};
                }
            }
        }
        throw new AssertionError("no island on the test lake");
    }

    private static void place(LakeWorld world, String owner, boolean shared, double[] spot) {
        world.placeMark(owner, shared, spot[0], spot[1]);
    }

    private static List<MarkDto> mine(LakeWorld world, String owner) {
        return world.markBoard().mineOf(owner).marks();
    }

    private static List<MarkDto> sharedOf(LakeWorld world, String owner) {
        return world.markBoard().shared().stream().filter(m -> m.ownerId().equals(owner)).toList();
    }

    @Test
    void privateMarksAreNumberedOneToTenAndAnEleventhReplacesTheOldest() {
        LakeWorld world = lake();
        for (int k = 0; k < 10; k++) {
            place(world, ALA, false, water(world, k));
        }
        world.tick(T0);
        List<MarkDto> ten = mine(world, ALA);
        assertThat(ten).extracting(MarkDto::number).containsExactly(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
        assertThat(ten).allSatisfy(m -> {
            assertThat(m.shared()).isFalse();
            assertThat(m.ownerId()).isEqualTo(ALA);
        });
        String oldest = ten.get(0).id();

        double[] spot = water(world, 11);
        place(world, ALA, false, spot);
        world.tick(T0 + 50);
        List<MarkDto> after = mine(world, ALA);
        assertThat(after).hasSize(10);
        assertThat(after).extracting(MarkDto::id).doesNotContain(oldest);
        MarkDto newest = after.get(0); // number 1 was freed by the oldest
        assertThat(newest.number()).isEqualTo(1);
        assertThat(newest.x()).isEqualTo(spot[0]);
        assertThat(after).extracting(MarkDto::number).doesNotHaveDuplicates();
        assertThat(world.markBoard().shared()).as("private marks are never shared").isEmpty();
    }

    @Test
    void aFreedNumberIsTakenFirst() {
        LakeWorld world = lake();
        for (int k = 0; k < 4; k++) {
            place(world, ALA, false, water(world, k));
        }
        world.tick(T0);
        MarkDto third = mine(world, ALA).get(2);
        world.removeMark(ALA, third.id());
        place(world, ALA, false, water(world, 5));
        world.tick(T0 + 50);
        assertThat(mine(world, ALA)).extracting(MarkDto::number).containsExactly(1, 2, 3, 4);
        assertThat(mine(world, ALA).get(2).id()).isNotEqualTo(third.id());
    }

    @Test
    void sharedMarksAreNumberedOneToThreeAndAFourthMovesTheOldestKeepingItsNumber() {
        LakeWorld world = lake();
        for (int k = 0; k < 3; k++) {
            place(world, ALA, true, water(world, k));
        }
        world.tick(T0);
        List<MarkDto> three = sharedOf(world, ALA);
        assertThat(three).extracting(MarkDto::number).containsExactly(1, 2, 3);
        assertThat(three).allSatisfy(m -> {
            assertThat(m.shared()).isTrue();
            assertThat(m.ownerName()).isEqualTo("Ala");
        });
        MarkDto first = three.get(0);

        double[] spot = water(world, 6);
        place(world, ALA, true, spot);
        world.tick(T0 + 50);
        List<MarkDto> moved = sharedOf(world, ALA);
        assertThat(moved).hasSize(3);
        MarkDto one = moved.get(0);
        assertThat(one.number()).isEqualTo(1);
        assertThat(one.id()).as("the same buoy, moved").isEqualTo(first.id());
        assertThat(one.x()).isEqualTo(spot[0]);
        assertThat(one.y()).isEqualTo(spot[1]);

        // The next one moves II (now the oldest), not I again.
        place(world, ALA, true, water(world, 8));
        world.tick(T0 + 100);
        List<MarkDto> again = sharedOf(world, ALA);
        assertThat(again.get(0).x()).isEqualTo(spot[0]);
        assertThat(again.get(1).x()).isEqualTo(water(world, 8)[0]);
        assertThat(again.get(2).x()).isEqualTo(three.get(2).x());

        // Every player has their own I..III.
        place(world, OLA, true, water(world, 9));
        world.tick(T0 + 150);
        assertThat(sharedOf(world, OLA)).singleElement().satisfies(m -> {
            assertThat(m.number()).isEqualTo(1);
            assertThat(m.ownerName()).isEqualTo("Ola");
        });
        assertThat(world.markBoard().mineOf(ALA).marks()).as("shared marks are not private").isEmpty();
    }

    @Test
    void spotsOnLandOutsideTheLakeOrNotANumberAreIgnored() {
        LakeWorld world = lake();
        double w = LakeSize.SMALL.getWorldWidth();
        double h = LakeSize.SMALL.getWorldHeight();
        double[] land = land(world);
        world.placeMark(ALA, false, land[0], land[1]);
        world.placeMark(ALA, true, land[0], land[1]);
        world.placeMark(ALA, false, -0.5, 1.0);
        world.placeMark(ALA, false, 1.0, h + 0.5);
        world.placeMark(ALA, false, w + 0.01, 1.0);
        world.placeMark(ALA, false, Double.NaN, 1.0);
        world.placeMark(ALA, false, 1.0, Double.NaN);
        world.placeMark(ALA, false, Double.POSITIVE_INFINITY, 1.0);
        world.placeMark(ALA, false, 1.0, null); // half a spot
        world.tick(T0);
        assertThat(world.markBoard().shared()).isEmpty();
        assertThat(mine(world, ALA)).isEmpty();

        // The very edge of the lake is still inside it.
        world.placeMark(ALA, false, 0.0, 0.0);
        world.tick(T0 + 50);
        assertThat(mine(world, ALA)).singleElement().satisfies(m -> assertThat(m.x()).isEqualTo(0.0));
    }

    @Test
    void lagoonWaterTakesAMark() {
        LakeWorld world = null;
        for (long seed = 1; seed < 60 && world == null; seed++) {
            LakeWorld w = new LakeWorld("lake", "Test", LakeSize.MEDIUM, seed, 90.0, false);
            if (!w.lagoonsForTest().isEmpty()) {
                world = w;
            }
        }
        assertThat(world).isNotNull();
        double[] lagoon = world.lagoonsForTest().get(0);
        assertThat(world.inShoalForTest(lagoon[0], lagoon[1])).isTrue();
        world.addBoat(ALA, "Ala");
        world.placeMark(ALA, true, lagoon[0], lagoon[1]);
        world.tick(T0);
        assertThat(world.markBoard().shared()).hasSize(1);
    }

    @Test
    void withoutASpotTheMarkGoesOverTheSideOfTheBoat() {
        LakeWorld world = lake();
        BoatState boat = world.boatForTest(ALA);
        boat.setX(3.14159);
        boat.setY(0.9);
        world.placeMark(ALA, false, null, null);
        world.placeMark(ALA, true, null, null);
        world.tick(T0);
        MarkDto own = mine(world, ALA).get(0);
        assertThat(own.x()).as("rounded like the boats").isEqualTo(3.142);
        assertThat(own.y()).isEqualTo(0.9);
        assertThat(sharedOf(world, ALA)).singleElement().satisfies(m -> assertThat(m.x()).isEqualTo(3.142));
    }

    @Test
    void aPlayerRemovesAndClearsOnlyTheirOwnMarks() {
        LakeWorld world = lake();
        place(world, ALA, false, water(world, 0));
        place(world, ALA, false, water(world, 1));
        place(world, ALA, true, water(world, 2));
        place(world, ALA, true, water(world, 3));
        place(world, OLA, true, water(world, 4));
        world.tick(T0);
        MarkDto alasShared = sharedOf(world, ALA).get(0);
        MarkDto olasShared = sharedOf(world, OLA).get(0);

        world.removeMark(OLA, alasShared.id()); // not hers
        world.removeMark(ALA, olasShared.id()); // not hers either
        world.tick(T0 + 50);
        assertThat(world.markBoard().shared()).hasSize(3);

        world.removeMark(ALA, alasShared.id());
        world.removeMark(ALA, mine(world, ALA).get(0).id());
        world.tick(T0 + 100);
        assertThat(sharedOf(world, ALA)).hasSize(1);
        assertThat(mine(world, ALA)).hasSize(1);

        place(world, ALA, false, water(world, 5));
        world.clearMarks(ALA, false);
        world.tick(T0 + 150);
        assertThat(mine(world, ALA)).isEmpty();
        assertThat(sharedOf(world, ALA)).as("clearing private keeps the shared ones").hasSize(1);

        world.clearMarks(ALA, true);
        world.tick(T0 + 200);
        assertThat(sharedOf(world, ALA)).isEmpty();
        assertThat(sharedOf(world, OLA)).as("only her own").hasSize(1);
    }

    @Test
    void marksSurviveARespawnAndAVesselSwitch() {
        LakeWorld world = lake();
        place(world, ALA, false, water(world, 0));
        place(world, ALA, true, water(world, 1));
        world.tick(T0);
        MarkBoard before = world.markBoard();

        BoatState boat = world.boatForTest(ALA);
        boat.setSunk(true);
        boat.setSunkAt(T0 - 10_000);
        world.tick(T0 + 50); // respawns
        assertThat(boat.isSunk()).isFalse();
        world.chooseVessel(ALA, VesselClass.OMEGA);
        world.tick(T0 + 100);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.OMEGA);

        assertThat(world.markBoard()).as("untouched").isSameAs(before);
        assertThat(mine(world, ALA)).hasSize(1);
        assertThat(sharedOf(world, ALA)).hasSize(1);
    }

    @Test
    void marksGoWhenThePlayerLeavesTheLake() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        EngineTicks ticks = new EngineTicks(engine);
        String lakeA = engine.createAndJoinLake(ALA, LakeSize.SMALL, false, 90.0, "A", null);
        assertThat(engine.joinExistingLake(OLA, lakeA)).isEqualTo(lakeA);
        assertThat(engine.joinExistingLake("user-3", lakeA)).isEqualTo(lakeA);
        LakeWorld a = engine.worldForTest(lakeA);
        for (String player : List.of(ALA, OLA, "user-3")) {
            engine.placeMark(player, false, null, null);
            engine.placeMark(player, true, null, null);
        }
        ticks.step();
        assertThat(a.markBoard().shared()).hasSize(3);

        // A lake change: Ala's marks stay behind no more.
        String lakeB = engine.createAndJoinLake(ALA, LakeSize.SMALL, false, 90.0, "B", null);
        ticks.step();
        assertThat(a.markBoard().shared()).extracting(MarkDto::ownerId).containsExactlyInAnyOrder(OLA, "user-3");
        assertThat(a.markBoard().mineOf(ALA)).isEqualTo(MarkBoard.Mine.NONE);
        assertThat(engine.worldForTest(lakeB).markBoard().shared()).as("nothing follows her").isEmpty();

        // Removed after the reconnect grace: the same.
        engine.removeBoat(OLA);
        ticks.step();
        assertThat(a.markBoard().shared()).extracting(MarkDto::ownerId).containsExactly("user-3");
        assertThat(a.markBoard().mineOf(OLA).marks()).isEmpty();
        assertThat(a.markBoard().mineOf("user-3").marks()).hasSize(1);
    }

    @Test
    void versionsMoveOnlyWithTheMarksTheyCover() {
        LakeWorld world = lake();
        world.tick(T0);
        MarkBoard empty = world.markBoard();
        assertThat(empty.sharedVersion()).isZero();
        assertThat(empty.mineOf(ALA).version()).isZero();

        place(world, ALA, false, water(world, 0));
        world.tick(T0 + 50);
        MarkBoard one = world.markBoard();
        assertThat(one.sharedVersion()).as("a private mark is nobody else's business").isZero();
        assertThat(one.mineOf(ALA).version()).isPositive();
        assertThat(one.mineOf(OLA).version()).isZero();

        world.tick(T0 + 100);
        assertThat(world.markBoard()).as("no change, the same board").isSameAs(one);

        place(world, OLA, true, water(world, 1));
        world.tick(T0 + 150);
        MarkBoard two = world.markBoard();
        assertThat(two.sharedVersion()).isPositive();
        assertThat(two.mineOf(ALA).version()).isEqualTo(one.mineOf(ALA).version());

        // Removing a mark that is not there changes nothing.
        world.removeMark(ALA, "mark-nope");
        world.clearMarks(OLA, false);
        world.tick(T0 + 200);
        assertThat(world.markBoard()).isSameAs(two);
    }

    @Test
    void numbersStayWithinTheLimitsWhateverTheOrder() {
        PlayerMarks marks = new PlayerMarks();
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < 25; i++) {
            ids.add(marks.place(ALA, "Ala", false, i, 1).id());
            if (i % 4 == 3) {
                marks.remove(ALA, ids.get(i - 2));
            }
            marks.place(ALA, "Ala", true, i, 2);
        }
        MarkBoard board = marks.board();
        assertThat(board.mineOf(ALA).marks()).hasSizeLessThanOrEqualTo(PlayerMarks.PRIVATE_MAX)
            .extracting(MarkDto::number).doesNotHaveDuplicates().allSatisfy(n -> assertThat(n).isBetween(1, 10));
        assertThat(board.shared()).hasSize(PlayerMarks.SHARED_MAX)
            .extracting(MarkDto::number).containsExactly(1, 2, 3);
    }
}
