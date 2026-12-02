package com.sailboats.weather.model;

/**
 * Synoptic weather regimes with their typical values. Wind is in knots on the
 * game scale shown by the HUD (a "gale" here forces a reef, it does not sink
 * the fleet). Durations are in game minutes.
 */
public enum Regime {
    // Rain is the lake-wide intensity; "conv" is the share of it falling as
    // showers from convective cells (the rest is layered, steady rain from
    // nimbostratus). "floor" is the wind left at night by the diurnal thermal
    // cycle (1 = none, see WeatherTimeline#diurnal).
    // The sky (podręcznik s. 132-139): stratus / alto / cirrus cover the low, mid
    // and high decks; "cu" is the fair-weather cumulus at the peak of the day (a
    // share of the most the lake holds). Settled weather has no decks: a stable
    // high is cloudless and its cumulus grow only by day (WeatherTimeline#sunlit);
    // cirrus come ahead of a front (WeatherTimeline#heralded), or are anvil debris
    // and hidden above the rain deck in the wet regimes.
    //          wind  gusty cloud  rain  storm fog   hPa   stratus alto  cirrus cu    conv  floor minDur maxDur
    CALM(        3.0, 0.15, 0.05, 0.00, 0.00, 0.05, 1024, 0.00, 0.00, 0.00, 0.00,  0.0, 0.75,   40, 120),
    FAIR(        6.0, 0.25, 0.30, 0.00, 0.00, 0.00, 1018, 0.00, 0.00, 0.00, 0.45,  0.0, 0.75,   60, 180),
    BREEZY(      9.0, 0.35, 0.35, 0.00, 0.00, 0.00, 1012, 0.00, 0.00, 0.00, 0.55,  0.0, 0.75,   45, 150),
    // Warm front (podręcznik s. 134-136): nimbostratus, continuous rain, steady wind.
    OVERCAST(    7.0, 0.15, 0.90, 0.50, 0.00, 0.10, 1007, 0.90, 0.85, 0.15, 0.00,  0.0, 1.00,   40, 120),
    // Showers fall from cumulonimbus in cold, unstable air (s. 137-138), not from
    // a warm front: cumulus and towers with clear gaps between them.
    SHOWERS(     8.0, 0.45, 0.60, 0.45, 0.25, 0.00, 1004, 0.05, 0.10, 0.10, 0.45,  1.0, 1.00,   30,  90),
    THUNDERSTORM(9.0, 0.60, 0.80, 0.80, 1.00, 0.00, 1000, 0.25, 0.55, 0.10, 0.15,  1.0, 1.00,   20,  50),
    // Cold front: towering cumulonimbus and squalls rather than a low stratus deck.
    GALE(       14.5, 0.50, 0.90, 0.55, 0.10, 0.00,  990, 0.30, 0.60, 0.00, 0.10,  0.8, 1.00,   40, 100),
    // Hurricane (12 B): 65 kn on the HUD (gusts near 90), a deep low, torrential
    // rain bands and spray that cut the visibility, a 13 m sea. Only a gale can
    // deepen into one; it blows itself out back into a gale.
    HURRICANE(  26.0, 0.35, 1.00, 0.90, 0.30, 0.30,  960, 0.50, 0.90, 0.00, 0.00,  0.8, 1.00,   30,  70),
    // Radiation fog: stable, humid air under a high - a cloud lying on the water, clear above.
    FOG(         2.0, 0.10, 0.95, 0.00, 0.00, 0.90, 1020, 0.95, 0.00, 0.00, 0.00,  0.0, 1.00,   30,  90);

    final double windKnots;
    final double gustiness;
    final double cloudCover;
    final double rain;
    final double storm;
    final double fog;
    final double pressure;
    final double stratus;
    final double altostratus;
    final double cirrus;
    final double cumulus;
    final double convective;
    final double thermalFloor;
    final double minMinutes;
    final double maxMinutes;

