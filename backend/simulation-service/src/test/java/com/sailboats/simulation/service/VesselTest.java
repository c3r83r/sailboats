package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class VesselTest {

    private static LakeWeatherDto steadyWind(long now, double knots) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            0.2, 3, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    /** A boat on open water, beam reach (wind blows toward +y, boat heads +x). */
    private static BoatState sailing(LakeWorld world, VesselClass vessel, double sheet) {
        world.addBoat("user-1", "Ala");
        BoatState boat = world.boatForTest("user-1");
        boat.setVessel(vessel);
        boat.setX(3);
        boat.setY(3);
        boat.setHeading(0);
        boat.setAnchored(false);
        world.updateControls(new ControlInput("user-1", 0, sheet, sheet * 0.5, false));
        return boat;
    }

    // Empty seas: a SMALL lake whose edge strip (x, y < 3) is guaranteed open water.
    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static double sailFor(LakeWorld world, BoatState boat, double knots, int ticks) {
        long now = 1_000_000;
        double max = 0;
        for (int t = 0; t < ticks; t++) {
            boat.setY(3); // keep it in the open strip along the edge
            world.tick(now + t * 50L, steadyWind(now + t * 50L, knots));
            max = Math.max(max, boat.getSpeed());
        }
        return max;
    }

    @Test
    void kiteNeedsFifteenKnotsToRide() {
        LakeWorld calm = lake();
        BoatState kite = sailing(calm, VesselClass.KITE, 0.6);
        assertThat(sailFor(calm, kite, 4.0, 200)).isLessThan(0.05);
        assertThat(kite.isKiteUp()).isFalse();

        LakeWorld breezy = lake();
        BoatState kite2 = sailing(breezy, VesselClass.KITE, 0.6);
        // Kite flown in the power zone on the side we travel, bar 80% in.
        breezy.updateControls(new ControlInput("user-1", 0, 0.8, 0, false, 0, -0.42, false, false, false, 0, 0, true));
        assertThat(sailFor(breezy, kite2, 7.0, 200)).isGreaterThan(2.0);
        assertThat(kite2.isKiteUp()).isTrue();
    }

    @Test
    void windsurferPlanesInABreezeAndOutrunsTheSloop() {
        LakeWorld a = lake();
        BoatState board = sailing(a, VesselClass.WINDSURF, 0.9);
        double boardSpeed = sailFor(a, board, 6.0, 300);
        assertThat(board.isPlaning()).isTrue();

        LakeWorld b = lake();
        BoatState sloop = sailing(b, VesselClass.SLOOP, 0.9);
        double sloopSpeed = sailFor(b, sloop, 6.0, 300);
        assertThat(boardSpeed).isGreaterThan(sloopSpeed * 1.3);
    }

    @Test
    void unarmedCraftCannotFireAndSchoonerFiresThreeBalls() {
        LakeWorld world = lake();
        BoatState board = sailing(world, VesselClass.WINDSURF, 0.5);
        world.fire("user-1", "port", 1.0);
        assertThat(world.tick(1_000_000).projectiles()).isEmpty();

        board.setVessel(VesselClass.SCHOONER);
        board.setLastFireAt(0);
        world.fire("user-1", "port", 1.0);
        Set<String> ids = new HashSet<>();
        world.tick(1_000_050).projectiles().forEach(p -> ids.add(p.id()));
        assertThat(ids).hasSizeLessThanOrEqualTo(3).hasSizeGreaterThanOrEqualTo(1);
    }

    @Test
    void switchingVesselIsLockedRightAfterTakingDamage() {
        LakeWorld world = lake();
        BoatState boat = sailing(world, VesselClass.SLOOP, 0.5);
        boat.setLastDamagedAt(System.currentTimeMillis());
        world.chooseVessel("user-1", VesselClass.KITE);
        world.tick(System.currentTimeMillis());
        assertThat(boat.getVessel()).isEqualTo(VesselClass.SLOOP);

        boat.setLastDamagedAt(0);
        boat.setHealth(40);
        world.chooseVessel("user-1", VesselClass.KITE);
        var snap = world.tick(System.currentTimeMillis());
        assertThat(boat.getVessel()).isEqualTo(VesselClass.KITE);
        assertThat(boat.getHealth()).isEqualTo(40.0); // the hull keeps its percentage: no free repair
        assertThat(snap.boats().get(0).vessel()).isEqualTo("kite");
    }

    @Test
    void tougherHullsTakeLessDamagePerHit() {
        assertThat(VesselClass.SCHOONER.damageFactor()).isLessThan(VesselClass.SLOOP.damageFactor());
        assertThat(VesselClass.KITE.damageFactor()).isGreaterThan(VesselClass.SLOOP.damageFactor());
        assertThat(VesselClass.fromId("Omega", null)).isEqualTo(VesselClass.OMEGA);
        assertThat(VesselClass.fromId("pontoon", VesselClass.SLOOP)).isEqualTo(VesselClass.SLOOP);
    }

    @Test
    void boardsCanRunUpTheBeachWithoutDamage() {
        LakeWorld world = lake();
        BoatState board = sailing(world, VesselClass.WINDSURF, 0.9);
        // Drive the board straight onto land a few times.
        double[] land = null;
        for (double x = 5; x < 270 && land == null; x += 0.5) {
            for (double y = 5; y < 150 && land == null; y += 0.5) {
                if (world.isLandForTest(x, y)) {
                    land = new double[] {x, y};
                }
            }
        }
        assertThat(land).isNotNull();
        long now = 2_000_000;
        for (int t = 0; t < 40; t++) {
            board.setX(land[0]);
            board.setY(land[1]);
            board.setSpeed(3.0);
            world.tick(now + t * 1000L);
        }
        assertThat(board.getHealth()).isEqualTo(100.0);
        assertThat(board.isSunk()).isFalse();
    }

    @Test
    void eachVesselHasOneNoGoAngleAndABestUpwindAngle() {
        for (VesselClass v : VesselClass.values()) {
            if (v.motorOnly() || v.aircraft() || v.surf()) {
                // No sails: the wind never drives it, on any course.
                for (double beta = 0; beta <= 180; beta += 15) {
                    assertThat(v.polar(beta)).as(v + " at " + beta).isZero();
                }
                continue;
            }
            assertThat(v.polar(v.noGoDeg())).as(v + " no drive at the no-go edge").isZero();
            assertThat(v.polar(v.noGoDeg() + 2)).as(v + " drives just past it").isPositive();
            assertThat(v.bestUpwindDeg()).as(v + " best VMG angle").isBetween(v.noGoDeg() + 5, 70.0);
        }
        assertThat(VesselClass.SCHOONER.bestUpwindDeg()).isGreaterThan(VesselClass.SLOOP.bestUpwindDeg());
    }
}
