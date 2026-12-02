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
 * The sailing multihulls: the beach catamaran (fast, flies a hull, capsizes
 * when overpowered, tacks slowly), the cruising catamaran (slower, hardly
 * heels, inboard engines) and the giant trimaran (outruns the wind on a reach,
 * slow to get going and to turn, flies its float, as big in the physics as it
 * looks).
 */
class MultihullTest {

    private static final String ID = "user-1";
    private static final long T0 = 1_000_000;
    /** Held here: open water along the lake's top edge, the wind blowing in from beyond it (no lee). */
    private static final double X = 60;
    private static final double Y = 4.5;
    // Game knots: light, a fair breeze (15 kn on the HUD), breezy (20 kn), strong (25 kn), a gale (35 kn).
    private static final double LIGHT = 3;
    private static final double FAIR = 6;
    private static final double BREEZY = 8;
    private static final double STRONG = 10;
    private static final double GALE = 14;

    /** Steady wind blowing toward +y (from the top of the lake), flat water. */
    private static LakeWeatherDto wind(long now, double knots) {
        WeatherStateDto state = new WeatherStateDto(10, 12, "fair", 90, knots, knots, 1015, 0, 18, 0.2, 0, 0, 40,
            0.1, 4, new CloudLayersDto(0, 0, 0), List.of(), List.of());
        return new LakeWeatherDto("lake", now, 1L, state, null, List.of());
    }

    private static LakeWorld lake() {
        return new LakeWorld("lake", "Test", LakeSize.LARGE, 7L, 90.0, false);
    }