    Regime(double windKnots, double gustiness, double cloudCover, double rain, double storm, double fog,
           double pressure, double stratus, double altostratus, double cirrus, double cumulus, double convective,
           double thermalFloor, double minMinutes, double maxMinutes) {
        this.windKnots = windKnots;
        this.gustiness = gustiness;
        this.cloudCover = cloudCover;
        this.rain = rain;
        this.storm = storm;
        this.fog = fog;
        this.pressure = pressure;
        this.stratus = stratus;
        this.altostratus = altostratus;
        this.cirrus = cirrus;
        this.cumulus = cumulus;
        this.convective = convective;
        this.thermalFloor = thermalFloor;
        this.minMinutes = minMinutes;
        this.maxMinutes = maxMinutes;
    }

    /**
     * Arrival behind a cold front: wind veers sharply and the change is abrupt.
     * A hurricane's wall of wind comes in just as fast.
     */
    boolean coldFront() {
        return this == THUNDERSTORM || this == GALE || this == HURRICANE;
    }

    /**
     * Arrival of a warm front: wind backs and the sky lowers gradually
     * (cirrus, cirrostratus, altostratus, then nimbostratus with steady rain).
     */
    boolean warmFront() {
        return this == OVERCAST;
    }

    /** Showers come with cold, unstable air behind a trough: the wind veers a little. */
    boolean showery() {
        return this == SHOWERS;
    }

    /** Settled weather of one air mass, no front: its wind and its cumulus follow the sun. */
    boolean settled() {
        return this == CALM || this == FAIR || this == BREEZY;
    }

    boolean wet() {
        return rain >= 0.3;
    }

    /** Relative weight of moving from this regime to {@code next} at a given hour of the day. */
    double transitionWeight(Regime next, double hourOfDay) {
        double w = switch (this) {
            case CALM -> switch (next) {
                case FAIR -> 0.5; case BREEZY -> 0.2; case FOG -> 0.2; case OVERCAST -> 0.1; default -> 0;
            };
            case FAIR -> switch (next) {
                case BREEZY -> 0.35; case CALM -> 0.2; case OVERCAST -> 0.25; case SHOWERS -> 0.15; case FOG -> 0.05;
                default -> 0;
            };
            case BREEZY -> switch (next) {
                case FAIR -> 0.3; case OVERCAST -> 0.25; case SHOWERS -> 0.25; case GALE -> 0.1;
                case THUNDERSTORM -> 0.1; default -> 0;
            };
            case OVERCAST -> switch (next) {
                case SHOWERS -> 0.35; case FAIR -> 0.25; case GALE -> 0.15; case BREEZY -> 0.15; case FOG -> 0.1;
                default -> 0;
            };
            case SHOWERS -> switch (next) {
                case THUNDERSTORM -> 0.3; case FAIR -> 0.3; case OVERCAST -> 0.2; case BREEZY -> 0.2; default -> 0;
            };
            case THUNDERSTORM -> switch (next) {
                case FAIR -> 0.35; case SHOWERS -> 0.3; case BREEZY -> 0.25; case GALE -> 0.1; default -> 0;
            };
            case GALE -> switch (next) {
                case BREEZY -> 0.4; case SHOWERS -> 0.3; case OVERCAST -> 0.3; case HURRICANE -> 0.08; default -> 0;
            };
            case HURRICANE -> switch (next) {
                case GALE -> 0.6; case SHOWERS -> 0.25; case OVERCAST -> 0.15; default -> 0;
            };
            case FOG -> switch (next) {
                case CALM -> 0.4; case FAIR -> 0.4; case OVERCAST -> 0.2; default -> 0;
            };
        };
        boolean afternoon = hourOfDay >= 12 && hourOfDay < 19;
        boolean nightOrMorning = hourOfDay < 9 || hourOfDay >= 22;
        if (afternoon && (next == THUNDERSTORM || next == SHOWERS)) {
            w *= 1.6; // convection peaks in the afternoon heat
        }
        if (nightOrMorning) {
            if (next == FOG) {
                w *= 2.0;
            }
            if (next == THUNDERSTORM) {
                w *= 0.5;
            }
        } else if (next == FOG) {
            w *= 0.4;
        }
        return w;
    }
}
