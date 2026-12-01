package com.sailboats.weather.model;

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
 */
final class WeatherTimeline {

    /** Blend length between regimes; cold fronts arrive much faster. */
    static final double TRANSITION_MINUTES = 8;
    static final double COLD_FRONT_MINUTES = 3;
    private static final double MAX_WIND_OFFSET = 75;

    record Segment(double start, double end, Regime regime, double windOffset, double strength) {
    }

    /** Blended conditions at one moment of the plan. */
    record Conditions(Regime regime, double windOffset, double windKnots, double gustiness, double cloudCover,
                      double rain, double storm, double fog, double pressure, double stratus, double altostratus,
                      double cirrus) {
    }

    private final Random rng;
    private final double startHour;
    private final String pace;
    private final double durationFactor;
    private final List<Segment> segments = new ArrayList<>();

    WeatherTimeline(long seed, double startHour, Regime first, WeatherSettingsDto settings) {
        this.rng = new Random(seed);
        this.startHour = startHour;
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
        for (Segment s : segments) {
            if (minutes < s.end()) {
                return s;
            }
        }
        return last();
    }

    /** Conditions at {@code minutes}, blended across the change of regime. */
    Conditions at(double minutes) {
        Segment cur = segmentAt(minutes);
        Segment prev = null;
        int idx = segments.indexOf(cur);
        if (idx > 0) {
            prev = segments.get(idx - 1);
        }
        double blend = 1;
        if (prev != null) {
            double len = cur.regime().coldFront() ? COLD_FRONT_MINUTES : TRANSITION_MINUTES;
            blend = smooth((minutes - cur.start()) / len);
        }
        Conditions now = of(cur);
        return prev == null || blend >= 1 ? now : lerp(of(prev), now, blend);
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
            w[i] = all[i] == from ? 0 : from.transitionWeight(all[i], hour) * paceBias(all[i]);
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
                default -> 1.0;
            };
            case "very_dynamic" -> switch (next) {
                case BREEZY, SHOWERS, THUNDERSTORM, GALE -> 1.5;
                case CALM, FOG -> 0.6;
                default -> 1.0;
            };
            default -> 1.0;
        };
    }

    private static Conditions of(Segment s) {
        Regime r = s.regime();
        return new Conditions(r, s.windOffset(), r.windKnots * s.strength(), r.gustiness, r.cloudCover, r.rain,
            r.storm, r.fog, r.pressure, r.stratus, r.altostratus, r.cirrus);
    }

    private static Conditions lerp(Conditions a, Conditions b, double t) {
        return new Conditions(t < 0.5 ? a.regime() : b.regime(),
            a.windOffset() + (b.windOffset() - a.windOffset()) * t,
            mix(a.windKnots(), b.windKnots(), t), mix(a.gustiness(), b.gustiness(), t),
            mix(a.cloudCover(), b.cloudCover(), t), mix(a.rain(), b.rain(), t), mix(a.storm(), b.storm(), t),
            mix(a.fog(), b.fog(), t), mix(a.pressure(), b.pressure(), t), mix(a.stratus(), b.stratus(), t),
            mix(a.altostratus(), b.altostratus(), t), mix(a.cirrus(), b.cirrus(), t));
    }

    private static double mix(double a, double b, double t) {
        return a + (b - a) * t;
    }

    private static double smooth(double t) {
        double x = Math.max(0, Math.min(1, t));
        return x * x * (3 - 2 * x);
    }
}
