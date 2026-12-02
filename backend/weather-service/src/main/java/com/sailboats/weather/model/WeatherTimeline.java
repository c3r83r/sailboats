package com.sailboats.weather.model;

import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherSettingsDto;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/**
 * The planned weather of a lake: consecutive regime segments generated ahead of
 * time by a Markov chain (time-of-day aware), with wind shifts at fronts. The
 * plan is the "truth" the lake will live through; forecasts sample it with
 * errors (see {@link WeatherModel#issueForecast}).
 *
 * <p>A lake created with fixed weather has a single, endless segment. Dynamic
 * weather has a pace: slow (long, settled regimes), dynamic, or very dynamic
 * (short regimes, more squalls and storms).
 *
 * <p>On top of the regimes: a warm front announces itself with thickening
 * cirrus and then altostratus well before the rain, a cold front with
 * cirrocumulus and stratocumulus; fog lifts into a low deck that breaks up; in
 * fair weather the cumulus and the thermal part of the wind follow the sun
 * (the wind on dynamic weather only; a fixed lake keeps a steady wind).
 */
final class WeatherTimeline {

    /** Blend length between regimes; cold fronts arrive much faster. */
    static final double TRANSITION_MINUTES = 8;
    static final double COLD_FRONT_MINUTES = 3;
    private static final double MAX_WIND_OFFSET = 75;

    /**
     * Warm-front precursors (podręcznik s. 134-136): cirrus thickens into
     * cirrostratus from this many game minutes before the front, ...
     */
    static final double HERALD_CIRRUS_MINUTES = 90;
    /** ... and a grey altostratus sheet spreads during the last 45 minutes. */
    static final double HERALD_ALTOSTRATUS_MINUTES = 45;
    private static final double HERALD_CIRRUS = 0.8;
    private static final double HERALD_ALTOSTRATUS = 0.6;

    /**
     * Cold-front precursors (s. 136-137): high cirrocumulus "baranki" from this
     * many game minutes before a cold front or the showers of unstable air ...
     */
    static final double HERALD_CIRROCUMULUS_MINUTES = 60;
    /** ... and a broken stratocumulus deck, still dry, during the last 30. */
    static final double HERALD_STRATOCUMULUS_MINUTES = 30;
    private static final double HERALD_CIRROCUMULUS = 0.35;
    private static final double HERALD_STRATOCUMULUS = 0.3;

    /** Fog lifts into a low stratus deck this thick that breaks up and is gone in this many game minutes. */
    static final double FOG_LIFT_DECK = 0.8;
    static final double FOG_LIFT_MINUTES = 45;

    /** Share of the daytime cloud cover of settled weather left at night, when its cumulus are gone. */
    static final double NIGHT_CLOUD = 0.15;

    /** Diurnal thermal cycle (s. 130): wind relative to the regime's nominal value at the 13-14 h peak. */
    static final double THERMAL_PEAK = 1.15;

    record Segment(double start, double end, Regime regime, double windOffset, double strength) {
    }

    /**
     * Blended conditions at one moment of the plan. The sky: {@code stratus},
     * {@code altostratus} and {@code cirrus} cover the low, mid and high decks;
     * {@code stratocumulus} and {@code cirrocumulus} are the parts of the low
     * and the high deck broken into cells (never more than the deck);
     * {@code cumulus} is the fair-weather cumulus, a share of the most the
     * lake holds.
     */
    record Conditions(Regime regime, double windOffset, double windKnots, double gustiness, double cloudCover,
                      double rain, double storm, double fog, double pressure, double stratus, double altostratus,
                      double cirrus, double convectiveRain, double stratocumulus, double cirrocumulus,
                      double cumulus) {

        /** The same moment under another sky. */
        Conditions withSky(double cloudCover, double stratus, double altostratus, double cirrus,
                           double stratocumulus, double cirrocumulus, double cumulus) {
            return new Conditions(regime, windOffset, windKnots, gustiness, cloudCover, rain, storm, fog, pressure,
                stratus, altostratus, cirrus, convectiveRain, stratocumulus, cirrocumulus, cumulus);
        }

        /** A broken deck of stratocumulus (at least {@code cover}) at the low level. */
        Conditions withStratocumulus(double cover) {
            return withSky(cloudCover, Math.max(stratus, cover), altostratus, cirrus,
                Math.max(stratocumulus, cover), cirrocumulus, cumulus);
        }
    }

