package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.Foresail;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The headsails for the free courses: the drive they add, where, and who carries them. */
class ForesailTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    private static final double X = 60;
    private static final double Y = 4.5;

    private static LakeWeatherDto wind(long now, double knots) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            0.1, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    /** Steady speed after sailing a minute held on a course `offWind` deg off the wind (wind toward +y). */
    private static BoatState sail(VesselClass vessel, double offWind, double trim, double load, String foresail, boolean winged) {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setAnchored(false);
        long now = T0;
        for (int t = 0; t < 1200; t++) {
            boat.setX(X);
            boat.setY(Y);
            boat.setHeading((270 + offWind) % 360);
            world.updateControls(new ControlInput(ID, 0, trim, load, false, 0, 0, false, false, false, 0, 0, false,
                false, false, 0, foresail, winged));
            world.tick(now, wind(now, 6));
            now += 50;
        }
        return boat;
    }

    @Test
    void aSpinnakerCarriesTheSloopFasterDownwindThanTheJib() {
        double jib = sail(VesselClass.SLOOP, 175, 1.0, 0.1, null, true).getSpeed();
        BoatState spi = sail(VesselClass.SLOOP, 175, Foresail.SPINNAKER.maxTrim(), 0.1, "spinnaker", false);
        assertThat(spi.getForesail()).isEqualTo(Foresail.SPINNAKER);
        assertThat(spi.getSpeed()).isGreaterThan(jib * 1.15);
    }

    @Test
    void aBigHeadsailOnlyCountsOnItsOwnCourses() {
        // A spinnaker reported on a close reach: the extra drive does not count there.
        double jib = sail(VesselClass.SLOOP, 60, 1.0, 0.8, null, false).getSpeed();
        double spi = sail(VesselClass.SLOOP, 60, Foresail.SPINNAKER.maxTrim(), 0.8, "spinnaker", false).getSpeed();
        assertThat(spi).isCloseTo(jib, org.assertj.core.data.Offset.offset(0.05));
        // A code zero on a beam reach does.
        double code0 = sail(VesselClass.SCHOONER, 90, Foresail.CODE_ZERO.maxTrim(), 0.6, "code0", false).getSpeed();
        double plain = sail(VesselClass.SCHOONER, 90, 1.0, 0.6, null, false).getSpeed();
        assertThat(code0).isGreaterThan(plain * 1.08);
        assertThat(Foresail.GENNAKER.window(130)).isEqualTo(1.0);
        assertThat(Foresail.GENNAKER.window(178)).isZero();
        assertThat(Foresail.CODE_ZERO.window(50)).isCloseTo(0.5, org.assertj.core.data.Offset.offset(1e-9));
    }

    @Test
    void onlyTheBigBoatsCarryThemAndOnlyAJibGoesWingOnWing() {
        assertThat(Foresail.wardrobe(VesselClass.TRIMARAN)).contains(Foresail.GENNAKER, Foresail.CODE_ZERO);
        assertThat(Foresail.wardrobe(VesselClass.OMEGA)).containsExactly(Foresail.JIB);
        // An Omega asking for a spinnaker keeps its jib, and the drive stays capped at a jib's.
        BoatState omega = sail(VesselClass.OMEGA, 175, 1.3, 0.1, "spinnaker", true);
        assertThat(omega.getForesail()).isEqualTo(Foresail.JIB);
        assertThat(omega.getSailTrim()).isEqualTo(1.0);
        assertThat(omega.isWinged()).isTrue();
        // A gennaker cannot be poled out.
        BoatState genn = sail(VesselClass.LUXCAT, 150, 1.1, 0.3, "gennaker", true);
        assertThat(genn.isWinged()).isFalse();
    }

    @Test
    void theSnapshotShowsTheSailAndTheWingToEveryone() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(VesselClass.SLOOP);
        boat.setAnchored(false);
        world.updateControls(new ControlInput(ID, 0, 1.0, 0.1, false, 0, 0, false, false, false, 0, 0, false,
            false, false, 0, "genoa", true));
        BoatStateDto dto = world.tick(T0, wind(T0, 6)).boats().get(0);
        assertThat(dto.foresail()).isEqualTo("genoa");
        assertThat(dto.winged()).isTrue();
        world.updateControls(new ControlInput(ID, 0, 1.0, 0.1, false));
        dto = world.tick(T0 + 50, wind(T0 + 50, 6)).boats().get(0);
        assertThat(dto.foresail()).isNull();
        assertThat(dto.winged()).isNull();
    }
}
