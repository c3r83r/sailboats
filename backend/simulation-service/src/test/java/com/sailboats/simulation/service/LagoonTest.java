package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Lagoons: boards ride and launch there, keelboats run aground on the bar. */
class LagoonTest {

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
    void keelboatsRunAgroundOnTheBarButBoardsStayInTheLagoon() {
        LakeWorld world = lakeWithLagoon();
        double[] lagoon = world.lagoonsForTest().get(0);
        world.addBoat("sloop", "Jacht");
        world.addBoat("board", "Deska");
        BoatState sloop = world.boatForTest("sloop");
        BoatState board = world.boatForTest("board");
        board.setVessel(VesselClass.WINDSURF);
        for (BoatState b : List.of(sloop, board)) {
            b.setX(lagoon[0]);
            b.setY(lagoon[1]);
            b.setAnchored(false);
            b.setSpeed(0);
        }
        board.setY(lagoon[1] + 0.3); // not on top of each other
        long now = 1_000_000;
        for (int t = 0; t < 20; t++) {
            world.tick(now);
            now += 50;
        }
        assertThat(world.inShoalForTest(board.getX(), board.getY())).as("board rides the lagoon").isTrue();
        assertThat(world.boardStandsForTest(board.getX(), board.getY())).as("knee-deep").isTrue();
        assertThat(world.inShoalForTest(sloop.getX(), sloop.getY())).as("sloop pushed off the bar").isFalse();
    }

    @Test
    void boardsLaunchFromALagoon() {
        LakeWorld world = lakeWithLagoon();
        world.addBoat("board", "Deska");
        BoatState board = world.boatForTest("board");
        world.chooseVessel("board", VesselClass.KITE);
        world.tick(1_000_000);
        assertThat(board.getVessel()).isEqualTo(VesselClass.KITE);
        assertThat(world.inShoalForTest(board.getX(), board.getY())).isTrue();
        assertThat(board.isAnchored()).isFalse();
    }
}