    /**
     * Winter: cold, stable air - no thunderstorms (a cumulonimbus is a rare
     * guest, so cells keep this share of their storm), and a weak sun barely
     * stirs a thermal breeze (this share of the summer swing) and grows only a
     * few flat cumulus (this share of the summer's) ...
     */
    static final double WINTER_STORM_SHARE = 0.03;
    static final double WINTER_THERMAL_SHARE = 0.3;
    static final double WINTER_CUMULUS_SHARE = 0.3;
    /**
     * ... while fair or breezy weather often keeps a grey stratocumulus deck
     * under the inversion of the cold, humid air. A calm high stays clear and
     * frosty.
     */
    static final double WINTER_STRATOCUMULUS = 0.35;

    private final Random rng;
    private final double startHour;
    private final String pace;
    private final double durationFactor;
    private final boolean winter;
    private final List<Segment> segments = new ArrayList<>();

    WeatherTimeline(long seed, double startHour, Regime first, WeatherSettingsDto settings) {
        this(seed, startHour, first, settings, Season.SUMMER);
    }

    WeatherTimeline(long seed, double startHour, Regime first, WeatherSettingsDto settings, Season season) {
        this.rng = new Random(seed);
        this.startHour = startHour;
        this.winter = Season.orSummer(season).snowy();
        WeatherSettingsDto s = WeatherSettingsDto.normalize(settings);
        this.pace = s.fixed() ? "fixed" : s.pace();
        this.durationFactor = switch (pace) {
            case "slow" -> 1.8;
            case "very_dynamic" -> 0.45;
            default -> 1.0;
        };
        if (s.fixed()) {
            segments.add(new Segment(0, Double.MAX_VALUE, first, 0, 1.0));
        } else {
            segments.add(new Segment(0, duration(first), first, 0, 0.9 + rng.nextDouble() * 0.2));
        }
    }

    /** Make sure the plan reaches at least {@code untilMinutes}. */
    void extendTo(double untilMinutes) {
        while (last().end() < untilMinutes) {
            Segment prev = last();
            double hour = hourAt(prev.end());
            Regime next = pickNext(prev.regime(), hour);
            double offset = prev.windOffset();
            if (next.coldFront()) {
                offset += 30 + rng.nextDouble() * 30;     // veer
            } else if (next.warmFront()) {
                offset -= 15 + rng.nextDouble() * 15;     // back
            } else if (next.showery()) {
                offset += 10 + rng.nextDouble() * 10;     // cold, unstable air: veer a little
            } else {
                offset *= 0.4 + rng.nextDouble() * 0.3;   // settle toward the prevailing wind
                offset += (rng.nextDouble() - 0.5) * 20;
            }
            offset = Math.max(-MAX_WIND_OFFSET, Math.min(MAX_WIND_OFFSET, offset));
            segments.add(new Segment(prev.end(), prev.end() + duration(next), next, offset,
                0.85 + rng.nextDouble() * 0.3));
        }
    }

    /** Drop segments that ended long ago. */
    void forgetBefore(double minutes) {
        while (segments.size() > 2 && segments.get(1).end() < minutes) {
            segments.remove(0);
        }
    }

    Segment segmentAt(double minutes) {
        return segments.get(indexAt(minutes));
    }

    private int indexAt(double minutes) {
        for (int i = 0; i < segments.size(); i++) {
            if (minutes < segments.get(i).end()) {
                return i;
            }
        }
        return segments.size() - 1;
    }