    /** Optimal sheet for a point of sail (the client's helm model: close-hauled ~1, beam ~0.54, run ~0). */
    private static double sheet(double offWind) {
        return Math.max(0, Math.min(1, 1 - (offWind - 30) / 130));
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

    /**
     * Sails `ticks` steps held at the same spot and on the same course,
     * `offWind` degrees off the wind, sails drawing fully, sheets loaded `load`.
     */
    private static long sail(LakeWorld world, BoatState boat, long from, int ticks, double knots, double offWind, double load) {
        long now = from;
        for (int t = 0; t < ticks; t++) {
            boat.setX(X);
            boat.setY(Y);
            boat.setHeading((270 + offWind) % 360);
            world.updateControls(new ControlInput(ID, 0, 1.0, load, false));
            world.tick(now, wind(now, knots));
            now += 50;
        }
        return now;
    }

    /** Steady speed on a course after a minute of sailing. */
    private static double speedOn(VesselClass vessel, double knots, double offWind, double load) {
        LakeWorld world = lake();
        BoatState boat = boat(world, vessel);
        sail(world, boat, T0, 1200, knots, offWind, load);
        assertThat(boat.isCapsized()).as("%s at %s kn, %s deg", vessel, knots, offWind).isFalse();
        return boat.getSpeed();
    }

    // ---- the beach catamaran -----------------------------------------------------------

    @Test
    void theBeachCatOutsailsTheSloopMostOfAllOnAReach() {
        for (double off : new double[] {50, 90, 120}) {
            double cat = speedOn(VesselClass.CATAMARAN, FAIR, off, sheet(off));
            double sloop = speedOn(VesselClass.SLOOP, FAIR, off, sheet(off));
            assertThat(cat).as("cat vs sloop at %s deg", off).isGreaterThan(sloop * 1.4);
            if (off >= 90) {
                assertThat(cat).as("reaching at %s deg", off).isGreaterThan(sloop * 1.8);
            }
        }
        // 15 kn of wind: some 13 kn on a beam reach, against the sloop's 7.
        assertThat(speedOn(VesselClass.CATAMARAN, FAIR, 90, sheet(90)) * 4).isBetween(12.0, 14.0);
        // In a strong breeze, sheets eased, it tops out at 20 kn (37 km/h).
        double top = speedOn(VesselClass.CATAMARAN, STRONG, 90, 0.5);
        assertThat(top).isCloseTo(VesselClass.CATAMARAN.maxSpeed(), org.assertj.core.data.Offset.offset(0.05));
        assertThat(VesselClass.CATAMARAN.maxSpeed() * 4).isEqualTo(20.0);
        assertThat(VesselClass.CATAMARAN.maxSpeed()).isGreaterThan(VesselClass.SLOOP.maxSpeed() * 2);
    }

    @Test
    void theBeachCatFliesAHullInABreezeAndCapsizesWhenOverpowered() {
        double flat = Multihulls.spec(VesselClass.CATAMARAN).flatHeel();
        // Light air, trimmed for the reach: both hulls in the water.
        LakeWorld light = lake();
        BoatState calm = boat(light, VesselClass.CATAMARAN);
        sail(light, calm, T0, 400, LIGHT, 90, sheet(90));
        assertThat(Math.abs(calm.getHeel())).isLessThanOrEqualTo(flat);
        assertThat(Multihulls.flying(VesselClass.CATAMARAN, calm.getHeel())).isFalse();

        // A breeze, trimmed for the reach: the windward hull flies - and it is the fastest way to sail.
        LakeWorld breezy = lake();
        BoatState flying = boat(breezy, VesselClass.CATAMARAN);
        sail(breezy, flying, T0, 400, BREEZY, 90, sheet(90));
        assertThat(flying.isCapsized()).isFalse();
        assertThat(Multihulls.flying(VesselClass.CATAMARAN, flying.getHeel())).isTrue();
        assertThat(Math.abs(flying.getHeel())).isBetween(flat + 2, 20.0);
        // Heeled to leeward: the wind blows toward +y, the boat heads +x, so to starboard.
        assertThat(flying.getHeel()).isPositive();
        assertThat(flying.getSpeed()).isGreaterThan(speedOn(VesselClass.CATAMARAN, BREEZY, 90, 0.3));

        // Strong wind, sheets hard in close-hauled: over she goes...
        LakeWorld strong = lake();
        BoatState over = boat(strong, VesselClass.CATAMARAN);
        long now = T0;
        int ticks = 0;
        while (!over.isCapsized() && ticks < 200) {
            now = sail(strong, over, now, 1, STRONG, 60, 1.0);
            ticks++;
        }
        assertThat(over.isCapsized()).as("capsized within 10 s").isTrue();
        assertThat(over.getSpeed()).isZero();
        // ...and is righted after a while, sheets let go, the hull a little worse for it.
        for (int t = 0; t < 120; t++) {
            strong.tick(now, wind(now, STRONG));
            now += 50;
        }
        assertThat(over.isCapsized()).isFalse();
        assertThat(over.getHeelLoad()).isZero();
        assertThat(over.getHealth()).isLessThan(100.0);

        // Eased right out, the same wind is no threat.
        LakeWorld eased = lake();
        BoatState safe = boat(eased, VesselClass.CATAMARAN);
        sail(eased, safe, T0, 400, STRONG, 60, 0.3);
        assertThat(safe.isCapsized()).isFalse();
    }

    @Test
    void sailingFastTheMultihullsFlyAHullOverAWideBandOfWind() {
        // Trimmed as the helm trims, on a close and a beam reach, in 15 to 25 kn of wind.
        for (VesselClass vessel : new VesselClass[] {VesselClass.CATAMARAN, VesselClass.TRIMARAN}) {
            for (double knots : new double[] {FAIR, BREEZY, STRONG}) {
                for (double off : new double[] {65, 90}) {
                    LakeWorld world = lake();
                    BoatState boat = boat(world, vessel);
                    sail(world, boat, T0, 1200, knots, off, sheet(off));
                    String what = String.format("%s in %s kn, %s deg off", vessel, knots * 2.5, off);
                    assertThat(boat.isCapsized()).as(what).isFalse();
                    assertThat(Multihulls.flying(vessel, boat.getHeel())).as(what).isTrue();
                }
            }
        }
    }

    @Test
    void theTrimaranGybesThroughDeadDownwindEvenWithTheJibBlanketed() {
        LakeWorld world = lake();
        BoatState tri = boat(world, VesselClass.TRIMARAN);
        tri.setY(20); // room to turn, well inside the lake
        // Running 10 deg off dead downwind, up to speed.
        long now = T0;
        for (int t = 0; t < 400; t++) {
            tri.setX(X);
            tri.setY(20);
            tri.setHeading(80);
            world.updateControls(new ControlInput(ID, 0, 1.0, 0.5, false, 1.0, 0, false, false, false, 0, 0, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
        }
        // Which way the helm turns her toward dead downwind (heading 90).
        double before = tri.getHeading();
        world.updateControls(new ControlInput(ID, 1, 1.0, 0.5, false, 1.0, 0, false, false, false, 0, 0, false));
        world.tick(now, wind(now, FAIR));
        now += 50;
        double helm = tri.getHeading() > before ? 1 : -1;
        // Full helm across the run with the main overpowering a flogging jib (rake = main - jib = 1):
        // nothing holds her off the gybe any more.
        int ticks = 0;
        while (ticks < 120 && Math.abs(tri.getHeading() - 80) < 20) {
            tri.setX(X);
            tri.setY(20);
            world.updateControls(new ControlInput(ID, helm, 1.0, 0.5, false, 1.0, 0, false, false, false, 0, 0, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
            ticks++;
        }
        assertThat(Math.abs(tri.getHeading() - 80)).as("through dead downwind and onto the other gybe within 6 s").isGreaterThanOrEqualTo(20);
    }

    @Test
    void aCrashGybeOnARunLurchesAMultihullButNeverCapsizesIt() {
        for (VesselClass vessel : new VesselClass[] {VesselClass.CATAMARAN, VesselClass.LUXCAT, VesselClass.TRIMARAN}) {
            LakeWorld world = lake();
            BoatState boat = boat(world, vessel);
            // Running in a strong breeze, sheets eased: the boom swings over with nothing to hold it.
            long now = sail(world, boat, T0, 200, STRONG, 170, 0.1);
            double before = boat.getSpeed();
            now = sail(world, boat, now, 1, STRONG, -170, 0.1);
            assertThat(boat.getSpeed()).as("%s lost way in the gybe", vessel).isLessThan(before * 0.8);
            assertThat(Math.abs(boat.getHeel())).as("%s lurched", vessel)
                .isGreaterThan(Multihulls.spec(vessel).flatHeel())
                .isLessThanOrEqualTo(Multihulls.spec(vessel).gybeLurch());
            for (int t = 0; t < 200; t++) {
                now = sail(world, boat, now, 1, STRONG, -170, 0.1);
                assertThat(boat.isCapsized()).as("%s after the gybe", vessel).isFalse();
            }
            assertThat(Multihulls.flying(vessel, boat.getHeel())).as("%s settled on the run", vessel).isFalse();
        }
        // The same gybe still lays a dinghy over hard.
        LakeWorld world = lake();
        BoatState omega = boat(world, VesselClass.OMEGA);
        long now = sail(world, omega, T0, 200, STRONG, 170, 0.1);
        sail(world, omega, now, 1, STRONG, -170, 0.1);
        assertThat(Math.abs(omega.getHeel())).isGreaterThan(20.0);
    }

    /** Puts the helm over from close-hauled on one tack to close-hauled on the other: {seconds, entry speed, slowest}. */
    private static double[] tack(VesselClass vessel) {
        LakeWorld world = lake();
        BoatState boat = boat(world, vessel);
        boat.setY(20); // room for the tack, well inside the lake
        long now = T0;
        for (int t = 0; t < 1200; t++) {
            boat.setX(X);
            boat.setY(20);
            boat.setHeading(325); // 55 deg off the wind
            world.updateControls(new ControlInput(ID, 0, 1.0, 0.8, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
        }
        double entry = boat.getSpeed();
        double slowest = entry;
        int ticks = 0;
        while (ticks < 400 && KiteFlight.wrap(boat.getHeading() - 270) > -55) {
            boat.setX(X);
            boat.setY(20);
            double off = Math.abs(KiteFlight.wrap(boat.getHeading() - 270));
            double drive = off < vessel.noGoDeg() ? 0 : 1.0; // the sails flog through the eye of the wind
            world.updateControls(new ControlInput(ID, -0.75, drive, drive * 0.8, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
            ticks++;
            slowest = Math.min(slowest, boat.getSpeed());
        }
        assertThat(boat.getHealth()).as("%s tacked in open water", vessel).isEqualTo(100.0);
        assertThat(boat.isCapsized()).isFalse();
        return new double[] {ticks * 0.05, entry, slowest};
    }

    @Test
    void theBeachCatTacksSlowerThanTheOmegaAndLosesMoreOfItsWay() {
        double[] cat = tack(VesselClass.CATAMARAN);
        double[] omega = tack(VesselClass.OMEGA);
        assertThat(cat[0]).as("seconds through the tack (Omega %s)", omega[0]).isGreaterThan(omega[0] * 1.15).isLessThan(5.0);
        assertThat(cat[2] / cat[1]).as("share of the way kept (Omega %s)", omega[2] / omega[1]).isLessThan(omega[2] / omega[1] * 0.6);
        // Off the wind it is the nimbler boat: it turns faster than the sloop.
        assertThat(VesselClass.CATAMARAN.turnGain()).isGreaterThan(VesselClass.SLOOP.turnGain());
        assertThat(VesselClass.CATAMARAN.turnGain()).isLessThan(VesselClass.OMEGA.turnGain());
    }

    @Test
    void theBeachCatRidesOverALagoonBar() {
        LakeWorld world = null;
        for (long seed = 1; seed < 60 && world == null; seed++) {
            LakeWorld w = new LakeWorld("lake", "Test", LakeSize.MEDIUM, seed, 90.0, false);
            if (!w.lagoonsForTest().isEmpty()) {
                world = w;
            }
        }
        assertThat(world).isNotNull();
        double[] lagoon = world.lagoonsForTest().get(0);
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(VesselClass.CATAMARAN);
        boat.setX(lagoon[0]);
        boat.setY(lagoon[1]);
        boat.setAnchored(false);
        long now = T0;
        for (int t = 0; t < 20; t++) {
            world.updateControls(new ControlInput(ID, 0, 0, 0, false));
            world.tick(now);
            now += 50;
        }
        assertThat(world.inShoalForTest(boat.getX(), boat.getY())).as("stays in the lagoon").isTrue();
        assertThat(boat.getHealth()).isEqualTo(100.0);
        assertThat(VesselClass.CATAMARAN.shallowDraft()).isTrue();
        assertThat(VesselClass.LUXCAT.shallowDraft()).isFalse();
        assertThat(VesselClass.TRIMARAN.shallowDraft()).isFalse();
    }

    @Test
    void theBeachCatRunsUpASandyBeachUnhurtWhereTheSloopScrapesItsKeel() {
        LakeWorld world = lake();
        double[] beach = null;
        for (double y = 8; y < 150 && beach == null; y += 1) {
            for (double x = 10; x < 270 && beach == null; x += 0.25) {
                if (world.isLandForTest(x, y) && world.beachHeightForTest(x, y) < 0.05
                    && world.beachHeightForTest(x + 1.5, y) < 0.08 && clearWater(world, x - 4, x - 0.3, y, 0.6)) {
                    beach = new double[] {x, y};
                }
            }
        }
        assertThat(beach).as("a low sandy beach with open water west of it").isNotNull();
        double[] cat = runAshore(world, VesselClass.CATAMARAN, beach);
        assertThat(cat[0]).as("the cat is unhurt").isEqualTo(100.0);
        assertThat(cat[1]).as("it stopped at the water's edge").isLessThan(1.0);
        assertThat(cat[2]).as("its bows never ran up onto the dry sand").isZero();
        double[] sloop = runAshore(lake(), VesselClass.SLOOP, beach);
        assertThat(sloop[0]).as("a keelboat scrapes").isLessThan(100.0);
    }

    /** Sails east onto the beach for 4 s: {health, speed, ticks with the bow on dry land}. */
    private static double[] runAshore(LakeWorld world, VesselClass vessel, double[] beach) {
        world.addBoat(ID, "Ala");
        BoatState boat = world.boatForTest(ID);
        boat.setVessel(vessel);
        boat.setX(beach[0] - 2.5);
        boat.setY(beach[1]);
        boat.setHeading(0);
        boat.setSpeed(3);
        boat.setAnchored(false);
        long now = T0;
        int bowAshore = 0;
        for (int t = 0; t < 80; t++) {
            boat.setHeading(0);
            world.updateControls(new ControlInput(ID, 0, 1.0, 0.5, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
            if (world.isLandForTest(boat.getX() + 0.5, boat.getY())) {
                bowAshore++;
            }
        }
        return new double[] {boat.getHealth(), boat.getSpeed(), bowAshore};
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

    // ---- the cruising catamaran ----------------------------------------------------------

    @Test
    void theCruisingCatIsSlowerThanTheBeachCatButHardlyHeelsAndNeverCapsizes() {
        assertThat(speedOn(VesselClass.LUXCAT, FAIR, 90, sheet(90)))
            .isLessThan(speedOn(VesselClass.CATAMARAN, FAIR, 90, sheet(90)) * 0.75)
            .isGreaterThan(speedOn(VesselClass.SLOOP, FAIR, 90, sheet(90)));
        // Trimmed for a reach in a fair breeze, both hulls stay down.
        LakeWorld fair = lake();
        BoatState cruising = boat(fair, VesselClass.LUXCAT);
        sail(fair, cruising, T0, 600, FAIR, 90, sheet(90));
        assertThat(Multihulls.flying(VesselClass.LUXCAT, cruising.getHeel())).isFalse();
        // A gale, sheets hard in on a beam reach: the beach cat goes over at once; the big one
        // lifts her windward hull a few degrees and sails on.
        LakeWorld world = lake();
        BoatState lux = boat(world, VesselClass.LUXCAT);
        long now = T0;
        double maxHeel = 0;
        for (int t = 0; t < 400; t++) {
            now = sail(world, lux, now, 1, GALE, 90, 1.0);
            maxHeel = Math.max(maxHeel, Math.abs(lux.getHeel()));
            assertThat(lux.isCapsized()).isFalse();
        }
        assertThat(maxHeel).as("a few degrees").isLessThan(8.0).isGreaterThan(Multihulls.spec(VesselClass.LUXCAT).flatHeel());
        assertThat(Multihulls.flying(VesselClass.LUXCAT, lux.getHeel())).isTrue();
        assertThat(lux.getSpeed()).as("13.6 kn at the most").isCloseTo(VesselClass.LUXCAT.maxSpeed(), org.assertj.core.data.Offset.offset(0.05));

        LakeWorld other = lake();
        BoatState beachCat = boat(other, VesselClass.CATAMARAN);
        sail(other, beachCat, T0, 200, GALE, 90, 1.0);
        assertThat(beachCat.isCapsized()).isTrue();
    }

    private static ControlInput inboard(double throttle, boolean on) {
        // An inboard has nothing to lower: the client may send engineDown either way.
        return new ControlInput(ID, 0, 0, 0, false, 0, 0, false, false, false, 0, 0, false, false, on, throttle);
    }

    @Test
    void theCruisingCatMotorsOnItsInboardsAheadAndAstern() {
        LakeWorld world = lake();
        BoatState lux = boat(world, VesselClass.LUXCAT);
        long now = T0;
        for (int t = 0; t < 400; t++) {
            world.updateControls(inboard(1, true));
            lux.setY(Y);
            world.tick(now, wind(now, 0.2));
            now += 50;
        }
        // (the waves surge her a few hundredths either way)
        assertThat(lux.getSpeed()).as("about 9 kn under power").isBetween(2.0, VesselClass.LUXCAT.motorSpeed() + 0.05);
        assertThat(lux.isEngineDown()).as("an inboard's props are in the water while it runs").isTrue();
        BoatStateDto dto = world.tick(now, wind(now, 0.2)).boats().get(0);
        now += 50;
        assertThat(dto.vessel()).isEqualTo("luxcat");
        assertThat(dto.engineOn()).isTrue();
        assertThat(dto.throttle()).isEqualTo(1.0);
        for (int t = 0; t < 400; t++) {
            world.updateControls(inboard(-1, true));
            lux.setY(Y);
            world.tick(now, wind(now, 0.2));
            now += 50;
        }
        assertThat(lux.isReversing()).isTrue();
        assertThat(lux.getSpeed()).isBetween(0.35 * VesselClass.LUXCAT.motorSpeed(), 0.45 * VesselClass.LUXCAT.motorSpeed());
        // Stopped, the engines do nothing (and an idle inboard does not drag like a lowered outboard).
        for (int t = 0; t < 600; t++) {
            world.updateControls(inboard(1, false));
            lux.setY(Y);
            world.tick(now, wind(now, 0.2));
            now += 50;
        }
        assertThat(lux.getHealth()).as("open water all the way").isEqualTo(100.0);
        assertThat(lux.getSpeed()).isLessThan(0.05);
        assertThat(lux.isEngineDown()).isFalse();
        assertThat(VesselClass.LUXCAT.inboard()).isTrue();
        assertThat(VesselClass.TRIMARAN.inboard()).isTrue();
        assertThat(VesselClass.CATAMARAN.hasEngine()).as("a beach cat has none").isFalse();
    }

    // ---- the trimaran ------------------------------------------------------------------

    @Test
    void theTrimaranIsHugeInThePhysicsToo() {
        VesselClass tri = VesselClass.TRIMARAN;
        // 32 m x 23 m: the outline reaches 6.25 units fore and aft and 4.6 across.
        double[][] pts = HullFootprint.points(tri);
        double minX = Double.MAX_VALUE;
        double maxX = -Double.MAX_VALUE;
        double maxY = 0;
        for (double[] p : pts) {
            minX = Math.min(minX, p[0]);
            maxX = Math.max(maxX, p[0]);
            maxY = Math.max(maxY, Math.abs(p[1]));
        }
        assertThat(maxX - minX).isBetween(6.0, 6.5);
        assertThat(2 * maxY).isBetween(4.4, 4.7);
        assertThat(tri.collisionRadius()).isGreaterThan(3.0);
        assertThat(tri.hitRadius()).isGreaterThan(2.5);
        assertThat(tri.collisionRadius()).isGreaterThan(VesselClass.SCHOONER.collisionRadius() * 2.5);

        // A sloop three units off its centre - inside its float - is pushed out to its full size.
        LakeWorld world = lake();
        BoatState trimaran = boat(world, tri);
        trimaran.setX(80);
        trimaran.setAnchored(true);
        world.addBoat("sloop", "Ola");
        BoatState sloop = world.boatForTest("sloop");
        sloop.setX(83);
        sloop.setY(Y);
        sloop.setAnchored(true);
        world.tick(T0, wind(T0, 1));
        double gap = Math.hypot(sloop.getX() - trimaran.getX(), sloop.getY() - trimaran.getY());
        assertThat(gap).isGreaterThanOrEqualTo(tri.collisionRadius() + VesselClass.SLOOP.collisionRadius() - 0.05);
        assertThat(VesselClass.TRIMARAN.armed()).isFalse();
    }

    @Test
    void theTrimaranOutrunsTheWindOnAReach() {
        // Fair breeze and a breeze: well over the wind speed (HUD knots: boat x4, wind x2.5).
        for (double knots : new double[] {FAIR, BREEZY}) {
            double speed = speedOn(VesselClass.TRIMARAN, knots, 90, sheet(90));
            assertThat(speed * 4).as("boat kn in %s kn of wind", knots * 2.5).isGreaterThan(knots * 2.5 * 1.35);
        }
        // In a gale it tops out at 44 kn (81 km/h), the fastest thing under sail.
        assertThat(speedOn(VesselClass.TRIMARAN, GALE, 110, 0.4)).isCloseTo(11.0, org.assertj.core.data.Offset.offset(0.05));
        assertThat(VesselClass.TRIMARAN.maxSpeed()).isGreaterThan(VesselClass.KITE.maxSpeed() * 2);
    }

    @Test
    void theTrimaranIsSlowToGetGoingAndToTurn() {
        double full = speedOn(VesselClass.TRIMARAN, BREEZY, 90, sheet(90));
        double sloopFull = speedOn(VesselClass.SLOOP, BREEZY, 90, sheet(90));
        LakeWorld a = lake();
        BoatState tri = boat(a, VesselClass.TRIMARAN);
        sail(a, tri, T0, 60, BREEZY, 90, sheet(90));
        LakeWorld b = lake();
        BoatState sloop = boat(b, VesselClass.SLOOP);
        sail(b, sloop, T0, 60, BREEZY, 90, sheet(90));
        assertThat(tri.getSpeed() / full).as("trimaran: share of its speed after 3 s").isLessThan(0.6);
        assertThat(sloop.getSpeed() / sloopFull).as("sloop: share of its speed after 3 s").isGreaterThan(0.9);

        // A second of 45 deg of helm at speed: the sloop swings 70 deg, the trimaran a third of that.
        double triTurn = turnInOneSecond(VesselClass.TRIMARAN);
        double sloopTurn = turnInOneSecond(VesselClass.SLOOP);
        assertThat(triTurn).isLessThan(sloopTurn * 0.4).isGreaterThan(10);
        assertThat(tack(VesselClass.TRIMARAN)[0]).as("seconds to tack").isGreaterThan(tack(VesselClass.SLOOP)[0] * 2);
    }

    private static double turnInOneSecond(VesselClass vessel) {
        LakeWorld world = lake();
        BoatState boat = boat(world, vessel);
        long now = sail(world, boat, T0, 1200, FAIR, 90, sheet(90));
        double before = boat.getHeading();
        for (int t = 0; t < 20; t++) {
            boat.setX(X);
            boat.setY(Y);
            world.updateControls(new ControlInput(ID, 0.75, 1.0, sheet(90), false));
            world.tick(now, wind(now, FAIR));
            now += 50;
        }
        return Math.abs(KiteFlight.wrap(boat.getHeading() - before));
    }

    @Test
    void theTrimaranFliesItsWindwardFloatInABreeze() {
        double flat = Multihulls.spec(VesselClass.TRIMARAN).flatHeel();
        LakeWorld calm = lake();
        BoatState light = boat(calm, VesselClass.TRIMARAN);
        sail(calm, light, T0, 600, LIGHT, 90, sheet(90));
        assertThat(Multihulls.flying(VesselClass.TRIMARAN, light.getHeel())).isFalse();

        LakeWorld breeze = lake();
        BoatState tri = boat(breeze, VesselClass.TRIMARAN);
        sail(breeze, tri, T0, 1200, BREEZY, 90, sheet(90));
        assertThat(tri.isCapsized()).isFalse();
        assertThat(Multihulls.flying(VesselClass.TRIMARAN, tri.getHeel())).isTrue();
        assertThat(tri.getHeel()).isBetween(flat + 1, 12.0);

        // Strong wind and the sheets hauled in hard on a reach: even a trimaran goes over.
        LakeWorld strong = lake();
        BoatState over = boat(strong, VesselClass.TRIMARAN);
        sail(strong, over, T0, 600, STRONG, 90, 1.0);
        assertThat(over.isCapsized()).isTrue();
    }

    @Test
    void aNewTrimaranLaunchesWithItsWholeOutlineInOpenWaterNearAHarbour() {
        for (long seed = 1; seed < 8; seed++) {
            LakeWorld world = new LakeWorld("lake", "Port", LakeSize.MEDIUM, seed, 90.0, false);
            if (world.docksForTest().isEmpty()) {
                continue;
            }
            world.addBoat(ID, "Ala");
            BoatState boat = world.boatForTest(ID);
            world.chooseVessel(ID, VesselClass.TRIMARAN);
            world.tick(T0, wind(T0, FAIR));
            assertThat(boat.getVessel()).isEqualTo(VesselClass.TRIMARAN);
            assertThat(boat.isAnchored()).isTrue();
            for (double[] p : outline(boat)) {
                assertThat(world.isLandForTest(p[0], p[1]) || world.inShoalForTest(p[0], p[1]))
                    .as("seed %d: hull point %s,%s aground", seed, p[0], p[1]).isFalse();
                assertThat(p[0]).isBetween(0.0, 84.0);
                assertThat(p[1]).isBetween(0.0, 84.0 * 9 / 16);
            }
            // Off a harbour: out of its bay if need be, but not across the lake.
            double nearest = world.docksForTest().stream()
                .mapToDouble(d -> Math.hypot(d[0] - boat.getX(), d[1] - boat.getY())).min().orElseThrow();
            assertThat(nearest).as("seed %d: off a harbour", seed).isLessThan(25.0);
        }
    }

    @Test
    void theTrimaranRunsAgroundWithItsBowNotItsMiddle() {
        LakeWorld world = lake();
        double[] shore = null;
        for (double y = 12; y < 140 && shore == null; y += 1) {
            for (double x = 20; x < 260 && shore == null; x += 0.25) {
                if (world.isLandForTest(x, y) && clearWater(world, x - 12, x - 0.25, y, 2.6)) {
                    shore = new double[] {x, y};
                }
            }
        }
        assertThat(shore).as("a shore with open water west of it").isNotNull();
        world.addBoat(ID, "Ala");
        BoatState tri = world.boatForTest(ID);
        tri.setVessel(VesselClass.TRIMARAN);
        tri.setX(shore[0] - 7);
        tri.setY(shore[1]);
        tri.setHeading(0);
        tri.setSpeed(4);
        tri.setAnchored(false);
        long now = T0;
        double closest = Double.MAX_VALUE;
        for (int t = 0; t < 120; t++) {
            tri.setHeading(0);
            world.updateControls(new ControlInput(ID, 0, 1.0, 0.5, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
            closest = Math.min(closest, shore[0] - tri.getX());
            for (double[] p : outline(tri)) {
                assertThat(world.isLandForTest(p[0] - 0.3, p[1])).as("tick %d: hull point deep in land", t).isFalse();
            }
        }
        assertThat(closest).as("its middle stays a bow's length off the shore").isGreaterThan(2.5);
        assertThat(tri.getHealth()).as("the bow struck").isLessThan(100.0);
        assertThat(tri.getSpeed()).isLessThan(1.0);
    }

    @Test
    void theTrimaransOutlineStaysInsideTheLakeEdge() {
        LakeWorld world = lake();
        BoatState tri = boat(world, VesselClass.TRIMARAN);
        tri.setX(8);
        tri.setY(5);
        tri.setHeading(180); // west, at the lake edge
        tri.setSpeed(5);
        long now = T0;
        for (int t = 0; t < 200; t++) {
            tri.setHeading(180);
            tri.setY(5);
            world.updateControls(new ControlInput(ID, 0, 1.0, 0.5, false));
            world.tick(now, wind(now, FAIR));
            now += 50;
            for (double[] p : outline(tri)) {
                assertThat(p[0]).as("tick %d", t).isGreaterThanOrEqualTo(-1e-6);
                assertThat(p[1]).as("tick %d", t).isGreaterThanOrEqualTo(-1e-6);
            }
        }
        assertThat(tri.getX()).as("its bow at the edge").isCloseTo(3.2, org.assertj.core.data.Offset.offset(0.05));
        assertThat(tri.getSpeed()).as("the way into the edge is gone").isLessThan(0.5);
    }

    @Test
    void aBigHullIsRepairedAtAnchorOffAQuay() {
        // A spot 3.5 off a quay (a yacht must lie within 2.5) with room for the hull to swing at anchor.
        double swing = HullFootprint.radius(VesselClass.LUXCAT) + 0.1;
        LakeWorld world = null;
        double[] spot = null;
        for (long seed = 1; seed < 50 && spot == null; seed++) {
            LakeWorld w = new LakeWorld("lake", "Port", LakeSize.MEDIUM, seed, 90.0, false);
            for (double[] dock : w.docksForTest()) {
                for (int a = 0; a < 32 && spot == null; a++) {
                    double ang = Math.PI * 2 * a / 32;
                    double x = dock[0] + Math.cos(ang) * 3.5;
                    double y = dock[1] + Math.sin(ang) * 3.5;
                    if (openCircle(w, x, y, swing)) {
                        spot = new double[] {x, y};
                        world = w;
                    }
                }
            }
        }
        assertThat(spot).isNotNull();
        world.addBoat(ID, "Ala");
        BoatState lux = world.boatForTest(ID);
        lux.setVessel(VesselClass.LUXCAT);
        lux.setX(spot[0]);
        lux.setY(spot[1]);
        lux.setAnchored(true);
        lux.setHealth(50);
        long now = System.currentTimeMillis();
        for (int t = 0; t < 40; t++) {
            world.updateControls(new ControlInput(ID, 0, 0, 0, true));
            world.tick(now + t * 50L);
        }
        assertThat(lux.isRepairing()).isTrue();
        assertThat(lux.getHealth()).isGreaterThan(50.0);
    }

    /** No land or lagoon shoal within `radius` of (x, y). */
    private static boolean openCircle(LakeWorld world, double x, double y, double radius) {
        for (double r = 0; r <= radius; r += radius / 4) {
            for (int a = 0; a < 24; a++) {
                double ang = Math.PI * 2 * a / 24;
                double px = x + Math.cos(ang) * r;
                double py = y + Math.sin(ang) * r;
                if (world.isLandForTest(px, py) || world.inShoalForTest(px, py)) {
                    return false;
                }
            }
        }
        return true;
    }

    /** Hull outline points in world coordinates. */
    private static double[][] outline(BoatState boat) {
        double[][] pts = HullFootprint.points(boat.getVessel());
        double h = Math.toRadians(boat.getHeading());
        double[][] out = new double[pts.length][];
        for (int i = 0; i < pts.length; i++) {
            double[] p = pts[i];
            out[i] = new double[] {boat.getX() + p[0] * Math.cos(h) - p[1] * Math.sin(h),
                boat.getY() + p[0] * Math.sin(h) + p[1] * Math.cos(h)};
        }
        return out;
    }
}
