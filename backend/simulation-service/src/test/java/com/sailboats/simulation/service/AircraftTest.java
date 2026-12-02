package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.common.dto.CloudCellDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.world.Airfields;
import com.sailboats.simulation.world.WorldMap;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The aircraft: each starts on its own landing site, the helicopter hovers and
 * holds its height, the floatplane needs its take-off speed and stalls when
 * slow, the paraglider sinks steadily and is lifted where the wind meets a
 * slope, the paramotor climbs under power, the balloon answers its burner late
 * and drifts with the wind; a hard impact or a thunderstorm wrecks them, and
 * they stay out of the boats' fights.
 */
class AircraftTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    /** Open water along the LARGE lake's top edge (as in MotorYachtTest). */
    private static final double X = 60;
    private static final double Y = 4.5;
    private static final VesselClass[] AIRCRAFT = {VesselClass.HELICOPTER, VesselClass.FLOATPLANE,
        VesselClass.PARAGLIDER, VesselClass.PARAMOTOR, VesselClass.BALLOON};

    private static LakeWeatherDto weather(long now, double knots) {
        return weather(now, knots, List.of());
    }

    private static LakeWeatherDto weather(long now, double knots, List<CloudCellDto> cells) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            0.2, 4, new CloudLayersDto(0, 0, 0), cells, List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState join(LakeWorld world, VesselClass vessel) {
        world.addBoat(ID, "Ala", vessel);
        return world.boatForTest(ID);
    }

    /** Puts the craft in the air at `altitude` metres over the open water spot. */
    private static BoatState airborne(LakeWorld world, VesselClass vessel, double altitude, double airspeed) {
        BoatState b = join(world, vessel);
        b.setX(X);
        b.setY(Y + 3);
        b.setHeading(0);
        b.setFlying(true);
        b.setOnWater(false);
        b.setAltitude(altitude);
        b.setAirspeed(airspeed);
        b.setPower(1);
        b.setWing(1);
        b.setHeat(0.6);
        b.setIdleSince(T0);
        return b;
    }

    /** Runs `ticks` steps of `input` in a wind of `knots`; `hold` keeps the craft over its spot. */
    private static long run(LakeWorld world, BoatState b, long from, int ticks, double knots, ControlInput input,
                            boolean hold) {
        double x = b.getX();
        double y = b.getY();
        long now = from;
        for (int t = 0; t < ticks; t++) {
            if (hold) {
                b.setX(x);
                b.setY(y);
            }
            world.updateControls(input);
            world.tick(now, weather(now, knots));
            now += 50;
        }
        return now;
    }

    private static ControlInput fly(double turn, double lever, double lift) {
        return ControlInput.flight(ID, turn, lever, lift);
    }

    private static Airfields.Site nearestSite(LakeWorld world, BoatState b, String kind) {
        Airfields.Site best = null;
        for (Airfields.Site s : world.airfieldsForTest()) {
            if (s.kind().equals(kind) && (best == null
                || Math.hypot(s.x() - b.getX(), s.y() - b.getY()) < Math.hypot(best.x() - b.getX(), best.y() - b.getY()))) {
                best = s;
            }
        }
        return best;
    }

    @Test
    void eachAircraftStartsOnItsOwnLandingSite() {
        for (VesselClass v : AIRCRAFT) {
            LakeWorld world = lake();
            BoatState b = join(world, v);
            run(world, b, T0, 2, 0, fly(0, 0, 0), false);
            String kind = Aircraft.siteKind(v);
            Airfields.Site site = nearestSite(world, b, kind);
            assertThat(site).as(v.name()).isNotNull();
            double d = Math.hypot(b.getX() - site.x(), b.getY() - site.y());
            assertThat(d).as(v + " at its " + kind).isLessThan(site.size() + 0.5);
            assertThat(b.isFlying()).as(v.name()).isFalse();
            assertThat(world.aglForTest(b)).as(v + " on the ground").isZero();
            assertThat(b.isAnchored()).isFalse();
            // The helicopter and the balloon start on land, the floatplane on the water off its slipway.
            switch (v) {
                case HELICOPTER, BALLOON, PARAGLIDER, PARAMOTOR -> assertThat(b.isOnWater()).as(v.name()).isFalse();
                case FLOATPLANE -> {
                    assertThat(b.isOnWater()).isTrue();
                    assertThat(b.getHeading()).isEqualTo(site.heading(), within(0.01));
                }
                default -> throw new AssertionError(v);
            }
        }
    }

    @Test
    void theHelicopterRunsUpItsRotorLiftsOffAndHoldsItsHeight() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.HELICOPTER);
        long now = run(world, b, T0, 20, 0, fly(0, 0, 1), false);
        assertThat(b.isFlying()).as("rotor still running up").isFalse();
        assertThat(b.getPower()).isBetween(0.1, 0.9);
        now = run(world, b, now, 140, 0, fly(0, 0, 1), false);
        assertThat(b.isFlying()).isTrue();
        assertThat(world.aglForTest(b)).isGreaterThan(10);
        // Collective let go: it settles and holds its height.
        now = run(world, b, now, 60, 0, fly(0, 0, 0), false);
        double alt = b.getAltitude();
        now = run(world, b, now, 60, 0, fly(0, 0, 0), false);
        assertThat(b.getAltitude()).isEqualTo(alt, within(0.3));
        assertThat(b.getClimb()).isEqualTo(0, within(0.1));
        assertThat(b.isStalled()).isFalse();
    }

    @Test
    void aHoveringHelicopterHoldsItsSpotInTheWindAndFliesOnTheLever() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.HELICOPTER, 40, 0);
        double x = b.getX();
        double y = b.getY();
        long now = run(world, b, T0, 100, 10, fly(0, 0, 0), false);
        assertThat(Math.hypot(b.getX() - x, b.getY() - y)).as("hover drift").isLessThan(0.05);
        assertThat(b.getWindKnots()).as("the wind at its height").isGreaterThan(10 * Aircraft.SURFACE_WIND);
        now = run(world, b, now, 200, 0, fly(0, 1, 0), true);
        assertThat(b.getAirspeed()).isGreaterThan(9.5);
        assertThat(b.getPitch()).as("nose down in fast flight").isLessThan(-5);
        // A turn on the pedals while hovering.
        double heading = b.getHeading();
        run(world, b, now, 20, 0, fly(1, 0, 0), true);
        assertThat(Aircraft.signedDelta(heading, b.getHeading())).isPositive();
    }

    @Test
    void theHelicopterSetsDownOnTheWaterOnItsFloats() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.HELICOPTER, 30, 0);
        long now = T0;
        for (int t = 0; t < 600 && b.isFlying(); t++) {
            now = run(world, b, now, 1, 0, fly(0, 0, -1), true);
        }
        assertThat(b.isFlying()).isFalse();
        assertThat(b.isOnWater()).as("afloat on its floats").isTrue();
        assertThat(b.isSunk()).isFalse();
        assertThat(b.getHealth()).isEqualTo(100.0);
        assertThat(b.getLastLanding()).isEqualTo("clean");
        // It floats there, rotor turning, and can lift again.
        run(world, b, now, 40, 0, fly(0, 0, 1), true);
        assertThat(b.isFlying()).isTrue();
    }

    @Test
    void theFloatplaneNeedsItsTakeOffSpeedThenClimbs() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.FLOATPLANE);
        b.setX(X);
        b.setY(Y);
        b.setHeading(0);
        long now = run(world, b, T0, 60, 0, fly(0, 1, 1), true);
        assertThat(b.isFlying()).as("too slow to fly yet").isFalse();
        assertThat(b.getAirspeed()).isBetween(1.0, Aircraft.PLANE_ROTATE);
        now = run(world, b, now, 160, 0, fly(0, 1, 0), true);
        assertThat(b.getAirspeed()).isGreaterThanOrEqualTo(Aircraft.PLANE_ROTATE);
        assertThat(b.isFlying()).as("only when the pilot pulls up").isFalse();
        now = run(world, b, now, 1, 0, fly(0, 1, 1), true);
        assertThat(b.isFlying()).isTrue();
        run(world, b, now, 120, 0, fly(0, 1, 1), true);
        assertThat(world.aglForTest(b)).isGreaterThan(8);
        assertThat(b.getClimb()).isPositive();
        assertThat(b.getPitch()).isPositive();
    }

    @Test
    void aSlowFloatplaneStallsAndDrops() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.FLOATPLANE, 80, 8);
        boolean stalled = false;
        double sink = 0;
        long now = T0;
        for (int t = 0; t < 300; t++) {
            now = run(world, b, now, 1, 0, fly(0, 0, 1), true); // idle, pulling up
            stalled |= b.isStalled();
            sink = Math.min(sink, b.getClimb());
        }
        assertThat(stalled).isTrue();
        assertThat(sink).as("the wing let go").isLessThan(-2);
    }

    @Test
    void theFloatplaneBankingTurns() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.FLOATPLANE, 60, 8);
        run(world, b, T0, 40, 0, fly(1, 0.7, 0), true);
        assertThat(b.getHeel()).as("banked into the turn").isGreaterThan(20);
        assertThat(b.getHeading()).isBetween(20.0, 120.0);
    }

    @Test
    void touchingDownTooFastWrecksTheCraftAndItRelaunchesFromItsSite() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.FLOATPLANE, 15, 10);
        long now = T0;
        for (int t = 0; t < 400 && !b.isSunk(); t++) {
            now = run(world, b, now, 1, 0, fly(0, 1, -1), true);
        }
        assertThat(b.isSunk()).as("hit the water at full speed").isTrue();
        assertThat(b.getLastLanding()).isEqualTo("crash");
        assertThat(b.isFlying()).isFalse();
        run(world, b, now, (int) (LakeWorld.RESPAWN_MS / 50) + 2, 0, fly(0, 0, 0), false);
        assertThat(b.isSunk()).isFalse();
        assertThat(b.getHealth()).isEqualTo(100.0);
        Airfields.Site site = nearestSite(world, b, Airfields.SEAPLANE);
        assertThat(Math.hypot(b.getX() - site.x(), b.getY() - site.y())).isLessThan(0.5);
    }

    @Test
    void aBalloonCooledDownFallsAndIsWrecked() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.BALLOON, 80, 0);
        b.setHeat(0);
        long now = T0;
        for (int t = 0; t < 600 && !b.isSunk(); t++) {
            now = run(world, b, now, 1, 0, fly(0, 0, -1), true);
        }
        assertThat(b.isSunk()).isTrue();
        assertThat(b.getLastLanding()).isEqualTo("crash");
    }

    @Test
    void theParagliderSinksSteadilyFasterOnTheSpeedBarAndLandsOnTheWater() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.PARAGLIDER, 60, 2.0);
        b.setPower(0);
        long now = run(world, b, T0, 200, 0, fly(0, 0, 0), true);
        assertThat(b.getAirspeed()).isEqualTo(Aircraft.WING_TRIM, within(0.05));
        assertThat(b.getClimb()).as("trim sink").isBetween(-1.4, -0.9);
        now = run(world, b, now, 200, 0, fly(0, 1, 0), true);
        assertThat(b.getAirspeed()).isGreaterThan(2.4);
        assertThat(b.getClimb()).as("on the speed bar").isLessThan(-1.6);
        for (int t = 0; t < 2000 && b.isFlying(); t++) {
            now = run(world, b, now, 1, 0, fly(0, 0, 0), true);
        }
        assertThat(b.isFlying()).isFalse();
        assertThat(b.isOnWater()).isTrue();
        assertThat(b.isSunk()).isFalse();
        // In the water it can only paddle - no take-off without a motor.
        run(world, b, now, 200, 0, fly(0, 1, 0), false);
        assertThat(b.isFlying()).isFalse();
        assertThat(b.getSpeed()).isLessThan(0.5);
    }

    @Test
    void windBlowingUpTheLaunchSlopeLiftsTheWingAndBlowingDownItSinks() {
        WorldMap map = WorldMap.generate(7L, LakeSize.LARGE);
        Aircraft air = new Aircraft(map.terrain(), LakeSize.LARGE.getWorldWidth(), LakeSize.LARGE.getWorldHeight(),
            map.airfields(), (boat, amount, now) -> { });
        Airfields.Site launch = map.airfields().stream().filter(s -> Airfields.LAUNCH.equals(s.kind())).findFirst()
            .orElseThrow();
        double h = Math.toRadians(launch.heading());
        // A little way down the launch slope, 5 m up, a 20 kn wind (2 units/s).
        double x = launch.x() + Math.cos(h) * 1.5;
        double y = launch.y() + Math.sin(h) * 1.5;
        double ground = air.ground(x, y);
        double up = air.ridgeLift(x, y, -2 * Math.cos(h), -2 * Math.sin(h), 5, ground);
        double down = air.ridgeLift(x, y, 2 * Math.cos(h), 2 * Math.sin(h), 5, ground);
        assertThat(up).as("ridge lift").isGreaterThan(0.2);
        assertThat(down).as("lee sink").isLessThanOrEqualTo(0);
        // Far above the hill the lift has faded away.
        assertThat(air.ridgeLift(x, y, -2 * Math.cos(h), -2 * Math.sin(h), 400, ground)).isZero();
    }

    @Test
    void theParagliderLaunchesFromItsHillIntoTheWind() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.PARAGLIDER);
        Airfields.Site launch = nearestSite(world, b, Airfields.LAUNCH);
        // A breeze up the launch slope (it blows toward the hill, from where the pilot faces).
        b.setHeading(launch.heading());
        long now = T0;
        boolean flew = false;
        for (int t = 0; t < 200 && !flew; t++) {
            world.updateControls(fly(0, 1, 0));
            WeatherStateDto state = new WeatherStateDto(10, 12, "fair", launch.heading() + 180, 6, 6, 1015, 0, 18, 0.2,
                0, 0, 40, 0.2, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
            world.tick(now, new LakeWeatherDto("lake", now, 1L, state, null, List.of()));
            now += 50;
            flew = b.isFlying();
        }
        assertThat(flew).as("the wing came up and flew").isTrue();
        assertThat(b.getWing()).isEqualTo(1.0);
    }

    @Test
    void runningDownTheHillTheParagliderGetsOffEvenInACalm() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.PARAGLIDER);
        boolean flew = false;
        long now = T0;
        for (int t = 0; t < 200 && !flew; t++) {
            now = run(world, b, now, 1, 0, fly(0, 1, 0), false);
            flew = b.isFlying();
        }
        assertThat(flew).as("off the launch slope without a breath of wind").isTrue();
    }

    @Test
    void theParamotorTakesOffFromItsFieldUnderPowerAndClimbs() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.PARAMOTOR);
        long now = run(world, b, T0, 200, 0, fly(0, 1, 1), true);
        assertThat(b.isFlying()).as("off the flat field in a calm").isTrue();
        double alt = world.aglForTest(b);
        run(world, b, now, 100, 0, fly(0, 0, 1), true);
        assertThat(world.aglForTest(b)).isGreaterThan(alt + 5);
        assertThat(b.getPower()).isEqualTo(1.0);
        // Motor off: it glides down like a paraglider.
        run(world, b, now, 200, 0, fly(0, 0, 0), true);
        assertThat(b.getClimb()).isNegative();
    }

    @Test
    void theBalloonAnswersItsBurnerLateAndDriftsWithTheWindAtItsHeight() {
        LakeWorld world = lake();
        BoatState b = join(world, VesselClass.BALLOON);
        long now = run(world, b, T0, 10, 8, fly(0, 0, 1), false);
        assertThat(b.isFlying()).as("the envelope is still heating").isFalse();
        assertThat(b.getPower()).as("the burner roars").isEqualTo(1.0);
        now = run(world, b, now, 300, 8, fly(0, 0, 1), false);
        assertThat(b.isFlying()).isTrue();
        double climbing = b.getClimb();
        assertThat(climbing).isGreaterThan(1);
        // Burner off: it goes on rising for a while (the envelope keeps its heat).
        now = run(world, b, now, 100, 8, fly(0, 0, 0), false);
        assertThat(b.getClimb()).isGreaterThan(0.5);
        double agl = world.aglForTest(b);
        assertThat(agl).isGreaterThan(30);
        // Drifting with the wind at its height: veered and stronger than at the surface.
        double drift = Math.toDegrees(Math.atan2(b.getGroundVy(), b.getGroundVx()));
        assertThat(Aircraft.signedDelta(b.getWindDir(), drift)).isEqualTo(0, within(3.0));
        assertThat(b.getSpeed()).isEqualTo(b.getWindKnots() / 4, within(0.15));
        assertThat(Aircraft.signedDelta(90, b.getWindDir())).as("veer").isGreaterThan(Aircraft.VEER_DEG * agl / 150 - 1);
        // The vent brings it down.
        run(world, b, now, 200, 8, fly(0, 0, -1), false);
        assertThat(b.getClimb()).isNegative();
    }

    @Test
    void aThunderstormCellBattersAnAircraftUntilItGoesDown() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.HELICOPTER, 60, 0);
        CloudCellDto cb = new CloudCellDto("cb", "cumulonimbus", b.getX(), b.getY(), 6, 6, 30, 0, 0, 1, 1);
        long now = T0;
        for (int t = 0; t < 60; t++) {
            world.updateControls(fly(0, 0, 0));
            world.tick(now, weather(now, 4, List.of(cb)));
            now += 50;
        }
        assertThat(b.getHealth()).isLessThan(90);
        for (int t = 0; t < 600 && !b.isSunk(); t++) {
            world.updateControls(fly(0, 0, 0));
            world.tick(now, weather(now, 4, List.of(cb)));
            now += 50;
        }
        assertThat(b.isSunk()).isTrue();
    }

    @Test
    void aircraftAreUnarmedTakeNoCrewAndStayOffFrozenLakes() {
        for (VesselClass v : AIRCRAFT) {
            assertThat(v.aircraft()).isTrue();
            assertThat(v.armed()).as(v.name()).isFalse();
            assertThat(Crew.places(v)).as(v.name()).isZero();
            assertThat(v.forSeason(Season.WINTER).ice()).as(v + " on ice").isTrue();
            assertThat(v.forSeason(Season.SUMMER)).isEqualTo(v);
            assertThat(VesselClass.fromId(v.id(), null)).isEqualTo(v);
        }
        assertThat(VesselClass.SLOOP.aircraft()).isFalse();
    }

    @Test
    void aFlyingAircraftPassesOverBoatsAndTheBotsLeaveItAlone() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, true);
        BoatState heli = airborne(world, VesselClass.HELICOPTER, 20, 0);
        long now = T0;
        for (int t = 0; t < 400; t++) {
            BoatState bot = world.boatForTest("bot-lake-1");
            if (bot != null) {
                bot.setProvoked(true); // it would fire at anyone it hunts
                bot.setX(heli.getX() + 1.5);
                bot.setY(heli.getY());
            }
            heli.setX(X);
            heli.setY(Y + 3);
            world.updateControls(fly(0, 0, 0));
            SimulationSnapshotDto snap = world.tick(now, weather(now, 4));
            now += 50;
            assertThat(snap.projectiles()).as("tick %d", t).isEmpty();
        }
        assertThat(world.boatForTest("bot-lake-1")).as("a bot came").isNotNull();
        assertThat(heli.getHealth()).isEqualTo(100.0);
        assertThat(heli.isFlying()).isTrue();
    }

    @Test
    void pickingTheSameAircraftAgainTakesItBackToItsSiteOnceDown() {
        LakeWorld world = lake();
        BoatState b = airborne(world, VesselClass.PARAGLIDER, 0.5, 2);
        long now = run(world, b, T0, 40, 0, fly(0, 0, 0), true);
        assertThat(b.isFlying()).isFalse();
        world.chooseVessel(ID, VesselClass.PARAGLIDER);
        run(world, b, now, 1, 0, fly(0, 0, 0), false);
        Airfields.Site launch = nearestSite(world, b, Airfields.LAUNCH);
        assertThat(Math.hypot(b.getX() - launch.x(), b.getY() - launch.y())).isLessThan(0.5);
        assertThat(b.isOnWater()).isFalse();
    }

    @Test
    void theSnapshotCarriesTheFlightOnlyForAircraft() throws Exception {
        ObjectMapper json = new ObjectMapper();
        LakeWorld world = lake();
        world.addBoat("user-2", "Ola");
        BoatState b = airborne(world, VesselClass.HELICOPTER, 42, 3);
        SimulationSnapshotDto snap = world.tick(T0, weather(T0, 4));
        String heli = json.writeValueAsString(snap.boats().stream().filter(x -> x.boatId().equals(ID)).findFirst()
            .orElseThrow());
        String sloop = json.writeValueAsString(snap.boats().stream().filter(x -> x.boatId().equals("user-2"))
            .findFirst().orElseThrow());
        assertThat(heli).contains("\"altitude\"", "\"climb\"", "\"airspeed\"", "\"flying\":true", "\"power\"")
            .doesNotContain("kite", "rigDown", "engineDown");
        assertThat(sloop).doesNotContain("altitude", "airspeed", "flying");
        assertThat(snap.boats().stream().filter(x -> x.boatId().equals(ID)).findFirst().orElseThrow().altitude())
            .isEqualTo(42.0, within(0.5));
        assertThat(b.getVessel()).isEqualTo(VesselClass.HELICOPTER);
        assertThat(snap.map().airfields()).isNotEmpty();
    }
}