    /** Conditions at {@code minutes}, blended across the change of regime. */
    Conditions at(double minutes) {
        int idx = indexAt(minutes);
        Segment cur = segments.get(idx);
        Conditions now = local(cur, idx, minutes);
        if (idx == 0) {
            return now;
        }
        double len = cur.regime().coldFront() ? COLD_FRONT_MINUTES : TRANSITION_MINUTES;
        double blend = smooth((minutes - cur.start()) / len);
        return blend >= 1 ? now : lerp(local(segments.get(idx - 1), idx - 1, minutes), now, blend);
    }

    /**
     * A segment's own conditions at {@code minutes}: the season, the time of
     * day, fog lifting from before and the precursors of the next front.
     */
    private Conditions local(Segment s, int idx, double minutes) {
        Conditions c = of(s);
        if (winter) {
            c = wintry(c);
        }
        double hour = hourAt(minutes);
        c = sunlit(c, hour);
        if (idx > 0) {
            c = lifting(c, segments.get(idx - 1), s, minutes);
        }
        if (idx + 1 < segments.size()) {
            c = heralded(c, segments.get(idx + 1), minutes);
        }
        c = covered(c);
        if ("fixed".equals(pace)) {
            return c;
        }
        double cloud = Math.max(c.cloudCover(), c.altostratus());
        double thermal = diurnal(c.regime(), hour, cloud);
        if (winter) {
            thermal = 1 + (thermal - 1) * WINTER_THERMAL_SHARE;
        }
        return withWind(c, c.windKnots() * thermal);
    }

    /**
     * Winter air: practically no cumulonimbus (snow showers come from smaller
     * convective cells), few cumulus, and stratocumulus in fair weather.
     */
    private static Conditions wintry(Conditions c) {
        Conditions w = new Conditions(c.regime(), c.windOffset(), c.windKnots(), c.gustiness(), c.cloudCover(),
            c.rain(), c.storm() * WINTER_STORM_SHARE, c.fog(), c.pressure(), c.stratus(), c.altostratus(),
            c.cirrus(), c.convectiveRain(), c.stratocumulus(), c.cirrocumulus(), c.cumulus() * WINTER_CUMULUS_SHARE);
        boolean grey = c.regime() == Regime.FAIR || c.regime() == Regime.BREEZY;
        return grey ? w.withStratocumulus(WINTER_STRATOCUMULUS) : w;
    }

    boolean winter() {
        return winter;
    }

    /**
     * Fair-weather cumulus are the sun's work (podręcznik s. 132-133): they
     * grow out of the warm air rising from the ground by day only, so settled
     * weather has none at night and its cloud cover is nearly gone with them.
     * Showers and storms keep their clouds day and night.
     */
    private static Conditions sunlit(Conditions c, double hour) {
        if (!c.regime().settled()) {
            return c;
        }
        double day = convection(hour);
        return c.withSky(c.cloudCover() * (NIGHT_CLOUD + (1 - NIGHT_CLOUD) * day), c.stratus(), c.altostratus(),
            c.cirrus(), c.stratocumulus(), c.cirrocumulus(), c.cumulus() * day);
    }

    /**
     * Strength 0..1 of the fair-weather convection at {@code hour}: none at
     * night, cumulus from about 9 h, a peak at 14-15 h, gone by 20 h.
     */
    static double convection(double hour) {
        return Math.max(0, Math.sin(Math.PI * (hour - 9) / 11));
    }

    /**
     * Fog does not just vanish: when it clears, a low stratus deck of
     * {@link #FOG_LIFT_DECK} hangs on, lifts and breaks up into stratocumulus,
     * and is gone {@link #FOG_LIFT_MINUTES} into the next regime.
     */
    private static Conditions lifting(Conditions c, Segment prev, Segment s, double minutes) {
        if (prev.regime() != Regime.FOG || s.regime() == Regime.FOG) {
            return c;
        }
        double t = (minutes - s.start()) / FOG_LIFT_MINUTES;
        if (t >= 1) {
            return c;
        }
        double deck = FOG_LIFT_DECK * (1 - smooth(t));
        double cells = deck * smooth(t * 1.6);
        return c.withSky(c.cloudCover(), Math.max(c.stratus(), deck), c.altostratus(), c.cirrus(),
            Math.max(c.stratocumulus(), cells), c.cirrocumulus(), c.cumulus());
    }

