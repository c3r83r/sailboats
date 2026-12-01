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
import java.util.function.IntFunction;
import org.junit.jupiter.api.Test;

/** Windsurf and kite controls: no anchor, drift vs. standing, kite window, rake, jumps. */
class BoardTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;

    // Wind blows toward +y (from 270); a board heading 0 (+x) is on a beam reach
    // with the downwind direction 90 degrees to its right: heading - downwind = -90.
    private static LakeWeatherDto weather(long now, double knots, double waveHeight) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            waveHeight, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState board(LakeWorld world, VesselClass vessel) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(3);
        boat.setY(3);
        boat.setHeading(0);
        return boat;
    }

    /** Windsurf input: sheet drive, heel load = how hard sheeted, rake, rig up/down, jump. */
    private static ControlInput windsurf(double sheet, double rake, boolean rigDown, boolean jump) {
        return new ControlInput(ID, 0, sheet, sheet, false, rake, 0, rigDown, false, jump, 0, 0, false);
    }

    /** Kite input: bar (0..1) goes in sailTrim, kitePos across the window. */
    private static ControlInput kite(double bar, double kitePos, boolean zenith, boolean jump) {
        return new ControlInput(ID, 0, bar, 0, false, 0, kitePos, false, zenith, jump, 0, 0, true);
    }

    /** Kite power zone on the side we travel (heading - downwind = -90 -> -0.4 x 90). */
    private static final double RIDE_POS = -0.42;

    private static long run(LakeWorld world, BoatState boat, long from, int ticks, double knots, double waves,
                            IntFunction<ControlInput> input) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            if (input != null) {
                world.updateControls(input.apply(t));
            }
            if (!boat.isAirborne()) {
                boat.setY(3); // stay in the open strip along the edge
            }
            world.tick(now, weather(now, knots, waves));
            now += 50;
        }
        return now;
    }

    /** Mean speed over the next {@code ticks}. */
    private static double averageSpeed(LakeWorld world, BoatState boat, long from, int ticks, double knots,
                                       IntFunction<ControlInput> input) {
        double sum = 0;
        long now = from;
        for (int t = 0; t < ticks; t++) {
            now = run(world, boat, now, 1, knots, 0.2, input);
            sum += boat.getSpeed();
        }
        return sum / ticks;
    }

    @Test
    void boardsHaveNoAnchor() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        world.updateControls(new ControlInput(ID, 0, 0, 0, true)); // K: anchor
        world.tick(T0, weather(T0, 6, 0.2));
        assertThat(boat.isAnchored()).isFalse();
        assertThat(world.tick(T0 + 50, weather(T0 + 50, 6, 0.2)).boats().get(0).rigDown()).isTrue();
    }

    @Test
    void boardDriftsInDeepWaterButTheRiderStandsInTheShallows() {
        LakeWorld world = lake();
        double[] deep = null;
        double[] shallow = null;
        for (double x = 4; x < 260 && (deep == null || shallow == null); x += 0.5) {
            for (double y = 4; y < 150 && (deep == null || shallow == null); y += 0.5) {
                if (world.isLandForTest(x, y)) {
                    continue;
                }
                boolean stands = world.boardStandsForTest(x, y);
                if (stands && shallow == null) {
                    shallow = new double[] {x, y};
                } else if (!stands && deep == null && openAround(world, x, y)) {
                    deep = new double[] {x, y};
                }
            }
        }
        assertThat(deep).isNotNull();
        assertThat(shallow).isNotNull();

        for (double[] spot : new double[][] {deep, shallow}) {
            LakeWorld w = lake();
            BoatState boat = board(w, VesselClass.WINDSURF);
            boat.setX(spot[0]);
            boat.setY(spot[1]);
            boat.setSpeed(0);
            long now = T0;
            for (int t = 0; t < 100; t++) {
                w.updateControls(windsurf(0, 0, true, false)); // rig in the water
                w.tick(now, weather(now, 6, 0.2));
                now += 50;
            }
            double moved = Math.hypot(boat.getX() - spot[0], boat.getY() - spot[1]);
            if (spot == deep) {
                assertThat(moved).as("drifts downwind in deep water").isGreaterThan(0.5);
                assertThat(boat.getY()).isGreaterThan(spot[1]); // downwind is +y
            } else {
                assertThat(moved).as("stands on the bottom").isLessThan(0.05);
            }
        }
    }

    private static boolean openAround(LakeWorld world, double x, double y) {
        for (double dx = -3; dx <= 3; dx += 1) {
            for (double dy = -3; dy <= 3; dy += 1) {
                if (world.boardStandsForTest(x + dx, y + dy)) {
                    return false;
                }
            }
        }
        return true;
    }

    @Test
    void aKiteParkedOnTheSideWeHeadToPullsButNotOverheadOrOnTheFarSide() {
        double[] speeds = new double[3];
        double[] positions = {RIDE_POS, RIDE_POS, -RIDE_POS};
        boolean[] zenith = {false, true, false};
        for (int i = 0; i < 3; i++) {
            LakeWorld world = lake();
            BoatState boat = board(world, VesselClass.KITE);
            final int k = i;
            long now = run(world, boat, T0, 300, 10, 0.2, t -> kite(0.9, positions[k], zenith[k], false));
            speeds[i] = averageSpeed(world, boat, now, 100, 10, t -> kite(0.9, positions[k], zenith[k], false));
            assertThat(boat.isKiteUp()).isTrue();
        }
        assertThat(speeds[0]).as("parked on the side we head to").isGreaterThan(2.0);
        assertThat(speeds[1]).as("zenith").isLessThan(0.5);
        assertThat(speeds[2]).as("far side of the window").isLessThan(0.5);
    }

    @Test
    void barDepowersTheKite() {
        LakeWorld a = lake();
        BoatState full = board(a, VesselClass.KITE);
        long ta = run(a, full, T0, 300, 10, 0.2, t -> kite(1.0, RIDE_POS, false, false));
        double fullSpeed = averageSpeed(a, full, ta, 100, 10, t -> kite(1.0, RIDE_POS, false, false));
        LakeWorld b = lake();
        BoatState depowered = board(b, VesselClass.KITE);
        long tb = run(b, depowered, T0, 300, 10, 0.2, t -> kite(0.0, RIDE_POS, false, false));
        double slowSpeed = averageSpeed(b, depowered, tb, 100, 10, t -> kite(0.0, RIDE_POS, false, false));
        assertThat(slowSpeed).isLessThan(fullSpeed * 0.75);
        assertThat(fullSpeed).as("a powered kite is fast").isGreaterThan(3.0);
    }

    @Test
    void rigRakedAftLuffsUpAndForwardBearsAway() {
        double[] betas = new double[2];
        double[] rakes = {1.0, -1.0};
        for (int i = 0; i < 2; i++) {
            LakeWorld world = lake();
            BoatState boat = board(world, VesselClass.WINDSURF);
            long now = run(world, boat, T0, 40, 3, 0.2, t -> windsurf(0.6, 0, false, false)); // uphaul
            boat.setHeading(0);
            final double rake = rakes[i];
            run(world, boat, now, 20, 3, 0.2, t -> windsurf(0.6, rake, false, false));
            betas[i] = Math.abs(((boat.getHeading() - 270 + 540) % 360) - 180);
        }
        assertThat(betas[0]).as("aft rake luffs up toward the wind").isLessThan(80);
        assertThat(betas[1]).as("forward rake bears away").isGreaterThan(100);
    }

    // ---- Kite jumps -----------------------------------------------------------

    /** Rides fast across the wind, then holds the jump key; releases it below {@code releaseAt} m. */
    private static BoatState kiteJump(double releaseAt, double redirectPos) {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        long now = run(world, boat, T0, 260, 10, 0.2, t -> kite(1.0, RIDE_POS, false, false));
        assertThat(boat.getEdge()).as("edge loaded").isGreaterThan(0.4);
        boolean[] released = {false};
        boolean[] wasUp = {false};
        for (int t = 0; t < 400 && !(wasUp[0] && !boat.isAirborne()); t++) {
            wasUp[0] |= boat.isAirborne();
            boolean falling = boat.isAirborne() && boat.getJumpVz() < 0;
            if (falling && boat.getJumpZ() < releaseAt) {
                released[0] = true;
            }
            ControlInput in = released[0] ? kite(1.0, redirectPos, false, false) : kite(1.0, RIDE_POS, false, true);
            now = run(world, boat, now, 1, 10, 0.2, x -> in);
        }
        assertThat(wasUp[0]).as("took off").isTrue();
        return boat;
    }

    @Test
    void kiteSentThroughTheZenithJumpsAndARedirectLandsClean() {
        BoatState boat = kiteJump(2.0, RIDE_POS);
        assertThat(boat.getLastJumpHeight()).isGreaterThan(3.0);
        assertThat(boat.getLastJumpAir()).isGreaterThan(2.0);
        assertThat(boat.getLastLanding()).isEqualTo("clean");
        assertThat(boat.isCapsized()).isFalse();
        assertThat(boat.getBestJump()).isEqualTo(boat.getLastJumpHeight());
        assertThat(boat.getSpeed()).isGreaterThan(1.0);
    }

    @Test
    void kiteHeldAtTwelveAllTheWayDownIsASlowHelicopterLanding() {
        BoatState boat = kiteJump(-1, RIDE_POS); // never released
        assertThat(boat.getLastLanding()).isEqualTo("stall");
        assertThat(boat.isCapsized()).isFalse();
    }

    @Test
    void kiteRedirectedToTheWrongSideCrashes() {
        BoatState boat = kiteJump(50, -RIDE_POS); // early, and away from the travel side
        assertThat(boat.getLastLanding()).isEqualTo("crash");
        assertThat(boat.isCapsized()).isTrue();
        assertThat(boat.getBestJump()).isZero(); // only landed jumps count
    }

    @Test
    void sendingTheKiteWithoutSpeedOnlyParksItOverhead() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        long now = run(world, boat, T0, 60, 10, 0.2, t -> kite(0.0, 0, false, false)); // relaunched
        // Heading straight downwind the edge never loads: nothing to pop against.
        boat.setHeading(90);
        boat.setSpeed(0);
        boat.setEdge(0);
        run(world, boat, now, 40, 10, 0.2, t -> kite(0.0, 0, false, true));
        assertThat(boat.isAirborne()).isFalse();
        assertThat(boat.getKiteElevation()).isGreaterThan(80);
    }

    // ---- Windsurf jumps -------------------------------------------------------

    /** Planes on a beam reach in a sea of {@code waves} m and pops on the next ramp (or at once on flat water). */
    private static BoatState windsurfJump(double waves, double rakeInAir) {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        long now = run(world, boat, T0, 200, 8, waves, t -> windsurf(0.85, 0, false, false));
        assertThat(boat.isPlaning()).isTrue();
        boolean flat = waves < 0.3;
        int t = 0;
        while (!flat && boat.getRamp() < 0.4 && t++ < 400) {
            now = run(world, boat, now, 1, 8, waves, x -> windsurf(0.85, 0, false, false));
        }
        now = run(world, boat, now, 3, 8, waves, x -> windsurf(0.85, 0, false, true));
        assertThat(boat.isAirborne()).as("popped").isTrue();
        for (int i = 0; i < 200 && boat.isAirborne(); i++) {
            now = run(world, boat, now, 1, 8, waves, x -> windsurf(0.85, rakeInAir, false, false));
        }
        return boat;
    }

    @Test
    void windsurferJumpsOffAWaveAndLandsTailFirst() {
        BoatState ramp = windsurfJump(1.5, 0);
        assertThat(ramp.getLastLanding()).isEqualTo("clean");
        assertThat(ramp.getLastJumpHeight()).isGreaterThan(0.7);

        BoatState hop = windsurfJump(0.1, 0);
        assertThat(hop.getLastJumpHeight()).as("only a chop hop on flat water")
            .isLessThan(ramp.getLastJumpHeight() * 0.7).isLessThan(0.6);
    }

    @Test
    void mastPushedForwardTooLongNoseDivesIntoACatapult() {
        BoatState boat = windsurfJump(1.5, -1.0);
        assertThat(boat.getLastLanding()).isEqualTo("catapult");
        assertThat(boat.isCapsized()).isTrue();
        assertThat(boat.isRigDown()).isTrue();
    }

    // ---- On foot ---------------------------------------------------------------

    /** Rig down, walking: rudder turns on the spot, walk = -1 back .. +1 forward. */
    private static ControlInput onFoot(double turn, double walk) {
        return new ControlInput(ID, turn, 0, 0, false, 0, 0, true, false, false, walk, 0, false);
    }

    private static double[] findSpot(LakeWorld world, java.util.function.BiPredicate<Double, Double> ok) {
        for (double x = 4; x < 270; x += 0.5) {
            for (double y = 4; y < 150; y += 0.5) {
                if (ok.test(x, y)) {
                    return new double[] {x, y};
                }
            }
        }
        return null;
    }

    @Test
    void riderWadesThroughTheShallowsWithTheRigDown() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        double[] spot = findSpot(world, (x, y) -> !world.isLandForTest(x, y) && world.boardStandsForTest(x, y)
            && world.boardStandsForTest(x + 1, y) && !world.isLandForTest(x + 1, y));
        assertThat(spot).isNotNull();
        boat.setX(spot[0]);
        boat.setY(spot[1]);
        boat.setHeading(0);
        long now = T0;
        for (int t = 0; t < 30; t++) {
            world.updateControls(onFoot(0, 1));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(boat.isWalking()).isTrue();
        assertThat(boat.getX()).as("waded forward").isGreaterThan(spot[0] + 0.15);
        double heading = boat.getHeading();
        for (int t = 0; t < 10; t++) {
            world.updateControls(onFoot(1, 0));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(Math.abs(boat.getHeading() - heading)).as("turns on the spot").isGreaterThan(30);
    }

    @Test
    void riderWalksTheBeachButNotUpTheHills() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        double[] beach = findSpot(world, (x, y) -> world.isLandForTest(x, y)
            && world.beachHeightForTest(x, y) < 0.05);
        assertThat(beach).isNotNull();
        boat.setX(beach[0]);
        boat.setY(beach[1]);
        long now = T0;
        for (int t = 0; t < 40; t++) {
            world.updateControls(onFoot(0.3, 1)); // walk in a slow circle along the sand
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(boat.isWalking()).isTrue();
        assertThat(boat.isAshore() || !world.isLandForTest(boat.getX(), boat.getY())).isTrue();
        assertThat(Math.hypot(boat.getX() - beach[0], boat.getY() - beach[1])).as("walked").isGreaterThan(0.2);
        assertThat(world.beachHeightForTest(boat.getX(), boat.getY())).as("stays on low ground").isLessThan(0.1);
        assertThat(boat.isRigDown()).as("the rig lies on the sand").isTrue();
    }

    @Test
    void sailingOntoTheBeachDropsTheRigInsteadOfBouncingOff() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        double[] beach = findSpot(world, (x, y) -> world.isLandForTest(x, y)
            && world.beachHeightForTest(x, y) < 0.05);
        boat.setX(beach[0]);
        boat.setY(beach[1]);
        boat.setRigDown(false);
        boat.setRigWantedUp(true);
        boat.setSpeed(3);
        world.updateControls(windsurf(0.8, 0, false, false));
        world.tick(T0, weather(T0, 6, 0.2));
        world.tick(T0 + 50, weather(T0 + 50, 6, 0.2));
        assertThat(boat.isRigDown()).isTrue();
        assertThat(boat.isWalking()).isTrue();
        assertThat(world.isLandForTest(boat.getX(), boat.getY())).as("stays on the sand").isTrue();
    }

    @Test
    void aBoardPushedOntoTheLeewardEdgeOfTheLakeCanSailAway() {
        // The wind blows toward +y, so the drift holds a board against y = max.
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        double edge = LakeSize.LARGE.getWorldHeight();
        boat.setX(100);
        boat.setY(edge);
        boat.setHeading(0); // along the edge, beam reach
        boat.setSpeed(0);
        boat.setRigDown(false);
        boat.setRigWantedUp(true);
        long now = T0;
        for (int t = 0; t < 100; t++) {
            world.updateControls(windsurf(0.8, 0, false, false));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(boat.getSpeed()).as("gets going along the edge instead of being pinned").isGreaterThan(1.0);
        boat.setHeading(330); // close reach, pointing back into the lake
        for (int t = 0; t < 200; t++) {
            world.updateControls(windsurf(0.8, 0, false, false));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(boat.getY()).as("worked its way off the edge").isLessThan(edge - 2);
    }

    // ---- Kite flight (bar steering) ---------------------------------------------

    private static ControlInput kiteBar(double bar, double steer) {
        return new ControlInput(ID, 0, bar, 0, false, 0, 0, false, false, false, 0, steer, false);
    }

    /** A kite already up, at (azimuth, elevation), nose pointing {@code heading}. */
    private static BoatState kiteUp(LakeWorld world, double az, double el, double heading) {
        BoatState boat = board(world, VesselClass.KITE);
        boat.setRigDown(false);
        boat.setRigWantedUp(true);
        boat.setKiteUp(true);
        boat.setKiteAngle(az);
        boat.setKiteElevation(el);
        boat.setKiteHeading(heading);
        return boat;
    }

    /** The kite's azimuth in the apparent window (the window as the riding turns it). */
    private static double windowAzimuth(BoatState boat) {
        return boat.getKiteAngle() - boat.getKiteShift();
    }

    private static final org.assertj.core.data.Offset<Double> NEAR = org.assertj.core.data.Offset.offset(4.0);

    @Test
    void pullingTheRightEndOfTheBarTurnsTheKiteToTheRightAndItFliesOnThatWay() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, 0, 40, 0); // nose up, in the middle of the window
        long now = run(world, boat, T0, 6, 10, 0.2, t -> kiteBar(0.5, 1.0));
        assertThat(boat.getKiteHeading()).as("turned to the right").isBetween(25.0, 110.0);
        assertThat(boat.getKiteAngle()).as("on its way to the right").isGreaterThan(0.5);
        // Bar level: it flies on the way it points, to the edge of the window, and parks there.
        run(world, boat, now, 80, 10, 0.2, t -> kiteBar(0.5, 0));
        assertThat(boat.isKiteUp()).isTrue();
        assertThat(windowAzimuth(boat)).as("at the right edge").isCloseTo(KiteFlight.parkingEdge(0.5), NEAR);
        assertThat(boat.getKiteHeading()).as("nose into the wind, wingtip over wingtip").isCloseTo(90.0, NEAR);
        assertThat(KiteFlight.isParked(boat, boat.getKiteShift())).isTrue();
    }

    @Test
    void aKiteParkedAtTheEdgeStaysThereWithALevelBar() {
        LakeWorld world = lake();
        double edge = KiteFlight.parkingEdge(0.5);
        BoatState boat = kiteUp(world, -edge, 35, -90);
        boat.setKiteEdge(edge);
        run(world, boat, T0, 200, 10, 0.2, t -> kiteBar(0.5, 0));
        assertThat(boat.isKiteUp()).isTrue();
        assertThat(windowAzimuth(boat)).as("still at the edge").isCloseTo(-edge, NEAR);
        assertThat(boat.getKiteElevation()).as("at its height").isCloseTo(35, NEAR);
        assertThat(boat.getKiteHeading()).as("wingtip over wingtip").isCloseTo(-90.0, NEAR);
        assertThat(boat.getSpeed()).as("and it pulls the board along").isGreaterThan(1.0);
    }

    @Test
    void withALevelBarTheKiteFliesOnWhereItsNosePoints() {
        LakeWorld up = lake();
        BoatState climbing = kiteUp(up, -30, 30, 0); // leading edge pointing up
        run(up, climbing, T0, 60, 10, 0.2, t -> kiteBar(0.5, 0));
        assertThat(climbing.getKiteElevation()).as("flown up to the zenith").isGreaterThan(80);
        assertThat(climbing.isKiteUp()).isTrue();

        LakeWorld down = lake();
        BoatState diving = kiteUp(down, -40, 30, 180); // leading edge pointing at the water
        long now = T0;
        for (int t = 0; t < 30 && !diving.isRigDown(); t++) {
            now = run(down, diving, now, 1, 10, 0.2, x -> kiteBar(0.5, 0));
        }
        assertThat(diving.isRigDown()).as("flown into the water").isTrue();
        assertThat(diving.isKiteUp()).isFalse();
    }

    @Test
    void theBarHeldOverLoopsTheKiteAndTheLoopPulls() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, -60, 45, -90); // parked at the left edge
        boat.setKiteEdge(KiteFlight.parkingEdge(0.6));
        long now = run(world, boat, T0, 20, 10, 0.2, t -> kiteBar(0.6, 0));
        double parkedPull = boat.getKitePull();
        double turned = 0;
        double maxPull = 0;
        double psi = boat.getKiteHeading();
        for (int t = 0; t < 80; t++) { // four seconds with the right end pulled right in
            now = run(world, boat, now, 1, 10, 0.2, x -> kiteBar(0.6, 1.0));
            assertThat(boat.isKiteUp()).as("loops without hitting the water").isTrue();
            turned += KiteFlight.wrap(boat.getKiteHeading() - psi);
            psi = boat.getKiteHeading();
            maxPull = Math.max(maxPull, boat.getKitePull());
        }
        assertThat(turned).as("two full loops in four seconds").isGreaterThan(720);
        assertThat(maxPull).as("a loop through the power zone pulls hard").isGreaterThan(1.4 * parkedPull);
    }

    @Test
    void theWindowTurnsWithTheApparentWindAndTheKiteParksWingtipOverWingtip() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        run(world, boat, T0, 300, 10, 0.2, t -> kite(0.6, RIDE_POS, false, false));
        assertThat(boat.isKiteUp()).isTrue();
        // Beam reach: the apparent wind comes from further ahead, the window turns back with it.
        double expected = Math.toDegrees(Math.atan2(0.4 * boat.getSpeed(), 10 / 4.0));
        assertThat(boat.getKiteShift()).as("window turned by the apparent wind").isCloseTo(expected, NEAR);
        assertThat(boat.getKiteShift()).isGreaterThan(15);
        // Parked at that window's edge on the side we head to: nearer the true downwind than its edge.
        double edge = KiteFlight.parkingEdge(0.6);
        assertThat(windowAzimuth(boat)).isCloseTo(-edge, NEAR);
        assertThat(boat.getKiteAngle()).isGreaterThan(-edge + 15).isLessThan(-10);
        assertThat(boat.getKiteHeading()).as("nose level into the wind").isCloseTo(-90.0, NEAR);
        assertThat(boat.getKiteElevation()).isBetween(25.0, 50.0);
    }

    @Test
    void aKiteInTheWaterLiesAtTheEndOfItsLinesAndSlidesToTheEdgeToRelaunch() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, -20, 25, 180); // nose down, it goes in
        long now = T0;
        for (int t = 0; t < 40 && !boat.isRigDown(); t++) {
            now = run(world, boat, now, 1, 10, 0.2, x -> kiteBar(0.6, 0));
        }
        assertThat(boat.isRigDown()).isTrue();
        double az = boat.getKiteAngle();
        boolean relaunched = false;
        for (int t = 0; t < 200 && !relaunched; t++) {
            double before = boat.getKiteAngle();
            now = run(world, boat, now, 1, 10, 0.2, x -> kite(0.6, RIDE_POS, false, false));
            assertThat(Math.abs(boat.getKiteAngle() - before)).as("slides, never jumps").isLessThan(2.0);
            relaunched = !boat.isRigDown();
        }
        assertThat(relaunched).isTrue();
        assertThat(Math.abs(windowAzimuth(boat))).as("relaunched at the edge of the window").isGreaterThan(70);
        assertThat(Math.abs(boat.getKiteAngle() - az)).as("after sliding there along the water").isGreaterThan(10);
    }

    /** Distance the kite moved on the window disc between two ticks, in window radii per second. */
    private static double windowSpeed(double[] before, BoatState boat) {
        double[] after = KiteFlight.xy(boat.getKiteAngle(), boat.getKiteElevation());
        return Math.hypot(after[0] - before[0], after[1] - before[1]) / 0.05;
    }

    @Test
    void theKiteIsFlownCalmlyEvenThroughAChangeOfSide() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        long now = T0;
        double fastest = 0;
        // Launch, ride on one side, then send the kite to the other side and back.
        double[] positions = {RIDE_POS, -RIDE_POS, RIDE_POS};
        for (double pos : positions) {
            for (int t = 0; t < 200; t++) {
                double[] before = KiteFlight.xy(boat.getKiteAngle(), boat.getKiteElevation());
                boolean flying = boat.isKiteUp();
                now = run(world, boat, now, 1, 10, 0.2, x -> kite(0.7, pos, false, false));
                if (flying && boat.isKiteUp()) {
                    fastest = Math.max(fastest, windowSpeed(before, boat));
                }
            }
            assertThat(boat.isKiteUp()).isTrue();
            assertThat(Math.signum(windowAzimuth(boat))).as("arrived on the wanted side").isEqualTo(Math.signum(pos));
            // Parked: it does not hunt around its spot (in the window, which the riding turns).
            double az = windowAzimuth(boat);
            double el = boat.getKiteElevation();
            for (int t = 0; t < 60; t++) {
                now = run(world, boat, now, 1, 10, 0.2, x -> kite(0.7, pos, false, false));
                assertThat(windowAzimuth(boat)).isCloseTo(az, NEAR);
                assertThat(boat.getKiteElevation()).isCloseTo(el, NEAR);
            }
        }
        // A full sweep of the window (two radii) never takes less than two seconds.
        assertThat(fastest).as("fastest the kite ever crossed the window, radii/s").isLessThan(1.0);
        assertThat(boat.isCapsized()).isFalse();
    }

    @Test
    void afterALaunchTheKiteClimbsToItsRidingSpotAndStaysThere() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        // Hand-flown (no autopilot), bar level: the launch itself takes it up.
        IntFunction<ControlInput> hands = t -> new ControlInput(ID, 0, 0.6, 0, false, 0, RIDE_POS, false, false, false,
            0, 0, false);
        long now = run(world, boat, T0, 160, 10, 0.2, hands);
        assertThat(boat.isKiteUp()).isTrue();
        assertThat(boat.isKiteLaunching()).as("launch finished").isFalse();
        assertThat(boat.getKiteElevation()).as("up at the riding height").isBetween(25.0, 50.0);
        assertThat(boat.getKiteAngle()).as("on the side we head to").isLessThan(-15);
        assertThat(boat.getSpeed()).as("and the board is riding").isGreaterThan(1.0);
        double az = boat.getKiteAngle();
        run(world, boat, now, 100, 10, 0.2, hands);
        assertThat(boat.getKiteAngle()).as("holds its place").isCloseTo(az, org.assertj.core.data.Offset.offset(4.0));
    }

    @Test
    void aBoardSailedOntoTheBeachStopsAtTheWatersEdgeWithTheRigUp() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        // A patch of low sand with open water one unit to its left.
        double[] beach = findSpot(world, (x, y) -> world.isLandForTest(x, y) && world.beachHeightForTest(x, y) < 0.05
            && !world.isLandForTest(x - 1.0, y) && !world.isLandForTest(x - 0.5, y));
        assertThat(beach).isNotNull();
        boat.setX(beach[0] - 1.0);
        boat.setY(beach[1]);
        boat.setHeading(0); // straight at the sand
        boat.setRigDown(false);
        boat.setRigWantedUp(true);
        boat.setSpeed(3);
        long now = T0;
        for (int t = 0; t < 60; t++) {
            world.updateControls(windsurf(0.6, 0, false, false));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
            assertThat(boat.isAshore()).as("never dragged up the beach").isFalse();
        }
        assertThat(boat.isRigDown()).as("rig still in hand").isFalse();
        assertThat(world.isLandForTest(boat.getX(), boat.getY())).as("standing in the water").isFalse();
        assertThat(boat.getX()).as("reached the shore").isGreaterThan(beach[0] - 0.9);
        assertThat(boat.getSpeed()).as("stopped by the sand").isLessThan(0.5);
        // ...and can simply turn round and leave.
        double heading = boat.getHeading();
        for (int t = 0; t < 40; t++) {
            world.updateControls(new ControlInput(ID, 1, 0.6, 0.6, false, 0, 0, false, false, false, 0, 0, false));
            world.tick(now, weather(now, 6, 0.2));
            now += 50;
        }
        assertThat(Math.abs(KiteFlight.wrap(boat.getHeading() - heading))).as("pivots away").isGreaterThan(40);
    }

    @Test
    void autopilotNeverDivesTheKiteIntoTheWater() {
        for (double startEl : new double[] {80, 60, 15}) {
            LakeWorld world = lake();
            BoatState boat = kiteUp(world, 70, startEl, 180); // nose down, far off the target
            run(world, boat, T0, 300, 12, 0.2, t -> kite(0.6, RIDE_POS, false, false));
            assertThat(boat.isKiteUp()).as("from %s deg", startEl).isTrue();
        }
    }

    @Test
    void aKiteParkedAtTwelveLeavesTheZenithWhenTheBarIsPulled() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, 0, 89, 90);
        run(world, boat, T0, 20, 10, 0.2, t -> kiteBar(0.5, 1.0)); // pull right: turns down into the window
        assertThat(boat.getKiteElevation()).isLessThan(75);
    }

    @Test
    void aStoppedBoardHeadToWindCanStillBeTurned() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.WINDSURF);
        boat.setHeading(270); // straight into the wind (wind blows toward +y, from 270)
        boat.setSpeed(0);
        long now = run(world, boat, T0, 40, 6, 0.2, t -> windsurf(0.5, 0, false, false)); // uphauled, in irons
        double before = boat.getHeading();
        run(world, boat, now, 30, 6, 0.2, t -> new ControlInput(ID, 1, 0, 0.5, false, 0, 0, false, false, false, 0, 0, false));
        assertThat(Math.abs(KiteFlight.wrap(boat.getHeading() - before))).as("pivoted").isGreaterThan(30);
    }

    @Test
    void inDeepWaterWithTheRigDownTheRiderSwimsTheBoard() {
        LakeWorld world = lake();
        BoatState boat = board(world, VesselClass.KITE);
        boat.setHeading(0);
        long now = T0;
        for (int t = 0; t < 60; t++) {
            world.updateControls(new ControlInput(ID, 0, 0, 0, false, 0, 0, true, false, false, 1, 0, false));
            boat.setY(3);
            world.tick(now, weather(now, 2, 0.2)); // too light for the kite
            now += 50;
        }
        assertThat(boat.isSwimming()).isTrue();
        assertThat(boat.getX()).as("swam forward").isGreaterThan(3.25);
    }

    @Test
    void aFlyingKiteRidesOutAShortLull() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, -30, 35, 90);
        // 5 game knots: below the 6 kn launch minimum, above the ~4.2 kn keep-flying limit.
        run(world, boat, T0, 100, 5, 0.2, t -> kite(0.6, RIDE_POS, false, false));
        assertThat(boat.isKiteUp()).isTrue();
    }

    @Test
    void layingTheKiteDownFlysItToTheWindowEdgeFirst() {
        LakeWorld world = lake();
        BoatState boat = kiteUp(world, -20, 30, 0);
        long now = run(world, boat, T0, 2, 10, 0.2, t -> new ControlInput(ID, 0, 0.6, 0, false, 0, 0, true, false, false, 0, 0, false));
        assertThat(boat.isRigDown()).as("not dropped in the power zone").isFalse();
        run(world, boat, now, 200, 10, 0.2, t -> new ControlInput(ID, 0, 0.6, 0, false, 0, 0, true, false, false, 0, 0, false));
        assertThat(boat.isRigDown()).as("landed at the edge").isTrue();
        assertThat(boat.isCapsized()).isFalse();
    }
}
