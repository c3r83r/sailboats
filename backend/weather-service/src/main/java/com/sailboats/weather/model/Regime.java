package com.sailboats.weather.model;

/**
 * Synoptic weather regimes with their typical values. Wind is in knots on the
 * game scale shown by the HUD (a "gale" here forces a reef, it does not sink
 * the fleet). Durations are in game minutes.
 */
public enum Regime {
    //          wind  gusty cloud  rain  storm fog   hPa   stratus alto  cirrus minDur maxDur
    CALM(        3.0, 0.15, 0.10, 0.00, 0.00, 0.05, 1024, 0.00, 0.05, 0.25,   40, 120),
    FAIR(        6.0, 0.25, 0.30, 0.00, 0.00, 0.00, 1018, 0.00, 0.05, 0.30,   60, 180),
    BREEZY(      9.0, 0.35, 0.35, 0.00, 0.00, 0.00, 1012, 0.05, 0.15, 0.45,   45, 150),
    OVERCAST(    7.0, 0.25, 0.85, 0.15, 0.00, 0.10, 1007, 0.55, 0.80, 0.20,   40, 120),
    SHOWERS(     8.0, 0.45, 0.60, 0.45, 0.25, 0.00, 1004, 0.15, 0.40, 0.20,   30,  90),
    THUNDERSTORM(9.0, 0.60, 0.80, 0.80, 1.00, 0.00, 1000, 0.25, 0.55, 0.10,   20,  50),
    GALE(       14.5, 0.50, 0.90, 0.55, 0.10, 0.00,  990, 0.80, 0.70, 0.00,   40, 100),
    FOG(         2.0, 0.10, 0.95, 0.00, 0.00, 0.90, 1020, 0.95, 0.10, 0.00,   30,  90);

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
    final double minMinutes;
    final double maxMinutes;

    Regime(double windKnots, double gustiness, double cloudCover, double rain, double storm, double fog,
           double pressure, double stratus, double altostratus, double cirrus, double minMinutes, double maxMinutes) {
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
        this.minMinutes = minMinutes;
        this.maxMinutes = maxMinutes;
    }

    /** Arrival behind a cold front: wind veers sharply and the change is abrupt. */
    boolean coldFront() {
        return this == THUNDERSTORM || this == GALE;
    }

    /** Arrival ahead of a warm front: wind backs and the sky lowers gradually. */
    boolean warmFront() {
        return this == OVERCAST || this == SHOWERS;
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
                case BREEZY -> 0.4; case SHOWERS -> 0.3; case OVERCAST -> 0.3; default -> 0;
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
