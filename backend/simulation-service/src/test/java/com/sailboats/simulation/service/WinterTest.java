package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.weather.WeatherFeed;
import java.util.List;
import java.util.function.IntFunction;
import org.junit.jupiter.api.Test;

/**
 * Winter: a frozen lake (no waves, nobody swims), its season kept and sent,
 * ice craft only, and the iceboats' runners: apparent-wind speed far above
 * the wind on a reach, no leeway, a long coast, steering that needs way on,
 * no sailing into the wind, and over she goes when overpowered.
 */
class WinterTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;

    /** HUD knots: speed x4, wind x2.5. */
    private static double hudSpeed(BoatState boat) {
        return boat.getSpeed() * 4;
    }

    private static double hudWind(double gameKnots) {
        return gameKnots * 2.5;
    }

    // The wind blows toward +y (from the north edge, from 270 in the simulation's
    // headings); a craft heading 0 (+x) is on a beam reach, 270 is head to wind.
    private static LakeWeatherDto weather(long now, double knots, double waveHeight) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, -4, 0.2, 0, 0, 40,
            waveHeight, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of(), WeatherStateDto.SNOW);
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake(Season season) {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false, WeatherSettingsDto.DEFAULT, T0, season);
    }

    /** A craft of `vessel` on the open strip along the lake's north edge, at rest, heading east. */
    private static BoatState craft(LakeWorld world, VesselClass vessel) {
        world.addBoat(ID, "Ala", vessel);
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(3);
        boat.setY(3);
        boat.setHeading(0);
        boat.setSpeed(0);
        boat.setHeel(0);
        boat.setAnchored(false);
        return boat;
    }

    /** An iceboat's helm: runners (rudder) and the sheet. */
    private static ControlInput helm(double rudder, double sheet) {
        return new ControlInput(ID, rudder, sheet, sheet, false);
    }

    /**
     * Runs `ticks` steps of 50 ms; `hold` keeps the boat at (3, 3) on its heading
     * (the speed alone is measured, the strip along the edge is open water).
     */
    private static long run(LakeWorld world, BoatState boat, long from, int ticks, double knots, double waves,
                            boolean hold, IntFunction<ControlInput> input) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            world.updateControls(input.apply(t));
            if (hold) {
                boat.setX(3);
                boat.setY(3);
            }
            world.tick(now, weather(now, knots, waves));
            now += 50;
        }
        return now;
    }

    // ---- the season itself -------------------------------------------------------------

    @Test
    void aWinterLakeKeepsItsSeasonAndSendsIt() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        String winter = engine.createAndJoinLake(ID, LakeSize.SMALL, false, 90.0, "Mróz", null, Season.WINTER);
        engine.createAndJoinLake("user-2", LakeSize.SMALL, false, 90.0, "Lato", null);
        LakeWorld world = engine.worldForTest(winter);
        assertThat(world.getSeason()).isEqualTo(Season.WINTER);
        assertThat(world.weatherRequest().season()).as("the weather service is told").isEqualTo(Season.WINTER);
        assertThat(world.tick(T0).season()).isEqualTo(Season.WINTER);
        assertThat(engine.listLakeSummaries())
            .extracting(SimulationEngine.LakeSummary::name, SimulationEngine.LakeSummary::season)
            .containsExactlyInAnyOrder(
                org.assertj.core.groups.Tuple.tuple("Mróz", Season.WINTER),
                org.assertj.core.groups.Tuple.tuple("Lato", Season.SUMMER));
        // A newcomer starts on open water: frozen lakes are joined from the browser.
        String newcomer = engine.assignBoat("user-3", "Ola");
        assertThat(engine.worldForTest(newcomer).getSeason()).isEqualTo(Season.SUMMER);
        assertThat(Season.fromId("WINTER ")).isEqualTo(Season.WINTER);
        assertThat(Season.fromId("monsoon")).isEqualTo(Season.SUMMER);
        assertThat(Season.fromId(null)).isEqualTo(Season.SUMMER);
    }

    @Test
    void theIceHasNoWavesWhateverTheFeedSays() {
        // A windsurfer on skates finds no wave face to pop off, in a four-metre "sea".
        LakeWorld world = lake(Season.WINTER);
        BoatState board = craft(world, VesselClass.ICE_WINDSURF);
        long now = run(world, board, T0, 120, 8, 4.0, true,
            t -> new ControlInput(ID, 0, 0.9, 0.5, false, 0, 0, false, false, false, 0, 0, false));
        assertThat(board.getRamp()).isZero();
        run(world, board, now, 40, 8, 4.0, true,
            t -> new ControlInput(ID, 0, 0.9, 0.5, false, 0, 0, false, false, true, 0, 0, false));
        assertThat(board.isAirborne()).as("nothing to jump off").isFalse();

        // An iceboat runs exactly as fast with waves in the feed as without.
        double[] speeds = new double[2];
        double[] seas = {0, 4.0};
        for (int i = 0; i < 2; i++) {
            LakeWorld w = lake(Season.WINTER);
            BoatState boat = craft(w, VesselClass.ICEBOAT_DUO);
            final double sea = seas[i];
            run(w, boat, T0, 200, 5, sea, true, t -> helm(0, 1));
            speeds[i] = boat.getSpeed();
        }
        assertThat(speeds[1]).isEqualTo(speeds[0]);
    }

    // ---- iceboats ----------------------------------------------------------------------

    @Test
    void anIceboatOutrunsTheWindTwoToFourTimesOnAReach() {
        for (VesselClass v : new VesselClass[] {VesselClass.ICEBOAT_DN, VesselClass.ICEBOAT_DUO,
            VesselClass.ICEBOAT_CLASSIC}) {
            LakeWorld world = lake(Season.WINTER);
            BoatState boat = craft(world, v);
            double knots = 6; // a fair breeze: 15 kn on the HUD
            run(world, boat, T0, 600, knots, 0, true, t -> helm(0, 1));
            assertThat(boat.isCapsized()).as(v + " upright").isFalse();
            double ratio = hudSpeed(boat) / hudWind(knots);
            assertThat(ratio).as(v + " speed / wind on a beam reach").isBetween(2.0, 4.0);
        }
        // Light air (7.5 kn): the apparent wind still makes it some three times the wind.
        LakeWorld light = lake(Season.WINTER);
        BoatState dn = craft(light, VesselClass.ICEBOAT_DN);
        run(light, dn, T0, 800, 3, 0, true, t -> helm(0, 1));
        assertThat(hudSpeed(dn) / hudWind(3)).isBetween(2.5, 4.5);
    }

    @Test
    void theRunnersHoldItSidewaysNoLeeway() {
        LakeWorld world = lake(Season.WINTER);
        BoatState boat = craft(world, VesselClass.ICEBOAT_DN);
        run(world, boat, T0, 100, 6, 0, false, t -> helm(0, 1));
        assertThat(boat.getX()).as("sailed off along the reach").isGreaterThan(10);
        assertThat(boat.getY()).as("not an inch to leeward").isCloseTo(3.0, org.assertj.core.data.Offset.offset(1e-9));

        // A yacht on the same reach (in summer) makes leeway (sheets set, not over-pressed).
        LakeWorld summer = lake(Season.SUMMER);
        BoatState sloop = craft(summer, VesselClass.SLOOP);
        run(summer, sloop, T0, 100, 6, 0, false, t -> new ControlInput(ID, 0, 1, 0.4, false));
        assertThat(sloop.getHeading()).isCloseTo(0, org.assertj.core.data.Offset.offset(1.0));
        assertThat(sloop.getY() - 3).isGreaterThan(0.05);
    }

    @Test
    void itCoastsFarWithTheSheetEasedAndStopsOnlyHeadToWind() {
        LakeWorld world = lake(Season.WINTER);
        BoatState boat = craft(world, VesselClass.ICEBOAT_DN);
        long now = run(world, boat, T0, 400, 6, 0, true, t -> helm(0, 1));
        double v0 = boat.getSpeed();
        assertThat(v0).isGreaterThan(8);
        now = run(world, boat, now, 60, 6, 0, true, t -> helm(0, 0));
        assertThat(boat.getSpeed()).as("3 s after letting the sheet go").isGreaterThan(0.5 * v0);
        run(world, boat, now, 140, 6, 0, true, t -> helm(0, 0));
        assertThat(boat.getSpeed()).as("still gliding 10 s later").isGreaterThan(0.15 * v0);

        // A yacht let go at the same speed slows down far quicker.
        LakeWorld summer = lake(Season.SUMMER);
        BoatState sloop = craft(summer, VesselClass.SLOOP);
        sloop.setSpeed(v0);
        run(summer, sloop, T0, 60, 6, 0, true, t -> helm(0, 0));
        assertThat(sloop.getSpeed()).isLessThan(0.45 * v0);

        // Turned up into the wind, the backwinded sail brakes it to a stop.
        LakeWorld head = lake(Season.WINTER);
        BoatState braking = craft(head, VesselClass.ICEBOAT_DN);
        braking.setHeading(270);
        braking.setSpeed(10);
        run(head, braking, T0, 160, 6, 0, true, t -> helm(0, 1));
        assertThat(braking.getSpeed()).as("8 s head to wind").isLessThan(0.5);
    }

    @Test
    void itCannotSailIntoTheWind() {
        for (double heading : new double[] {270, 285, 255}) {
            // Head to wind, and 15 degrees either side of it: from rest, it does not move.
            LakeWorld world = lake(Season.WINTER);
            BoatState boat = craft(world, VesselClass.ICEBOAT_DN);
            boat.setHeading(heading);
            run(world, boat, T0, 200, 6, 0, true, t -> helm(0, 1));
            assertThat(boat.getSpeed()).as("heading " + heading).isLessThan(0.05);
        }
        assertThat(VesselClass.ICEBOAT_DN.noGoDeg()).isEqualTo(25);
        assertThat(VesselClass.ICEBOAT_DN.bestUpwindDeg()).isBetween(35.0, 60.0);
    }

    @Test
    void itsRunnersSteerOnlyWithWayOnAndSkidIfForcedAtSpeed() {
        LakeWorld still = lake(Season.WINTER);
        BoatState stopped = craft(still, VesselClass.ICEBOAT_DN);
        run(still, stopped, T0, 20, 6, 0, true, t -> helm(1, 0));
        double pushed = stopped.getHeading();
        assertThat(pushed).as("walked round by the crew").isBetween(5.0, 30.0);

        LakeWorld moving = lake(Season.WINTER);
        BoatState boat = craft(moving, VesselClass.ICEBOAT_DN);
        boat.setSpeed(4);
        run(moving, boat, T0, 20, 6, 0, true, t -> helm(0.6, 0));
        assertThat(boat.getHeading()).as("runners steer with way on").isGreaterThan(45);

        // Full lock at top speed asks more than the runners hold: the turn widens, speed scrubs off.
        LakeWorld fast = lake(Season.WINTER);
        BoatState racer = craft(fast, VesselClass.ICEBOAT_DN);
        racer.setSpeed(10);
        run(fast, racer, T0, 10, 6, 0, true, t -> helm(1, 0));
        double turned = racer.getHeading();
        assertThat(turned).as("half a second at full lock, 10 u/s").isLessThan(30);
        assertThat(racer.getSpeed()).isLessThan(9.5);
    }

    @Test
    void anOverpoweredIceboatHikesAndGoesOver() {
        // A fresh breeze: the windward runner lifts but she stays up.
        LakeWorld breeze = lake(Season.WINTER);
        BoatState hiking = craft(breeze, VesselClass.ICEBOAT_DN);
        run(breeze, hiking, T0, 400, 6, 0, true, t -> helm(0, 1));
        assertThat(hiking.isCapsized()).isFalse();
        assertThat(Math.abs(hiking.getHeel())).as("hiking, deg").isBetween(5.0, 30.0);
        // Heel to leeward (+y is downwind here: starboard of a boat heading east).
        assertThat(hiking.getHeel()).isGreaterThan(0);

        // A gale with the sheet in hard: over she goes, and comes back up later with a dented hull.
        LakeWorld gale = lake(Season.WINTER);
        BoatState over = craft(gale, VesselClass.ICEBOAT_DN);
        boolean[] capsized = {false};
        long now = T0;
        for (int t = 0; t < 400 && !capsized[0]; t++) {
            now = run(gale, over, now, 1, 14, 0, true, x -> helm(0, 1));
            capsized[0] = over.isCapsized();
        }
        assertThat(capsized[0]).isTrue();
        assertThat(over.getSpeed()).isZero();
        run(gale, over, now, 100, 14, 0, true, t -> helm(0, 0));
        assertThat(over.isCapsized()).isFalse();
        assertThat(over.getHealth()).isLessThan(100);

        // The same gale with the sheet eased: she stays on her runners.
        LakeWorld eased = lake(Season.WINTER);
        BoatState careful = craft(eased, VesselClass.ICEBOAT_DN);
        run(eased, careful, T0, 400, 14, 0, true, t -> helm(0, 0.3));
        assertThat(careful.isCapsized()).isFalse();
        assertThat(hudSpeed(careful)).isGreaterThan(hudWind(14));
    }

    @Test
    void parkedAtAQuayAnIceboatIsRepaired() {
        LakeWorld world = lake(Season.WINTER);
        world.addBoat(ID, "Ala", VesselClass.SLOOP);
        BoatState boat = world.boatForTest(ID);
        assertThat(boat.getVessel()).isEqualTo(VesselClass.ICEBOAT_DUO);
        assertThat(boat.isAnchored()).as("launched parked").isTrue();
        double nearest = Double.MAX_VALUE;
        for (double[] dock : world.docksForTest()) {
            nearest = Math.min(nearest, Math.hypot(boat.getX() - dock[0], boat.getY() - dock[1]));
        }
        assertThat(nearest).as("by a harbour").isLessThan(2.5);
        assertThat(world.isLandForTest(boat.getX(), boat.getY())).as("on the ice").isFalse();
        boat.setHealth(50);
        long now = T0;
        for (int t = 0; t < 40; t++) {
            world.updateControls(new ControlInput(ID, 0, 0, 0, true));
            world.tick(now, weather(now, 6, 0));
            now += 50;
        }
        assertThat(boat.getHealth()).isGreaterThan(50);
        assertThat(boat.getSpeed()).isZero();
    }

    // ---- ice boards --------------------------------------------------------------------

    @Test
    void onTheIceTheRiderStandsNobodySwimsOrDrifts() {
        LakeWorld probe = lake(Season.SUMMER);
        double[] deep = null;
        for (double x = 6; x < 260 && deep == null; x += 0.5) {
            for (double y = 6; y < 150 && deep == null; y += 0.5) {
                if (!probe.isLandForTest(x, y) && !probe.boardStandsForTest(x, y)) {
                    deep = new double[] {x, y};
                }
            }
        }
        assertThat(deep).isNotNull();
        for (VesselClass summer : new VesselClass[] {VesselClass.WINDSURF, VesselClass.KITE}) {
            VesselClass onIce = summer.forSeason(Season.WINTER);
            LakeWorld water = lake(Season.SUMMER);
            LakeWorld ice = lake(Season.WINTER);
            BoatState swimmer = craft(water, summer);
            BoatState skater = craft(ice, onIce);
            for (BoatState b : new BoatState[] {swimmer, skater}) {
                b.setX(deep[0]);
                b.setY(deep[1]);
            }
            IntFunction<ControlInput> rigDown = t -> new ControlInput(ID, 0, 0, 0, false, 0, 0, true, false, false, 0,
                0, false);
            run(water, swimmer, T0, 100, 6, 0.3, false, rigDown);
            run(ice, skater, T0, 100, 6, 0.3, false, rigDown);
            assertThat(swimmer.isSwimming()).as(summer + " swims in deep water").isTrue();
            assertThat(Math.hypot(swimmer.getX() - deep[0], swimmer.getY() - deep[1])).isGreaterThan(0.5);
            assertThat(skater.isSwimming()).as(onIce + " never swims").isFalse();
            assertThat(skater.isWalking()).as(onIce + " stands on the ice").isTrue();
            assertThat(Math.hypot(skater.getX() - deep[0], skater.getY() - deep[1])).as(onIce + " no drift")
                .isLessThan(0.01);
            BoatStateDto dto = ice.tick(T0 + 10_000, weather(T0 + 10_000, 6, 0.3)).boats().get(0);
            assertThat(dto.swimming()).isNull();
            assertThat(dto.walking()).isTrue();
        }
    }

    @Test
    void iceBoardsGlideFastAndLongAndNeverPlane() {
        LakeWorld world = lake(Season.WINTER);
        BoatState board = craft(world, VesselClass.ICE_WINDSURF);
        long now = run(world, board, T0, 40, 6, 0, true,
            t -> new ControlInput(ID, 0, 0.8, 0.4, false, 0, 0, false, false, false, 0, 0, false)); // uphaul
        board.setHeading(0);
        now = run(world, board, now, 300, 6, 0, true,
            t -> new ControlInput(ID, 0, 0.8, 0.4, false, 0, 0, false, false, false, 0, 0, false));
        assertThat(board.isPlaning()).isFalse();
        assertThat(hudSpeed(board)).as("faster than the wind on skates").isGreaterThan(hudWind(6));
        double v0 = board.getSpeed();
        run(world, board, now, 40, 6, 0, true,
            t -> new ControlInput(ID, 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false)); // sheet out
        assertThat(board.getSpeed()).as("2 s gliding with the sail let go").isGreaterThan(0.6 * v0);

        LakeWorld kiteLake = lake(Season.WINTER);
        BoatState kite = craft(kiteLake, VesselClass.ICE_KITE);
        run(kiteLake, kite, T0, 400, 8, 0, true,
            t -> new ControlInput(ID, 0, 0.9, 0, false, 0, -0.42, false, false, false, 0, 0, true));
        assertThat(kite.isKiteUp()).isTrue();
        assertThat(kite.isPlaning()).isFalse();
        assertThat(hudSpeed(kite)).isGreaterThan(hudWind(8));
    }

    @Test
    void aKiteJumpLandsOnHardIce() {
        assertThat(IceSailing.onIce(BoardJumps.Landing.CLEAN, 3.0)).isEqualTo(BoardJumps.Landing.CLEAN);
        assertThat(IceSailing.onIce(BoardJumps.Landing.CLEAN, 4.5)).as("soft on water, hard on ice")
            .isEqualTo(BoardJumps.Landing.HARD);
        assertThat(IceSailing.onIce(BoardJumps.Landing.STALL, 6.0)).isEqualTo(BoardJumps.Landing.CRASH);
        assertThat(IceSailing.onIce(BoardJumps.Landing.CRASH, 1.0)).isEqualTo(BoardJumps.Landing.CRASH);
    }

    // ---- ice craft only ----------------------------------------------------------------

    @Test
    void summerCraftAreSwappedForTheirIceCounterparts() {
        assertThat(VesselClass.SLOOP.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_DUO);
        assertThat(VesselClass.SCHOONER.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_CLASSIC);
        assertThat(VesselClass.OMEGA.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_DN);
        assertThat(VesselClass.JETSKI.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_DN);
        assertThat(VesselClass.WINDSURF.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICE_WINDSURF);
        assertThat(VesselClass.KITE.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICE_KITE);
        for (VesselClass v : VesselClass.values()) {
            assertThat(v.forSeason(Season.WINTER).ice()).as(v + " on ice").isTrue();
            assertThat(v.forSeason(Season.SUMMER).ice()).as(v + " on water").isFalse();
            assertThat(v.forSeason(v.ice() ? Season.WINTER : Season.SUMMER)).isEqualTo(v);
        }
        assertThat(VesselClass.ICEBOAT_CLASSIC.forSeason(Season.SUMMER)).isEqualTo(VesselClass.SCHOONER);
        assertThat(VesselClass.ICE_KITE.forSeason(null)).isEqualTo(VesselClass.KITE);

        // Arriving with a summer craft, and asking for one on the ice.
        LakeWorld world = lake(Season.WINTER);
        world.addBoat(ID, "Ala", VesselClass.KITE);
        assertThat(world.boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICE_KITE);
        world.chooseVessel(ID, VesselClass.SCHOONER);
        world.tick(System.currentTimeMillis());
        assertThat(world.boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICEBOAT_CLASSIC);
        // ... and an iceboat asked for on open water is its summer counterpart.
        LakeWorld summer = lake(Season.SUMMER);
        summer.addBoat(ID, "Ala", VesselClass.ICEBOAT_DN);
        assertThat(summer.boatForTest(ID).getVessel()).isEqualTo(VesselClass.OMEGA);
    }

    @Test
    void theBotsSailIceboatsAndHuntNobody() {
        LakeWorld world = new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, true, WeatherSettingsDto.DEFAULT, T0,
            Season.WINTER);
        world.addBoat(ID, "Ala", VesselClass.SLOOP);
        long now = T0;
        for (int t = 0; t < 200; t++) {
            world.tick(now, weather(now, 6, 0));
            now += 50;
        }
        List<BoatStateDto> boats = world.tick(now, weather(now, 6, 0)).boats();
        assertThat(boats.stream().filter(BoatStateDto::bot)).isNotEmpty()
            .allSatisfy(b -> assertThat(VesselClass.fromId(b.vessel(), null).iceboat()).as(b.vessel()).isTrue());
        assertThat(boats).allSatisfy(b -> assertThat(Double.isFinite(b.x()) && Double.isFinite(b.y())).isTrue());
    }

    @Test
    void theEngineRemembersOneCraftPerSeason() {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        EngineTicks ticks = new EngineTicks(engine);
        String summer = engine.createAndJoinLake(ID, LakeSize.SMALL, false, 90.0, "Lato", null);
        engine.chooseVessel(ID, VesselClass.KITE);
        ticks.step();
        assertThat(engine.worldForTest(summer).boatForTest(ID).getVessel()).isEqualTo(VesselClass.KITE);

        // On the ice the kiter takes the ice kite, then picks a DN there.
        String winter = engine.createAndJoinLake(ID, LakeSize.SMALL, false, 90.0, "Zima", null, Season.WINTER);
        LakeWorld ice = engine.worldForTest(winter);
        assertThat(ice.boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICE_KITE);
        engine.chooseVessel(ID, VesselClass.ICEBOAT_DN);
        ticks.step();
        assertThat(ice.boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICEBOAT_DN);
        // A returning client re-sends its summer choice: the DN stays.
        engine.chooseVessel(ID, VesselClass.KITE);
        ticks.step();
        assertThat(ice.boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICEBOAT_DN);

        // Back on open water: the kite again; and on another frozen lake: the DN.
        String back = engine.createAndJoinLake(ID, LakeSize.SMALL, false, 90.0, "Lato 2", null);
        assertThat(engine.worldForTest(back).boatForTest(ID).getVessel()).isEqualTo(VesselClass.KITE);
        String again = engine.createAndJoinLake(ID, LakeSize.SMALL, false, 90.0, "Zima 2", null, Season.WINTER);
        assertThat(engine.worldForTest(again).boatForTest(ID).getVessel()).isEqualTo(VesselClass.ICEBOAT_DN);
    }
}
