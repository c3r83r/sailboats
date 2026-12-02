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

/** Kite and sail sizes: the default for the wind, swapping only when stopped, pull and overpower scaling. */
class GearTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    private static final double RIDE_POS = -0.42;

    private static LakeWeatherDto weather(long now, double knots) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            0.2, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState board(LakeWorld world, VesselClass vessel, int gear) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(3);
        boat.setY(3);
        boat.setHeading(0);
        boat.setGearIdx(gear);
        boat.setGearKind(Gear.kind(vessel));
        return boat;
    }

    private static ControlInput kite(double bar) {
        return new ControlInput(ID, 0, bar, 0, false, 0, RIDE_POS, false, false, false, 0, 0, true);
    }

    /** Flies the kite for {@code ticks}; returns the highest pull seen (or -1 once the rider was yanked off). */
    private static double peakPull(BoatState boat, LakeWorld world, int ticks, double knots) {
        long now = T0;
        double peak = 0;
        for (int t = 0; t < ticks; t++) {
            world.updateControls(kite(1.0));
            boat.setY(3);
            world.tick(now, weather(now, knots));
            now += 50;
            peak = Math.max(peak, boat.getKitePull());
            if (boat.isCapsized()) {
                return -1;
            }
        }
        return peak;
    }

    @Test
    void theDefaultKiteSuitsTheWind() {
        VesselClass k = VesselClass.KITE;
        int light = Gear.defaultIndex(k, 8);
        int moderate = Gear.defaultIndex(k, 16);
        int strong = Gear.defaultIndex(k, 30);
        assertThat(light).as("a foil kite below ~13 kn").isGreaterThanOrEqualTo(Gear.LEI_KITES);
        assertThat(Gear.KITE_AREAS[light]).isGreaterThanOrEqualTo(21);
        assertThat(moderate).as("an inflatable one").isLessThan(Gear.LEI_KITES);
        assertThat(Gear.KITE_AREAS[moderate]).isBetween(9.0, 12.0);
        assertThat(Gear.KITE_AREAS[strong]).isLessThanOrEqualTo(4);
        assertThat(Gear.defaultIndex(VesselClass.ICE_KITE, 30)).isEqualTo(strong);
    }

    @Test
    void theDefaultSailSuitsTheWind() {
        VesselClass w = VesselClass.WINDSURF;
        assertThat(Gear.SAIL_AREAS[Gear.defaultIndex(w, 8)]).isEqualTo(11);
        assertThat(Gear.SAIL_AREAS[Gear.defaultIndex(w, 16)]).isBetween(5.8, 7.0);
        assertThat(Gear.SAIL_AREAS[Gear.defaultIndex(w, 30)]).isLessThanOrEqualTo(3.0);
    }

    @Test
    void launchingPicksASizeForARiggedCraftOnly() {
        LakeWorld world = lake();
        world.addBoat(ID, "Ala", VesselClass.KITE);
        BoatState boat = world.boatForTest(ID);
        assertThat(Gear.area(boat)).isGreaterThan(0);
        assertThat(boat.getGearKind()).isEqualTo(1);
        LakeWorld other = lake();
        other.addBoat(ID, "Ala");
        assertThat(Gear.has(other.boatForTest(ID).getVessel())).isFalse();
    }

    @Test
    void sizeChangesOnlyWhenStopped() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE, 6);
        boat.setSpeed(0);
        assertThat(Gear.request(boat, 7)).isTrue();
        assertThat(Gear.area(boat)).isEqualTo(10);
        boat.setSpeed(2.5);
        assertThat(Gear.request(boat, 3)).as("moving: ignored").isFalse();
        assertThat(Gear.area(boat)).isEqualTo(10);
        boat.setSpeed(0);
        assertThat(Gear.request(boat, 99)).as("out of range").isFalse();
        world.updateControls(new ControlInput(ID, 0, 0, 0, false, 0, 0, true, false, false, 0, 0, false, false, false,
            0, 0, null, false, false, 2));
        world.tick(T0, weather(T0, 12));
        assertThat(Gear.area(boat)).isEqualTo(5);
    }

    @Test
    void aBiggerKitePullsHarder() {
        LakeWorld a = lake();
        double small = peakPull(board(a, VesselClass.KITE, 2), a, 300, 12); // 5 m2
        LakeWorld b = lake();
        double big = peakPull(board(b, VesselClass.KITE, 8), b, 300, 12); // 12 m2
        assertThat(small).isGreaterThan(0);
        assertThat(big).isGreaterThan(small * 1.5);
    }

    @Test
    void aTooBigKiteInAStrongWindThrowsTheRiderButASmallOneHoldsIt() {
        LakeWorld a = lake();
        assertThat(peakPull(board(a, VesselClass.KITE, 11), a, 400, 24)).as("17 m2 at 24 kn").isEqualTo(-1);
        LakeWorld b = lake();
        assertThat(peakPull(board(b, VesselClass.KITE, 1), b, 400, 24)).as("4 m2 at 24 kn").isGreaterThan(0);
    }

    @Test
    void aSmallKiteInLightAirCannotGetGoingButABigOneFlies() {
        int[] gear = {0, 12}; // 3 m2, 15 m2 foil kite
        boolean[] down = new boolean[2];
        for (int i = 0; i < 2; i++) {
            LakeWorld world = lake();
            BoatState boat = board(world, VesselClass.KITE, gear[i]);
            long now = T0;
            for (int t = 0; t < 300; t++) {
                world.updateControls(kite(1.0));
                boat.setY(3);
                world.tick(now, weather(now, 9.5));
                now += 50;
            }
            down[i] = boat.isRigDown();
        }
        assertThat(down[0]).isTrue();
        assertThat(down[1]).isFalse();
    }

    @Test
    void aBigSailPlanesInLessWind() {
        boolean[] planes = new boolean[2];
        int[] gear = {1, 12}; // 3.0 m2, 11 m2
        for (int i = 0; i < 2; i++) {
            LakeWorld world = lake();
            BoatState boat = board(world, VesselClass.WINDSURF, gear[i]);
            long now = T0;
            for (int t = 0; t < 400; t++) {
                world.updateControls(new ControlInput(ID, 0, 1, 0.6, false, 0, 0, false, false, false, 0, 0, false));
                boat.setY(3);
                boat.setHeading(0);
                world.tick(now, weather(now, 4.2));
                now += 50;
            }
            planes[i] = boat.isPlaning();
        }
        assertThat(planes[0]).as("small sail").isFalse();
        assertThat(planes[1]).as("big sail").isTrue();
    }

    @Test
    void camberAndFoilKitesFollowTheTable() {
        LakeWorld world = lake();
        assertThat(Gear.cambered(board(world, VesselClass.WINDSURF, 8))).isFalse();
        assertThat(Gear.cambered(board(world, VesselClass.WINDSURF, 9))).isTrue();
        assertThat(Gear.foilKite(board(world, VesselClass.KITE, 12))).isTrue();
        assertThat(Gear.foilKite(board(world, VesselClass.KITE, 11))).isFalse();
    }
}
