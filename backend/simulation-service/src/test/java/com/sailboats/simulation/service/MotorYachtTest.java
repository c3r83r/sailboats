package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The luxury motor yacht: engines only, a lever that stays where it is put,
 * a heavy planing hull that gathers way steadily up to 100 km/h, goes astern,
 * turns far wider than the jet ski at speed and is slowed a little by waves.
 */
class MotorYachtTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    private static final double CALM = 0.2;
    /** Held here, in the open strip along the lake's top edge. */
    private static final double X = 60;
    private static final double Y = 4.5;

    private static LakeWeatherDto weather(long now, double knots, double waveHeight) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            waveHeight, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState yacht(LakeWorld world, VesselClass vessel) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(X);
        boat.setY(Y);
        boat.setHeading(0);
        boat.setAnchored(false);
        return boat;
    }

    private static ControlInput helm(double wheel, double throttle) {
        return new ControlInput(ID, wheel, 0, 0, false, 0, 0, false, false, false, 0, 0, false, false, false, throttle);
    }

    /** Runs `ticks` steps; `hold` keeps the boat on the spot (and on course when steering straight). */
    private static long run(LakeWorld world, BoatState boat, long from, int ticks, double waves, ControlInput input, boolean hold) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            if (hold) {
                boat.setX(X);
                boat.setY(Y);
                if (input.rudder() == 0) {
                    boat.setHeading(0);
                }
            }
            world.updateControls(input);
            world.tick(now, weather(now, CALM, waves));
            now += 50;
        }
        return now;
    }

    /** Signed speed along the bow: - = astern. */
    private static double way(BoatState boat) {
        return boat.isReversing() ? -boat.getSpeed() : boat.getSpeed();
    }

    @Test
    void itGathersWaySteadilyToAHundredKilometresAnHour() {
        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        long now = run(world, boat, T0, 60, 0.05, helm(0, 1), true);
        double at3 = boat.getSpeed();
        assertThat(at3).as("3 s: a strong but gradual start").isBetween(2.0, 4.5);
        assertThat(boat.isPlaning()).isFalse();
        now = run(world, boat, now, 100, 0.05, helm(0, 1), true);
        assertThat(boat.isPlaning()).as("8 s: over the hump and planing").isTrue();
        int ticks = 160;
        while (boat.getSpeed() < 13.0 && ticks < 1200) {
            now = run(world, boat, now, 1, 0.05, helm(0, 1), true);
            ticks++;
        }
        assertThat(ticks * 0.05).as("seconds to 52 kn").isBetween(12.0, 20.0);
        run(world, boat, now, 400, 0.05, helm(0, 1), true);
        double top = boat.getSpeed();
        assertThat(top).isBetween(13.3, VesselClass.MOTORYACHT.maxSpeed());
        // 54 kn on the HUD: 100 km/h.
        assertThat(top * 4 * 1.852).isBetween(98.5, 100.1);
        assertThat(VesselClass.MOTORYACHT.maxSpeed() * 4 * 1.852).isCloseTo(100.0, org.assertj.core.data.Offset.offset(0.1));

        // The jet ski is quicker off the mark, but far slower in the end.
        LakeWorld skiLake = lake();
        BoatState ski = yacht(skiLake, VesselClass.JETSKI);
        run(skiLake, ski, T0, 40, 0.05, helm(0, 1), true);
        LakeWorld yachtLake = lake();
        BoatState early = yacht(yachtLake, VesselClass.MOTORYACHT);
        run(yachtLake, early, T0, 40, 0.05, helm(0, 1), true);
        assertThat(ski.getSpeed()).isGreaterThan(early.getSpeed());
        assertThat(top).isGreaterThan(VesselClass.JETSKI.maxSpeed() * 2);
    }

    @Test
    void wavesTakeALittleOffTheTopSpeed() {
        LakeWorld flatLake = lake();
        BoatState flat = yacht(flatLake, VesselClass.MOTORYACHT);
        run(flatLake, flat, T0, 800, 0.05, helm(0, 1), true);
        LakeWorld roughLake = lake();
        BoatState rough = yacht(roughLake, VesselClass.MOTORYACHT);
        run(roughLake, rough, T0, 800, 2.0, helm(0, 1), true);
        assertThat(rough.getSpeed()).isLessThan(flat.getSpeed() * 0.97).isGreaterThan(flat.getSpeed() * 0.88);
    }

    @Test
    void theLeverAsternBrakesHardThenBacksHerUpSlowly() {
        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        long now = run(world, boat, T0, 600, 0.05, helm(0, 1), true);
        double x = boat.getX();
        int ticks = 0;
        while (way(boat) > 0 && ticks < 400) {
            boat.setY(Y);
            boat.setHeading(0);
            now = run(world, boat, now, 1, 0.05, helm(0, -1), false);
            ticks++;
        }
        assertThat(ticks * 0.05).as("seconds from full ahead to a stop").isBetween(2.0, 4.5);
        assertThat(boat.getX() - x).as("stopping distance").isLessThan(25);
        double stopX = boat.getX();
        for (int t = 0; t < 100; t++) {
            boat.setY(Y);
            boat.setHeading(0);
            now = run(world, boat, now, 1, 0.05, helm(0, -1), false);
        }
        assertThat(boat.isReversing()).isTrue();
        assertThat(boat.getSpeed()).isBetween(1.2, MotorYacht.ASTERN_SPEED);
        assertThat(boat.getX()).as("backing up").isLessThan(stopX - 3);
        // In neutral she glides on: off the plane quickly, then slowly to a stop.
        LakeWorld glideLake = lake();
        BoatState glide = yacht(glideLake, VesselClass.MOTORYACHT);
        long t0 = run(glideLake, glide, T0, 600, 0.05, helm(0, 1), true);
        double full = glide.getSpeed();
        t0 = run(glideLake, glide, t0, 20, 0.05, helm(0, 0), true);
        assertThat(glide.getSpeed()).as("a second in neutral").isBetween(full * 0.6, full * 0.85);
        run(glideLake, glide, t0, 300, 0.05, helm(0, 0), true);
        assertThat(glide.getSpeed()).as("and stopped in the end").isLessThan(0.1);
    }

    /** Steady turning radius (units) with full lock at a throttle. */
    private static double[] turning(VesselClass vessel, double throttle) {
        LakeWorld world = lake();
        BoatState boat = yacht(world, vessel);
        long now = run(world, boat, T0, 800, 0.05, helm(0, throttle), true);
        now = run(world, boat, now, 40, 0.05, helm(1, throttle), true); // settle into the turn
        double before = boat.getHeading();
        double speed = 0;
        for (int t = 0; t < 40; t++) {
            now = run(world, boat, now, 1, 0.05, helm(1, throttle), true);
            speed += boat.getSpeed() / 40;
        }
        double rate = Math.toRadians(Math.abs(KiteFlight.wrap(boat.getHeading() - before)) / 2.0);
        return new double[] {speed / rate, Math.toDegrees(rate), speed, boat.getHeel()};
    }

    @Test
    void itTurnsFarWiderThanTheJetSkiAtSpeedAndBanksIntoTheTurn() {
        double[] yacht = turning(VesselClass.MOTORYACHT, 1);
        double[] ski = turning(VesselClass.JETSKI, 1);
        assertThat(yacht[0]).as("turning radius at full throttle vs the jet ski's %s", ski[0]).isGreaterThan(ski[0] * 5);
        assertThat(yacht[2]).as("still fast in the turn").isGreaterThan(11);
        assertThat(yacht[3]).as("banks into a turn to starboard").isGreaterThan(5);
        // Slowed down it turns tightly enough to come about in a harbour.
        double[] slow = turning(VesselClass.MOTORYACHT, 0.2);
        assertThat(slow[1]).as("deg/s at slow speed").isGreaterThan(25);
        assertThat(slow[0]).isLessThan(5);
    }

    @Test
    void asternTheRuddersWorkTheOtherWayRound() {
        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        long now = run(world, boat, T0, 200, 0.05, helm(0, -1), true);
        assertThat(boat.isReversing()).isTrue();
        double before = boat.getHeading();
        run(world, boat, now, 40, 0.05, helm(1, -1), true);
        assertThat(KiteFlight.wrap(boat.getHeading() - before)).as("bow swings to port, the stern to starboard").isLessThan(-10);
    }

    @Test
    void noSailsNoGunsTheAnchorHoldsAndTheSnapshotCarriesTheLever() {
        // A breeze alone does not drive it: only the idle windage drift.
        LakeWorld windy = lake();
        BoatState drift = yacht(windy, VesselClass.MOTORYACHT);
        long now = T0;
        for (int t = 0; t < 200; t++) {
            drift.setY(Y);
            windy.updateControls(new ControlInput(ID, 0, 1, 1, false, 0, 0, false, false, false, 0, 0, false, false, false, 0));
            windy.tick(now, weather(now, 9, 0.5));
            now += 50;
        }
        assertThat(drift.getSpeed()).isLessThan(0.05);
        assertThat(VesselClass.MOTORYACHT.motorOnly()).isTrue();
        assertThat(VesselClass.MOTORYACHT.hasEngine()).as("no outboard: the lever is the engine").isFalse();

        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        boat.setAnchored(true);
        double x = boat.getX();
        ControlInput anchored = new ControlInput(ID, 0, 0, 0, true, 0, 0, false, false, false, 0, 0, false, false, false, 1);
        BoatStateDto dto = null;
        now = T0;
        for (int t = 0; t < 40; t++) {
            world.updateControls(anchored);
            dto = world.tick(now, weather(now, 6, 0.2)).boats().get(0);
            now += 50;
        }
        assertThat(boat.getX()).as("held by the anchor").isEqualTo(x);
        assertThat(dto.vessel()).isEqualTo("motoryacht");
        assertThat(dto.throttle()).isEqualTo(1.0);
        assertThat(dto.engineDown()).as("no outboard fields").isNull();
        assertThat(dto.rigDown()).as("no board fields").isNull();
        world.fire(ID, "port", 1.0);
        assertThat(world.tick(now, weather(now, 6, 0.2)).projectiles()).as("unarmed").isEmpty();
        assertThat(VesselClass.fromId("motoryacht", null)).isEqualTo(VesselClass.MOTORYACHT);
        assertThat(VesselClass.MOTORYACHT.ramWeight()).as("a heavy hull").isGreaterThan(1.0);
    }

    @Test
    void aNewMotorYachtLaunchesClearOfTheShoreNearAHarbour() {
        LakeWorld world = null;
        for (long seed = 1; seed < 50 && world == null; seed++) {
            LakeWorld w = new LakeWorld("lake", "Port", LakeSize.MEDIUM, seed, 90.0, false);
            if (!w.docksForTest().isEmpty()) {
                world = w;
            }
        }
        assertThat(world).isNotNull();
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        world.chooseVessel(ID, VesselClass.MOTORYACHT);
        world.tick(T0, weather(T0, 6, 0.2));
        assertThat(boat.getVessel()).isEqualTo(VesselClass.MOTORYACHT);
        assertThat(boat.isAnchored()).isTrue();
        double h = Math.toRadians(boat.getHeading());
        for (double[] p : HullFootprint.points(VesselClass.MOTORYACHT)) {
            double px = boat.getX() + p[0] * Math.cos(h) - p[1] * Math.sin(h);
            double py = boat.getY() + p[0] * Math.sin(h) + p[1] * Math.cos(h);
            assertThat(world.isLandForTest(px, py) || world.inShoalForTest(px, py)).isFalse();
        }
    }

    @Test
    void drivenAshoreAtSpeedItGrindsItsHullHarderAndStopsAtTheShore() {
        LakeWorld probe = lake();
        double[] shore = null;
        for (double y = 12; y < 140 && shore == null; y += 1) {
            for (double x = 20; x < 260 && shore == null; x += 0.25) {
                if (probe.isLandForTest(x, y) && clearWater(probe, x - 8, x - 0.25, y, 0.8)) {
                    shore = new double[] {x, y};
                }
            }
        }
        assertThat(shore).as("a shore with open water west of it").isNotNull();
        double fast = 100 - ashore(shore, 13, 1);
        double slow = 100 - ashore(shore, 3, 0.25);
        assertThat(slow).as("a slow bump").isPositive();
        assertThat(fast).as("full speed vs a slow bump (%s)", slow).isGreaterThan(slow * 1.5);
    }

    /**
     * Drives east into the shore at `speed` for less than the grinding interval
     * (one impact): the health left; no hull point ever deep in the land.
     */
    private static double ashore(double[] shore, double speed, double throttle) {
        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        boat.setX(shore[0] - 2.5);
        boat.setY(shore[1]);
        boat.setSpeed(speed);
        long now = T0;
        for (int t = 0; t < 15; t++) {
            boat.setHeading(0);
            world.updateControls(helm(0, throttle));
            world.tick(now, weather(now, CALM, 0.05));
            now += 50;
            assertThat(world.isLandForTest(boat.getX() + 1.9 - 0.5, boat.getY())).as("tick %d: the bow deep in land", t).isFalse();
        }
        assertThat(boat.getSpeed()).isLessThan(speed);
        return boat.getHealth();
    }

    private static boolean clearWater(LakeWorld world, double fromX, double toX, double y, double halfWidth) {
        for (double x = fromX; x <= toX; x += 0.25) {
            for (double dy = -halfWidth; dy <= halfWidth; dy += halfWidth / 2) {
                if (world.isLandForTest(x, y + dy) || world.inShoalForTest(x, y + dy)) {
                    return false;
                }
            }
        }
        return true;
    }

    @Test
    void atFullSpeedTheLakeEdgeStopsItsBowNotItsMiddle() {
        LakeWorld world = lake();
        BoatState boat = yacht(world, VesselClass.MOTORYACHT);
        boat.setX(30);
        boat.setHeading(180); // west, toward the lake edge
        boat.setSpeed(13);
        long now = T0;
        for (int t = 0; t < 120; t++) {
            boat.setY(Y);
            boat.setHeading(180);
            world.updateControls(helm(0, 1));
            world.tick(now, weather(now, CALM, 0.05));
            now += 50;
            assertThat(boat.getX()).as("tick %d", t).isGreaterThanOrEqualTo(1.9 - 1e-6);
        }
        assertThat(boat.getX()).isCloseTo(1.9, org.assertj.core.data.Offset.offset(0.01));
        assertThat(boat.getSpeed()).as("its way into the edge is gone").isLessThan(1.0);
    }
}