    /**
     * Ahead of a warm front the sky thickens long before the rain: cirrus into
     * cirrostratus from {@link #HERALD_CIRRUS_MINUTES}, then altostratus from
     * {@link #HERALD_ALTOSTRATUS_MINUTES}. A cold front, and the showers of
     * unstable air, send cirrocumulus ahead from
     * {@link #HERALD_CIRROCUMULUS_MINUTES} and stratocumulus from
     * {@link #HERALD_STRATOCUMULUS_MINUTES} (podręcznik s. 135-137). A sailor
     * who reads the sky sees it coming.
     */
    private static Conditions heralded(Conditions c, Segment next, double minutes) {
        double lead = next.start() - minutes; // goes negative while the front blends in
        Regime coming = next.regime();
        if (coming.warmFront() && !c.regime().warmFront()) {
            if (lead >= HERALD_CIRRUS_MINUTES) {
                return c;
            }
            double ci = smooth((HERALD_CIRRUS_MINUTES - lead) / (HERALD_CIRRUS_MINUTES - HERALD_ALTOSTRATUS_MINUTES));
            double as = smooth((HERALD_ALTOSTRATUS_MINUTES - lead) / HERALD_ALTOSTRATUS_MINUTES);
            double cirrus = Math.max(c.cirrus(), mix(c.cirrus(), HERALD_CIRRUS, ci));
            double altostratus = Math.max(c.altostratus(), mix(c.altostratus(), HERALD_ALTOSTRATUS, as));
            return c.withSky(c.cloudCover(), c.stratus(), altostratus, cirrus, c.stratocumulus(), c.cirrocumulus(),
                c.cumulus());
        }
        if ((coming.coldFront() || coming.showery()) && c.regime().settled()) {
            if (lead >= HERALD_CIRROCUMULUS_MINUTES) {
                return c;
            }
            double cc = HERALD_CIRROCUMULUS * smooth((HERALD_CIRROCUMULUS_MINUTES - lead)
                / (HERALD_CIRROCUMULUS_MINUTES - HERALD_STRATOCUMULUS_MINUTES));
            double sc = HERALD_STRATOCUMULUS * smooth((HERALD_STRATOCUMULUS_MINUTES - lead)
                / HERALD_STRATOCUMULUS_MINUTES);
            return c.withSky(c.cloudCover(), c.stratus(), c.altostratus(), Math.max(c.cirrus(), cc),
                c.stratocumulus(), Math.max(c.cirrocumulus(), cc), c.cumulus()).withStratocumulus(sc);
        }
        return c;
    }

    /**
     * The total cloud cover is at least what the decks cover (a veil of
     * cirrus counts for half: the sun still shines through it).
     */
    private static Conditions covered(Conditions c) {
        double decks = Math.max(c.stratus(), Math.max(0.9 * c.altostratus(), 0.5 * c.cirrus()));
        if (decks <= c.cloudCover()) {
            return c;
        }
        return c.withSky(decks, c.stratus(), c.altostratus(), c.cirrus(), c.stratocumulus(), c.cirrocumulus(),
            c.cumulus());
    }

    /**
     * Share of the nominal wind blowing at {@code hour} (podręcznik s. 130): the
     * thermal wind builds from a calm morning to a peak at 13-14 h and dies
     * away toward a calm evening. Clouds cut the heating. Regimes driven by
     * fronts ({@code thermalFloor = 1}) keep their wind.
     */
    static double diurnal(Regime r, double hour, double cloud) {
        if (r.thermalFloor >= 1) {
            return 1;
        }
        double sun = Math.max(0, Math.sin(Math.PI * (hour - 8) / 11));
        double heating = sun * (1 - 0.6 * Math.max(0, Math.min(1, cloud)));
        return r.thermalFloor + (THERMAL_PEAK - r.thermalFloor) * heating;
    }

