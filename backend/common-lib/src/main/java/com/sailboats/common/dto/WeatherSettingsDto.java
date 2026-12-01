package com.sailboats.common.dto;

import java.util.Locale;
import java.util.Set;

/**
 * Weather chosen when a lake is created.
 *
 * @param mode   "dynamic" (weather evolves) or "fixed" (one regime forever)
 * @param regime for "fixed": calm, fair, breezy, overcast, showers, thunderstorm, gale, fog
 * @param pace   for "dynamic": "slow", "dynamic" or "very_dynamic"
 */
public record WeatherSettingsDto(String mode, String regime, String pace) {

    public static final Set<String> MODES = Set.of("dynamic", "fixed");
    public static final Set<String> REGIMES =
        Set.of("calm", "fair", "breezy", "overcast", "showers", "thunderstorm", "gale", "fog");
    public static final Set<String> PACES = Set.of("slow", "dynamic", "very_dynamic");

    public static final WeatherSettingsDto DEFAULT = new WeatherSettingsDto("dynamic", null, "dynamic");

    /** Validated copy: unknown values fall back to the defaults, irrelevant fields are dropped. */
    public static WeatherSettingsDto normalize(WeatherSettingsDto raw) {
        if (raw == null) {
            return DEFAULT;
        }
        String mode = lower(raw.mode());
        if ("fixed".equals(mode)) {
            String regime = lower(raw.regime());
            return new WeatherSettingsDto("fixed", REGIMES.contains(regime) ? regime : "fair", null);
        }
        String pace = lower(raw.pace());
        return new WeatherSettingsDto("dynamic", null, PACES.contains(pace) ? pace : "dynamic");
    }

    public boolean fixed() {
        return "fixed".equals(mode);
    }

    private static String lower(String value) {
        return value == null ? null : value.trim().toLowerCase(Locale.ROOT);
    }
}
