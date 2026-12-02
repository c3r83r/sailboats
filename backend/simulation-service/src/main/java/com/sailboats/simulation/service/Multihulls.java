package com.sailboats.simulation.service;

import com.sailboats.simulation.model.VesselClass;

/**
 * How the sailing multihulls (the beach catamaran, the cruising catamaran and
 * the trimaran) stand up to their rig. A monohull dinghy heels in proportion to
 * the rig's heeling force; a multihull hardly heels at all while every hull is
 * in the water - its righting moment is the boat's weight on half the beam -
 * until the heeling force overcomes it. Then the windward hull (or float) lifts
 * clear and the heel grows with every extra bit of pressure, and past the
 * capsize angle it goes over (podręcznik: a catamaran does not heel, it flies a
 * hull). Sailing fast on a reach in a breeze, trimmed as the helm trims, the
 * beach cat and the trimaran fly a hull over a wide band of wind: the beach cat
 * from some 10 kn of wind to well over 25, the trimaran from about 8 kn to more
 * than 30. Only sheets hauled in hard on a reach in a strong breeze (or a
 * close reach in a near gale) put them over. The big cruising cat lifts a hull
 * only when hard pressed, a few degrees, and never goes over.
 *
 * <p>Pressure is the same rig pressure the keelboats heel with (true wind x
 * apparent-wind factor x sheet load x the lateral share), in wind units
 * (1 = 10 kn on the HUD).
 *
 * <p>A light cat also stops quickly head to wind (little momentum, a lot of
 * windage, no keel to carry her through), so it tacks more slowly than a
 * monohull and can stall in irons; flying a hull just clear of the water is
 * its fastest trim.
 */
final class Multihulls {

    /**
     * @param flatHeel   heel (deg) reached with every hull still in the water,
     *                   at {@code lift}
     * @param lift       rig pressure at which the windward hull / float lifts
     * @param flyBoost   drive while flying a hull, up to {@link #PRESSED_SHARE} of the
     *                   capsize heel (1 = no faster: the cruising cat only digs her lee bow in)
     * @param ironsBrake how much sooner it loses its way in the no-go zone (x the coasting response)
     * @param gybeLurch  the most (deg) a crash gybe throws her over. The boom slamming across
     *                   pops the new windward hull up for a moment, but with the wind astern
     *                   there is little pressure to keep it there, so the lurch alone never
     *                   capsizes a multihull, unlike a dinghy.
     */
    record Spec(double flatHeel, double lift, double flyBoost, double ironsBrake, double gybeLurch) {
    }

    /** Beyond this share of the capsize heel a flying hull is over-pressed: no extra speed. */
    static final double PRESSED_SHARE = 0.75;
    /** A hull counts as flying this far (deg) past the heel it reaches with every hull down. */
    static final double FLY_MARGIN = 0.5;

    private static final Spec CATAMARAN = new Spec(4.0, 0.85, 1.06, 3.5, 15.0);
    private static final Spec LUXCAT = new Spec(3.0, 2.2, 1.0, 1.6, 4.0);
    private static final Spec TRIMARAN = new Spec(2.0, 0.8, 1.04, 1.3, 8.0);
    // On foils (service/Foils): the foils' own lift keeps them flatter, and flying
    // a hull adds nothing - the foil is what makes them fast.
    private static final Spec FOILCAT = new Spec(3.0, 1.1, 1.0, 3.0, 12.0);
    private static final Spec FOILTRI = new Spec(2.0, 0.9, 1.0, 1.3, 8.0);

    private Multihulls() {
    }

    /** The multihull's spec, or null for any other vessel. */
    static Spec spec(VesselClass v) {
        return switch (v) {
            case CATAMARAN -> CATAMARAN;
            case LUXCAT -> LUXCAT;
            case TRIMARAN -> TRIMARAN;
            case FOILCAT -> FOILCAT;
            case FOILTRI -> FOILTRI;
            default -> null;
        };
    }

    /**
     * Heel (deg, magnitude) the rig pressure holds the boat at: a little while
     * every hull is down, then {@code vessel.heelGain()} more per unit of
     * pressure once the windward hull is up.
     */
    static double heel(VesselClass v, double pressure) {
        Spec s = spec(v);
        double p = Double.isFinite(pressure) ? Math.max(0, pressure) : 0;
        if (s == null) {
            return 0;
        }
        if (p <= s.lift()) {
            return s.flatHeel() * p / s.lift();
        }
        return s.flatHeel() + v.heelGain() * (p - s.lift());
    }

    /** True while the windward hull (float) is clear of the water. */
    static boolean flying(VesselClass v, double heelDeg) {
        Spec s = spec(v);
        return s != null && Math.abs(heelDeg) > s.flatHeel() + FLY_MARGIN;
    }

    /** How far (deg, magnitude) a crash gybe throws the boat: a multihull no further than its spec allows. */
    static double gybeLurch(VesselClass v, double dinghyLurch) {
        Spec s = spec(v);
        return s == null ? dinghyLurch : Math.min(dinghyLurch, s.gybeLurch());
    }

    /** Drive factor for the current heel: a little more with a hull just clear of the water. */
    static double driveFactor(VesselClass v, double heelDeg) {
        Spec s = spec(v);
        if (s == null || !flying(v, heelDeg) || Math.abs(heelDeg) > PRESSED_SHARE * v.capsizeDeg()) {
            return 1.0;
        }
        return s.flyBoost();
    }

    /** Coasting response factor: in the no-go zone a multihull loses its way sooner. */
    static double coastFactor(VesselClass v, double beta) {
        Spec s = spec(v);
        return s != null && Math.abs(beta) < v.noGoDeg() ? s.ironsBrake() : 1.0;
    }
}
