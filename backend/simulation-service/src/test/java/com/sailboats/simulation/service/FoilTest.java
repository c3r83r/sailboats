package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.offset;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import java.util.List;
import java.util.function.IntFunction;
import org.junit.jupiter.api.Test;

/**
 * The foiling craft (service/Foils): they take off above their take-off speed
 * and land only well below it, fly much faster than their non-foil siblings,
 * pass over the smaller waves, and a hard turn or too much height ends the
 * flight in a splash-down.
 */
class FoilTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    /** Held here: open water along the lake's top edge, the wind blowing in from beyond it (no lee). */
    private static final double X = 60;
    private static final double Y = 4.5;

    /** Steady wind (game knots, x2.5 = HUD) blowing toward +y (from 270), waves `waves` m high. */
    private static LakeWeatherDto wind(long now, double knots, double waves) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            waves, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    private static BoatState boat(LakeWorld world, VesselClass vessel) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(X);
        boat.setY(Y);
        boat.setHeading(0);
        boat.setAnchored(false);
        return boat;
    }

    /** Windsurf / wing input: sheet (drive and load), rig rake, rudder, the jump key (a pump stroke). */
    private static ControlInput rig(double sheet, double rake, double rudder, boolean pump) {
        return new ControlInput(ID, rudder, sheet, sheet, false, rake, 0, false, false, pump, 0, 0, false);
    }

    /** Kite input: the bar, the autopilot flying the kite. */
    private static ControlInput kite(double bar) {
        return new ControlInput(ID, 0, bar, 0, false, 0, -0.42, false, false, false, 0, 0, true);
    }

    /** Keelboat input: sails drawing fully, sheets loaded as the helm trims for a beam reach. */
    private static ControlInput sails(double rudder) {
        return new ControlInput(ID, rudder, 1.0, 0.54, false);
    }

    /**
     * Sails `ticks` steps held at the same spot (and, with `keepCourse`, on a
     * beam reach), the controls from `input`.
     */
    private static long sail(LakeWorld world, BoatState boat, long from, int ticks, double knots, double waves,
                             boolean keepCourse, IntFunction<ControlInput> input) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            boat.setX(X);
            boat.setY(Y);
            if (keepCourse) {
                boat.setHeading(0);
            }
            world.updateControls(input.apply(t));
            world.tick(now, wind(now, knots, waves));
            now += 50;
        }
        return now;
    }

    private static IntFunction<ControlInput> inputFor(VesselClass v) {
        if (v.kite()) {
            return t -> kite(0.6);
        }
        if (v.board()) {
            return t -> rig(0.9, 0, 0, false);
        }
        return t -> sails(0);
    }

    /** Mean speed over the last 10 s of a minute and a half on a beam reach. */
    private static double cruise(VesselClass vessel, double knots) {
        LakeWorld world = lake();
        BoatState boat = boat(world, vessel);
        long now = sail(world, boat, T0, 1600, knots, 0.2, true, inputFor(vessel));
        double sum = 0;
        for (int t = 0; t < 200; t++) {
            now = sail(world, boat, now, 1, knots, 0.2, true, inputFor(vessel));
            sum += boat.getSpeed();
        }
        assertThat(boat.isCapsized()).as("%s capsized at %s kn", vessel, knots).isFalse();
        return sum / 200;
    }

    /** Up on the foil and at its ride height after `ticks` in this wind. */
    private static BoatState flying(LakeWorld world, VesselClass vessel, double knots, int ticks) {
        BoatState boat = boat(world, vessel);
        sail(world, boat, T0, ticks, knots, 0.2, true, inputFor(vessel));
        assertThat(boat.isFoiling()).as("%s flying at %s kn (%s u/s)", vessel, knots, boat.getSpeed()).isTrue();
        return boat;
    }

    // ---- take-off and landing ------------------------------------------------------

    @Test
    void aSailThatFlogsForAMomentDoesNotDropAFlyingCat() {
        LakeWorld world = lake();
        BoatState cat = flying(world, VesselClass.FOILCAT, 6.0, 600);
        long now = T0 + 600 * 50L;
        // At speed the apparent wind swings far forward: one tick the sails flog (no
        // drive), the next they draw again. Only the lost speed may bring her down.
        for (int t = 0; t < 40; t++) {
            boolean flog = t % 2 == 0;
            now = sail(world, cat, now, 1, 6.0, 0.2, true,
                i -> new ControlInput(ID, 0, flog ? 0.0 : 1.0, flog ? 0.0 : 0.54, false));
            assertThat(cat.isFoiling()).as("tick %s at %s u/s", t, cat.getSpeed()).isTrue();
        }
    }

    @Test
    void theWindfoilTakesOffAboveItsTakeOffSpeedAndLandsOnlyWellBelowIt() {
        Foils.Spec spec = Foils.spec(VesselClass.WINDFOIL);
        assertThat(spec.touchdown()).isLessThan(spec.takeoff());
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.WINDFOIL);
        assertThat(world.boardStandsForTest(X, Y)).as("deep water for the foil").isFalse();
        IntFunction<ControlInput> sheeted = t -> rig(0.9, 0, 0, false);
        // 5 kn of wind: it slogs along in the water, short of the take-off speed.
        long now = sail(world, boat, T0, 600, 2.0, 0.2, true, sheeted);
        assertThat(boat.isFoiling()).as("in 5 kn (%s u/s)", boat.getSpeed()).isFalse();
        assertThat(boat.getSpeed()).isLessThan(spec.takeoff());
        assertThat(boat.getRideHeight()).isZero();
        // 10 kn: up it goes, rising over a second or so to its ride height.
        boolean up = false;
        int ticksUp = 0;
        for (int t = 0; t < 600 && !up; t++) {
            now = sail(world, boat, now, 1, 4.0, 0.2, true, sheeted);
            up = boat.isFoiling();
            ticksUp = t;
        }
        assertThat(up).as("took off in 10 kn").isTrue();
        assertThat(boat.getRideHeight()).as("just lifting off").isLessThan(0.1);
        now = sail(world, boat, now, 40, 4.0, 0.2, true, sheeted);
        assertThat(boat.getRideHeight()).as("half way up after 2 s").isBetween(0.3, 0.8);
        now = sail(world, boat, now, 400, 4.0, 0.2, true, sheeted);
        assertThat(boat.getRideHeight()).as("at its ride height").isCloseTo(spec.rideHeight(),
            org.assertj.core.data.Offset.offset(0.12));
        assertThat(boat.getSpeed()).as("flying in 10 kn").isGreaterThan(1.8);
        // Back to 5 kn, where it could not take off: it keeps flying (hysteresis).
        now = sail(world, boat, now, 600, 2.0, 0.2, true, sheeted);
        assertThat(boat.isFoiling()).as("still flying in 5 kn (%s u/s)", boat.getSpeed()).isTrue();
        assertThat(boat.getSpeed()).isGreaterThan(spec.touchdown());
        // 3 kn: too slow for the foil - it settles back into the water.
        now = sail(world, boat, now, 600, 1.2, 0.2, true, sheeted);
        assertThat(boat.isFoiling()).as("landed in 3 kn (%s u/s)", boat.getSpeed()).isFalse();
        sail(world, boat, now, 40, 1.2, 0.2, true, sheeted);
        assertThat(boat.getRideHeight()).as("hull back in the water").isZero();
        assertThat(ticksUp).isPositive();
    }

    @Test
    void everyFoilTakesOffInAFairBreezeAndRisesToItsRideHeight() {
        for (VesselClass v : new VesselClass[] {VesselClass.WINDFOIL, VesselClass.KITEFOIL, VesselClass.WINGFOIL,
            VesselClass.MOTH, VesselClass.FOILCAT, VesselClass.FOILTRI}) {
            LakeWorld world = lake();
            BoatState boat = flying(world, v, 6.0, 1600);
            Foils.Spec spec = Foils.spec(v);
            assertThat(boat.getRideHeight()).as("%s ride height", v).isBetween(0.6 * spec.rideHeight(),
                1.2 * spec.rideHeight());
            assertThat(v.foil()).isTrue();
        }
        // The boats ride higher than the boards; the big trimaran highest.
        assertThat(Foils.spec(VesselClass.MOTH).rideHeight()).isGreaterThan(Foils.spec(VesselClass.WINDFOIL).rideHeight());
        assertThat(Foils.spec(VesselClass.FOILTRI).rideHeight()).isGreaterThan(Foils.spec(VesselClass.FOILCAT).rideHeight());
        assertThat(VesselClass.SLOOP.foil() || VesselClass.KITE.foil() || VesselClass.TRIMARAN.foil()).isFalse();
    }

    // ---- faster than the siblings -------------------------------------------------

    @Test
    void eachFoilIsMuchFasterThanItsNonFoilSibling() {
        // A fair breeze, 15 kn on the HUD, beam reach.
        double knots = 6.0;
        double[][] pairs = {
            {cruise(VesselClass.WINDFOIL, knots), cruise(VesselClass.WINDSURF, knots)},
            {cruise(VesselClass.KITEFOIL, 7.0), cruise(VesselClass.KITE, 7.0)},
            {cruise(VesselClass.MOTH, knots), cruise(VesselClass.OMEGA, knots)},
            {cruise(VesselClass.FOILCAT, knots), cruise(VesselClass.CATAMARAN, knots)},
            {cruise(VesselClass.FOILTRI, knots), cruise(VesselClass.TRIMARAN, knots)},
        };
        String[] names = {"windfoil", "kitefoil", "moth", "foilcat", "foiltri"};
        for (int i = 0; i < pairs.length; i++) {
            assertThat(pairs[i][0]).as("%s %s vs sibling %s", names[i], pairs[i][0], pairs[i][1])
                .isGreaterThan(1.3 * pairs[i][1]);
        }
        // The foiling Ultim is the fastest thing under sail; the Moth leaves the dinghy far behind.
        assertThat(pairs[4][0]).isGreaterThan(pairs[3][0]);
        assertThat(pairs[2][0]).isGreaterThan(2 * pairs[2][1]);
    }

    @Test
    void inLightAirTheWindfoilFliesWhileTheWindsurfCannotEvenPlane() {
        // 9 kn on the HUD: below the windsurf's planing wind.
        double foil = cruise(VesselClass.WINDFOIL, 3.5);
        double windsurf = cruise(VesselClass.WINDSURF, 3.5);
        assertThat(foil).as("windfoil %s vs windsurf %s", foil, windsurf).isGreaterThan(2 * windsurf);
    }

    // ---- pumping -------------------------------------------------------------------

    @Test
    void theWingfoilPumpsItsWayOntoTheFoilInAWindItCannotTakeOffInUnaided() {
        double knots = 3.4; // 8.5 kn on the HUD
        LakeWorld still = lake();
        BoatState unaided = boat(still, VesselClass.WINGFOIL);
        sail(still, unaided, T0, 1200, knots, 0.2, true, t -> rig(0.9, 0, 0, false));
        assertThat(unaided.isFoiling()).as("unaided (%s u/s)", unaided.getSpeed()).isFalse();

        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.WINGFOIL);
        long now = sail(world, boat, T0, 100, knots, 0.2, true, t -> rig(0.9, 0, 0, false));
        // Short, repeated strokes: the key down for 3 ticks, up for 3.
        boolean pumped = false;
        boolean up = false;
        for (int t = 0; t < 400 && !up; t++) {
            final boolean down = t % 6 < 3;
            now = sail(world, boat, now, 1, knots, 0.2, true, i -> rig(0.9, 0, 0, down));
            pumped |= world.tick(now, wind(now, knots, 0.2)).boats().get(0).pumping() != null;
            now += 50;
            up = boat.isFoiling();
        }
        assertThat(pumped).as("pump strokes shown").isTrue();
        assertThat(up).as("pumped onto the foil (%s u/s)", boat.getSpeed()).isTrue();
        // Once up it keeps flying without pumping.
        sail(world, boat, now, 400, knots, 0.2, true, t -> rig(0.9, 0, 0, false));
        assertThat(boat.isFoiling()).as("flying on (%s u/s)", boat.getSpeed()).isTrue();
    }

    /** The craft's usual input with the pump key (lift) as given. */
    private static ControlInput withLift(ControlInput c, double lift) {
        return new ControlInput(c.boatId(), c.rudder(), c.sailTrim(), c.heelLoad(), c.anchored(), c.rake(), c.kitePos(),
            c.rigDown(), c.zenith(), c.jump(), c.walk(), c.kiteSteer(), c.kiteAuto(), c.engineDown(), c.engineOn(),
            c.throttle(), lift, c.foresail(), c.winged(), c.switchStance(), c.gearIdx());
    }

    /** The pump key tapped every `every` s (down for 0.2 s, as a tap reaches the server), else the usual input. */
    private static IntFunction<ControlInput> pumpEvery(VesselClass v, double every) {
        int period = (int) Math.round(every / 0.05);
        return t -> withLift(inputFor(v).apply(t), t % period < Math.min(4, period - 1) ? 1 : 0);
    }

    /** After a minute sailing unaided in this wind: up on the foil within 40 s of pumping every `every` s (0: none)? */
    private static boolean pumpsUp(VesselClass v, double knots, double every) {
        LakeWorld world = lake();
        BoatState boat = boat(world, v);
        long now = sail(world, boat, T0, 1200, knots, 0.2, true, inputFor(v));
        assertThat(boat.isFoiling()).as("%s unaided in %s kn", v, knots).isFalse();
        IntFunction<ControlInput> input = every > 0 ? pumpEvery(v, every) : inputFor(v);
        for (int t = 0; t < 800; t++) {
            final int tick = t;
            now = sail(world, boat, now, 1, knots, 0.2, true, i -> input.apply(tick));
            if (boat.isFoiling()) {
                return true;
            }
        }
        return false;
    }

    /** Mean speed over 20 s (after a minute unaided) with this input, and whether a pump stroke was shown. */
    private record Pumped(double speed, boolean shown) {
    }

    private static Pumped pumped(VesselClass v, double knots, IntFunction<ControlInput> input) {
        LakeWorld world = lake();
        BoatState boat = boat(world, v);
        long now = sail(world, boat, T0, 1200, knots, 0.2, true, inputFor(v));
        double sum = 0;
        boolean shown = false;
        for (int t = 0; t < 400; t++) {
            boat.setX(X);
            boat.setY(Y);
            boat.setHeading(0);
            world.updateControls(input.apply(t));
            shown |= world.tick(now, wind(now, knots, 0.2)).boats().get(0).pumping() != null;
            now += 50;
            sum += boat.getSpeed();
        }
        assertThat(boat.isFoiling()).as("%s still in the water", v).isFalse();
        return new Pumped(sum / 400, shown);
    }

    @Test
    void onTheBeatTheBoardsAndTheMothPumpOntoTheFoilInAWindTooLightToTakeOffUnaided() {
        // HUD 7.5 kn for the wingfoil, 7 kn the windfoil, under 6 kn the Moth: none takes off unaided.
        Object[][] cases = {{VesselClass.WINGFOIL, 3.0}, {VesselClass.WINDFOIL, 2.8}, {VesselClass.MOTH, 2.3}};
        for (Object[] c : cases) {
            VesselClass v = (VesselClass) c[0];
            double knots = (double) c[1];
            double beat = Foils.pumpOf(v).beat();
            assertThat(pumpsUp(v, knots, 0)).as("%s unaided", v).isFalse();
            assertThat(pumpsUp(v, knots, beat)).as("%s pumped on the beat", v).isTrue();
            // Too quick a rhythm, or mashing the key, does not get it up.
            assertThat(pumpsUp(v, knots, 0.7 * beat)).as("%s pumped too fast", v).isFalse();
            assertThat(pumpsUp(v, knots, 0.3)).as("%s mashing the key", v).isFalse();
        }
    }

    @Test
    void mashingAndOffBeatStrokesGainClearlyLessThanStrokesOnTheBeat() {
        VesselClass v = VesselClass.WINGFOIL;
        double knots = 2.0; // 5 kn on the HUD: no take-off however it pumps
        double beat = Foils.pumpOf(v).beat();
        double still = pumped(v, knots, inputFor(v)).speed();
        Pumped onBeat = pumped(v, knots, pumpEvery(v, beat));
        double gain = onBeat.speed() - still;
        double mash = pumped(v, knots, pumpEvery(v, 0.3)).speed() - still;
        double early = pumped(v, knots, pumpEvery(v, 0.7 * beat)).speed() - still;
        double late = pumped(v, knots, pumpEvery(v, 1.5 * beat)).speed() - still;
        assertThat(onBeat.shown()).as("strokes shown").isTrue();
        assertThat(gain).as("on the beat: %s u/s faster", gain).isGreaterThan(0.08);
        assertThat(mash).as("mashing %s vs %s", mash, gain).isLessThan(0.1 * gain);
        assertThat(early).as("too fast %s vs %s", early, gain).isPositive().isLessThan(0.5 * gain);
        assertThat(late).as("too slow %s vs %s", late, gain).isPositive().isLessThan(0.5 * gain);
    }

    @Test
    void aStrokeOnTheBeatKicksInFullFlyingAShareAndNeverPastTheTop() {
        Foils.Pump p = Foils.pumpOf(VesselClass.WINDFOIL);
        assertThat(Foils.strokeQuality(p, p.beat())).isEqualTo(1.0);
        assertThat(Foils.strokeQuality(p, p.beat() - p.band())).isCloseTo(Math.exp(-1), offset(1e-9));
        assertThat(Foils.strokeQuality(p, 0.3)).as("mashing").isLessThan(0.01);
        assertThat(Foils.strokeQuality(p, p.beat() + 3 * p.band())).as("late").isEqualTo(Foils.PUMP_LATE);
        assertThat(Foils.strokeQuality(p, 30)).as("the first of a run").isEqualTo(Foils.PUMP_LATE);
        BoatState b = new BoatState();
        b.setVessel(VesselClass.WINDFOIL);
        long now = T0;
        b.setPumpAt(now - 750);
        assertThat(Foils.pump(b, now, 0.5, 1.0)).as("before the take-off").isCloseTo(p.kick(), offset(1e-9));
        assertThat(b.getPumpAt()).isEqualTo(now);
        assertThat(b.getPumpEfficiency()).isEqualTo(1.0);
        // A flagging sail: little of it.
        assertThat(Foils.pump(b, now + 750, 0.5, 0.0)).isCloseTo(Foils.PUMP_MIN_POWER * p.kick(), offset(1e-9));
        b.setFoiling(true);
        assertThat(Foils.pump(b, now + 1500, 1.0, 1.0)).as("flying").isCloseTo(Foils.PUMP_ON_FOIL * p.kick(), offset(1e-9));
        double top = Foils.PUMP_TOP * Foils.spec(VesselClass.WINDFOIL).takeoff();
        assertThat(Foils.pump(b, now + 2250, top, 1.0)).as("at the top").isZero();
        assertThat(Foils.pump(b, now + 3000, top - 0.01, 1.0)).as("just under it").isCloseTo(0.01, offset(1e-9));
        // Each craft its beat: the bigger, the slower.
        double[] beats = java.util.stream.Stream.of(VesselClass.WINGFOIL, VesselClass.KITEFOIL, VesselClass.WINDFOIL,
            VesselClass.MOTH, VesselClass.FOILCAT).mapToDouble(v -> Foils.pumpOf(v).beat()).toArray();
        for (int i = 1; i < beats.length; i++) {
            assertThat(beats[i]).isGreaterThan(beats[i - 1]);
        }
    }

    @Test
    void theMothAndTheCatPumpTheirMainTheBigTrimaranIsFarTooBig() {
        assertThat(VesselClass.MOTH.pumps() && VesselClass.FOILCAT.pumps() && VesselClass.KITEFOIL.pumps()).isTrue();
        assertThat(VesselClass.FOILTRI.pumps()).isFalse();
        assertThat(Foils.pumpOf(VesselClass.FOILTRI)).isNull();
        for (VesselClass v : new VesselClass[] {VesselClass.MOTH, VesselClass.FOILCAT}) {
            double still = pumped(v, 1.8, inputFor(v)).speed();
            Pumped on = pumped(v, 1.8, pumpEvery(v, Foils.pumpOf(v).beat()));
            assertThat(on.shown()).as("%s strokes shown", v).isTrue();
            assertThat(on.speed()).as("%s pumped %s vs %s", v, on.speed(), still).isGreaterThan(still + 0.05);
        }
        // The trimaran's pump key does nothing at all.
        double still = pumped(VesselClass.FOILTRI, 1.5, inputFor(VesselClass.FOILTRI)).speed();
        Pumped tri = pumped(VesselClass.FOILTRI, 1.5, pumpEvery(VesselClass.FOILTRI, 1.4));
        assertThat(tri.shown()).isFalse();
        assertThat(tri.speed()).isCloseTo(still, offset(1e-9));
    }

    @Test
    void pumpingCarriesABoardThroughALullThatWouldPutItDown() {
        // Up in a breeze, then 30 s of a lull just under what it flies on unaided.
        VesselClass v = VesselClass.WINGFOIL;
        boolean[] up = new boolean[2];
        for (int run = 0; run < 2; run++) {
            LakeWorld world = lake();
            BoatState boat = flying(world, v, 6.0, 1600);
            IntFunction<ControlInput> input = run == 0 ? inputFor(v) : pumpEvery(v, Foils.pumpOf(v).beat());
            sail(world, boat, T0 + 1600 * 50L, 600, LULL_KNOTS, 0.2, true, input);
            up[run] = boat.isFoiling();
        }
        assertThat(up[0]).as("unaided it settles into the water").isFalse();
        assertThat(up[1]).as("pumped on the beat it flies on").isTrue();
    }

    /** Game knots of the lull: the wingfoil flies on in it only pumped. */
    private static final double LULL_KNOTS = 1.32;

    @Test
    void theFoilSurfboardStillPumpsToItsOwnBeat() {
        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.FOILSURFING);
        Surfing.reset(boat);
        boat.setSurfState(Surfing.RIDING);
        boat.setSurfSince(T0);
        boat.setFoilLift(1);
        boat.setSpeed(2.0);
        long now = T0;
        // Strokes (the lift key) at 0, 0.8 s (its beat) and 0.3 s after that (too soon).
        int[] strokes = {0, 16, 22};
        Double[] quality = new Double[strokes.length];
        for (int t = 0; t < 30; t++) {
            final int tick = t;
            boolean down = java.util.Arrays.stream(strokes).anyMatch(s -> tick >= s && tick < s + 3);
            boat.setX(X);
            boat.setY(Y);
            world.updateControls(new ControlInput(ID, 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false, false,
                false, 0, down ? 1 : 0));
            BoatStateDto dto = world.tick(now, wind(now, 4.0, 0.2)).boats().get(0);
            now += 50;
            for (int i = 0; i < strokes.length; i++) {
                if (t == strokes[i]) {
                    quality[i] = dto.surfPump();
                }
            }
        }
        assertThat(boat.getSurfState()).isEqualTo(Surfing.RIDING);
        assertThat(quality[0]).as("the first stroke").isEqualTo(0.5);
        assertThat(quality[1]).as("on the beat").isEqualTo(1.0);
        assertThat(quality[2]).as("too soon").isLessThan(0.2);
    }

    @Test
    void theWingIsPickedForTheWindAndABiggerOnePullsHarder() {
        // 10 kn on the HUD and below: the 7 m2 wing; 20 kn: 5 m2; 30 kn and up: 3 m2.
        assertThat(Foils.wingFor(2.0)).isEqualTo(7.0);
        assertThat(Foils.wingFor(4.0)).isEqualTo(7.0);
        assertThat(Foils.wingFor(8.0)).isEqualTo(5.0);
        assertThat(Foils.wingFor(12.0)).isEqualTo(3.0);
        assertThat(Foils.wingFor(Double.NaN)).isEqualTo(7.0);
        assertThat(Foils.wingDrive(7)).isGreaterThan(1.0);
        assertThat(Foils.wingDrive(3)).isLessThan(1.0);
        assertThat(Foils.wingDrive(0)).as("not chosen yet: the reference wing").isEqualTo(1.0);
        assertThat(Foils.wingLoad(7)).isGreaterThan(Foils.wingLoad(3));

        LakeWorld world = lake();
        BoatState boat = boat(world, VesselClass.WINGFOIL);
        long now = sail(world, boat, T0, 100, 8.0, 0.2, true, t -> rig(0.9, 0, 0, false));
        assertThat(boat.isRigDown()).as("wing up").isFalse();
        assertThat(boat.getWingSize()).as("a 5 m2 wing in 20 kn").isEqualTo(5.0);
        assertThat(world.tick(now, wind(now, 8.0, 0.2)).boats().get(0).wingSize()).isEqualTo(5.0);
        // Out on the water it keeps the wing it has, whatever the wind does.
        sail(world, boat, now, 100, 3.0, 0.2, true, t -> rig(0.9, 0, 0, false));
        assertThat(boat.getWingSize()).isEqualTo(5.0);
    }

    // ---- waves -----------------------------------------------------------------------

    /** Spread of the speed (max - min) over 10 s on a beam reach in waves. */
    private static double speedSpread(VesselClass vessel, double waves) {
        LakeWorld world = lake();
        BoatState boat = boat(world, vessel);
        long now = sail(world, boat, T0, 1200, 6.0, waves, true, inputFor(vessel));
        double lo = Double.MAX_VALUE;
        double hi = -Double.MAX_VALUE;
        for (int t = 0; t < 200; t++) {
            now = sail(world, boat, now, 1, 6.0, waves, true, inputFor(vessel));
            lo = Math.min(lo, boat.getSpeed());
            hi = Math.max(hi, boat.getSpeed());
        }
        assertThat(vessel.foil() ? boat.isFoiling() : true).as("%s flying in %s m waves", vessel, waves).isTrue();
        return hi - lo;
    }

    @Test
    void flyingItPassesOverTheSmallerWavesButTheBigOnesStillHit() {
        LakeWorld world = lake();
        BoatState boat = flying(world, VesselClass.WINDFOIL, 6.0, 1600);
        // Below its clearance the waves are gone for it; twice as high they count in full.
        assertThat(Foils.waveShare(boat, 0.4)).isZero();
        assertThat(Foils.waveShare(boat, 1.5)).isEqualTo(1.0);
        boat.setFoiling(false);
        assertThat(Foils.waveShare(boat, 0.4)).as("in the water").isEqualTo(1.0);

        // In half-metre waves the windsurf is pushed and held back by every face; the windfoil glides on.
        double windsurf = speedSpread(VesselClass.WINDSURF, 0.5);
        double windfoil = speedSpread(VesselClass.WINDFOIL, 0.5);
        assertThat(windsurf).as("windsurf rides the waves").isGreaterThan(0.01);
        assertThat(windfoil).as("windfoil %s vs windsurf %s", windfoil, windsurf).isLessThan(0.2 * windsurf);
        // Big waves still reach the foiling board.
        assertThat(speedSpread(VesselClass.WINDFOIL, 2.0)).as("in 2 m waves").isGreaterThan(5 * windfoil);
        // The big trimaran clears waves a board would not.
        assertThat(Foils.spec(VesselClass.FOILTRI).clearance()).isGreaterThan(2 * Foils.spec(VesselClass.WINDFOIL).clearance());
    }

    // ---- splash-downs ---------------------------------------------------------------

    @Test
    void aHardTurnWhileFlyingVentilatesTheFoilAndCostsMostOfTheSpeed() {
        LakeWorld world = lake();
        BoatState boat = flying(world, VesselClass.WINDFOIL, 6.0, 1600);
        double before = boat.getSpeed();
        // A gentle carve is fine.
        long now = sail(world, boat, T0 + 100_000, 40, 6.0, 0.2, false, t -> rig(0.9, 0, 0.2, false));
        assertThat(boat.isFoiling()).as("a gentle carve").isTrue();
        // Full lock: the foil lets go within a second or so.
        String splash = null;
        for (int t = 0; t < 60 && splash == null; t++) {
            now = sail(world, boat, now, 1, 6.0, 0.2, false, i -> rig(0.9, 0, 1.0, false));
            splash = boat.getSplashdown();
        }
        assertThat(splash).isEqualTo(Foils.VENTILATED);
        assertThat(boat.isFoiling()).isFalse();
        assertThat(boat.isCapsized()).as("the rider stays on").isFalse();
        assertThat(boat.getSpeed()).as("speed lost (%s before)", before).isLessThan(0.6 * before);
        BoatStateDto dto = world.tick(now, wind(now, 6.0, 0.2)).boats().get(0);
        assertThat(dto.splashdown()).isEqualTo(Foils.VENTILATED);
    }

    @Test
    void theNosePitchedUpTooLongBreachesTheFoilAndThrowsTheRiderOff() {
        LakeWorld world = lake();
        BoatState boat = flying(world, VesselClass.WINDFOIL, 6.0, 1600);
        BoatStateDto flyingDto = world.tick(T0 + 99_950, wind(T0 + 99_950, 6.0, 0.2)).boats().get(0);
        assertThat(flyingDto.foiling()).isTrue();
        assertThat(flyingDto.rideHeight()).isPositive();
        // Mast raked to the tail (E): the nose comes up, the board climbs and breaches.
        long now = T0 + 100_000;
        for (int t = 0; t < 80 && !boat.isCapsized(); t++) {
            now = sail(world, boat, now, 1, 6.0, 0.2, true, i -> rig(0.9, 1.0, 0, false));
        }
        assertThat(boat.getSplashdown()).isEqualTo(Foils.BREACH);
        assertThat(boat.isCapsized()).as("rider thrown off").isTrue();
        assertThat(boat.isFoiling()).isFalse();
        assertThat(boat.isRigDown()).isTrue();
        BoatStateDto dto = world.tick(now, wind(now, 6.0, 0.2)).boats().get(0);
        assertThat(dto.foiling()).isNull();
        assertThat(dto.splashdown()).isEqualTo(Foils.BREACH);
    }

    @Test
    void aSuddenSurgeLiftsTheMothTooHighAndTheTrimaranOnlyBuriesItsBows() {
        // The Moth's wand trims the foil for the speed it has, with a lag: a gust
        // that throws it half again as fast lifts it out of the water.
        BoatState moth = new BoatState();
        moth.setVessel(VesselClass.MOTH);
        moth.setHealth(100);
        Foils.Spec spec = Foils.spec(VesselClass.MOTH);
        long now = T0;
        for (int t = 0; t < 200; t++) {
            assertThat(Foils.fly(moth, 2.0, 0, 0, true, true, 0.05, now += 50)).isNull();
        }
        assertThat(moth.isFoiling()).isTrue();
        assertThat(moth.getRideHeight()).isCloseTo(spec.rideHeight(), org.assertj.core.data.Offset.offset(0.05));
        // A small gust is absorbed.
        for (int t = 0; t < 100; t++) {
            assertThat(Foils.fly(moth, 2.2, 0, 0, true, true, 0.05, now += 50)).isNull();
        }
        String splash = null;
        for (int t = 0; t < 100 && splash == null; t++) {
            splash = Foils.fly(moth, 3.6, 0, 0, true, true, 0.05, now += 50);
        }
        assertThat(splash).isEqualTo(Foils.BREACH);
        assertThat(Foils.capsizes(VesselClass.MOTH, splash)).isTrue();
        assertThat(Foils.capsizes(VesselClass.FOILCAT, splash)).as("the cat pitchpoles").isTrue();
        assertThat(Foils.capsizes(VesselClass.FOILTRI, splash)).as("too big to go over").isFalse();
        assertThat(Foils.kept(VesselClass.MOTH, splash)).isLessThan(0.5);
        // Too shallow for the foil: it strikes the bottom.
        BoatState cat = new BoatState();
        cat.setVessel(VesselClass.FOILCAT);
        for (int t = 0; t < 100; t++) {
            Foils.fly(cat, 4.0, 0, 0, true, true, 0.05, now += 50);
        }
        assertThat(cat.isFoiling()).isTrue();
        assertThat(Foils.fly(cat, 4.0, 0, 0, true, false, 0.05, now += 50)).isEqualTo(Foils.GROUNDED);
        assertThat(Foils.kept(VesselClass.FOILCAT, Foils.GROUNDED)).isLessThan(Foils.kept(VesselClass.FOILCAT, Foils.VENTILATED));
    }

    @Test
    void aBreachCapsizesTheMothInTheWorld() {
        LakeWorld world = lake();
        BoatState moth = flying(world, VesselClass.MOTH, 6.0, 1600);
        // Thrown forward by a wave: far faster than the wand is trimmed for.
        long now = T0 + 100_000;
        for (int t = 0; t < 80 && !moth.isCapsized(); t++) {
            moth.setSpeed(Math.max(moth.getSpeed(), 7.0));
            now = sail(world, moth, now, 1, 6.0, 0.2, true, i -> sails(0));
        }
        assertThat(moth.getSplashdown()).isEqualTo(Foils.BREACH);
        assertThat(moth.isCapsized()).isTrue();
        assertThat(moth.isFoiling()).isFalse();
    }

    // ---- seasons, input ----------------------------------------------------------------

    @Test
    void foilsAreSummerCraftPairedWithTheirIceSiblings() {
        assertThat(VesselClass.WINDFOIL.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICE_WINDSURF);
        assertThat(VesselClass.WINGFOIL.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICE_WINDSURF);
        assertThat(VesselClass.KITEFOIL.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICE_KITE);
        assertThat(VesselClass.MOTH.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_DN);
        assertThat(VesselClass.FOILCAT.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_DUO);
        assertThat(VesselClass.FOILTRI.forSeason(Season.WINTER)).isEqualTo(VesselClass.ICEBOAT_CLASSIC);
        for (VesselClass v : VesselClass.values()) {
            if (v.foil()) {
                assertThat(v.forSeason(Season.SUMMER)).isEqualTo(v);
                assertThat(v.ice()).isFalse();
            }
        }
        // The kitefoil flies the kite, the windfoil the windsurf rig; the wing is its own.
        assertThat(VesselClass.KITEFOIL.kite()).isTrue();
        assertThat(VesselClass.WINDFOIL.windsurf()).isTrue();
        assertThat(VesselClass.WINGFOIL.board() && !VesselClass.WINGFOIL.kite() && !VesselClass.WINGFOIL.windsurf()).isTrue();
        assertThat(VesselClass.FOILCAT.multihull() && VesselClass.FOILTRI.multihull()).isTrue();
        assertThat(VesselClass.fromId("foiltri", VesselClass.SLOOP)).isEqualTo(VesselClass.FOILTRI);
    }

    @Test
    void aSwitchOfCraftLeavesNothingFlying() {
        LakeWorld world = lake();
        BoatState boat = flying(world, VesselClass.WINDFOIL, 6.0, 1600);
        world.chooseVessel(ID, VesselClass.MOTH);
        world.tick(T0 + 200_000, wind(T0 + 200_000, 6.0, 0.2));
        assertThat(boat.getVessel()).isEqualTo(VesselClass.MOTH);
        assertThat(boat.isFoiling()).isFalse();
        assertThat(boat.getRideHeight()).isZero();
    }
}