    double hourAt(double minutes) {
        double h = (startHour + minutes / 60.0) % 24.0;
        return h < 0 ? h + 24 : h;
    }

    double horizon() {
        return last().end();
    }

    List<Segment> segments() {
        return segments;
    }

    private Segment last() {
        return segments.get(segments.size() - 1);
    }

    private Regime pickNext(Regime from, double hour) {
        double total = 0;
        Regime[] all = Regime.values();
        double[] w = new double[all.length];
        for (int i = 0; i < all.length; i++) {
            w[i] = all[i] == from ? 0 : from.transitionWeight(all[i], hour) * paceBias(all[i]) * seasonBias(all[i]);
            total += w[i];
        }
        double r = rng.nextDouble() * total;
        for (int i = 0; i < all.length; i++) {
            r -= w[i];
            if (r <= 0 && w[i] > 0) {
                return all[i];
            }
        }
        return Regime.FAIR;
    }

    private double duration(Regime r) {
        return (r.minMinutes + rng.nextDouble() * (r.maxMinutes - r.minMinutes)) * durationFactor;
    }

    // Slow weather favours settled regimes; very dynamic weather favours action.
    private double paceBias(Regime next) {
        return switch (pace) {
            case "slow" -> switch (next) {
                case CALM, FAIR, BREEZY -> 1.4;
                case THUNDERSTORM, GALE -> 0.6;
                case HURRICANE -> 0.3;
                default -> 1.0;
            };
            case "very_dynamic" -> switch (next) {
                case BREEZY, SHOWERS, THUNDERSTORM, GALE, HURRICANE -> 1.5;
                case CALM, FOG -> 0.6;
                default -> 1.0;
            };
            default -> 1.0;
        };
    }

    // Winter: no thunderstorms at all, a little more fog and grey snow skies.
    private double seasonBias(Regime next) {
        if (!winter) {
            return 1.0;
        }
        return switch (next) {
            case THUNDERSTORM -> 0;
            case FOG -> 1.4;
            case OVERCAST -> 1.2;
            default -> 1.0;
        };
    }

    private static Conditions of(Segment s) {
        Regime r = s.regime();
        return new Conditions(r, s.windOffset(), r.windKnots * s.strength(), r.gustiness, r.cloudCover, r.rain,
            r.storm, r.fog, r.pressure, r.stratus, r.altostratus, r.cirrus, r.rain * r.convective, 0, 0, r.cumulus);
    }

    private static Conditions withWind(Conditions c, double knots) {
        return new Conditions(c.regime(), c.windOffset(), knots, c.gustiness(), c.cloudCover(), c.rain(), c.storm(),
            c.fog(), c.pressure(), c.stratus(), c.altostratus(), c.cirrus(), c.convectiveRain(), c.stratocumulus(),
            c.cirrocumulus(), c.cumulus());
    }

    private static Conditions lerp(Conditions a, Conditions b, double t) {
        return new Conditions(t < 0.5 ? a.regime() : b.regime(),
            a.windOffset() + (b.windOffset() - a.windOffset()) * t,
            mix(a.windKnots(), b.windKnots(), t), mix(a.gustiness(), b.gustiness(), t),
            mix(a.cloudCover(), b.cloudCover(), t), mix(a.rain(), b.rain(), t), mix(a.storm(), b.storm(), t),
            mix(a.fog(), b.fog(), t), mix(a.pressure(), b.pressure(), t), mix(a.stratus(), b.stratus(), t),
            mix(a.altostratus(), b.altostratus(), t), mix(a.cirrus(), b.cirrus(), t),
            mix(a.convectiveRain(), b.convectiveRain(), t), mix(a.stratocumulus(), b.stratocumulus(), t),
            mix(a.cirrocumulus(), b.cirrocumulus(), t), mix(a.cumulus(), b.cumulus(), t));
    }

    private static double mix(double a, double b, double t) {
        return a + (b - a) * t;
    }

    private static double smooth(double t) {
        double x = Math.max(0, Math.min(1, t));
        return x * x * (3 - 2 * x);
    }
}
