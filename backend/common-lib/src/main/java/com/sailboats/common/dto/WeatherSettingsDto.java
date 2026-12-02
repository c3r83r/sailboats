package com.sailboats.common.dto;

import java.util.Locale;
import java.util.Set;

/**
 * Weather chosen when a lake is created.
 *
 * @param mode   "dynamic" (weather evolves) or "fixed" (one regime forever)
 * @param regime for "fixed": the regime (calm, fair, breezy, overcast, showers, thunderstorm, gale,
 *               hurricane, fog); for "dynamic": the regime the weather starts with, or null for a
 *               friendly random start
 * @param pace   for "dynamic": "slow", "dynamic" or "very_dynamic"
 */
public record WeatherSettingsDto(String mode, String regime, String pace) {

    public static final Set<String> MODES = Set.of("dynamic", "fixed");
    public static final Set<String> REGIMES =
        Set.of("calm", "fair", "breezy", "overcast", "showers", "thunderstorm", "gale", "hurricane", "fog");
    public static final Set<String> PACES = Set.of("slow", "dynamic", "very_dynamic");

    public static final WeatherSettingsDto DEFAULT = new WeatherSettingsDto("dynamic", null, "dynamic");

    /** Validated copy: unknown values fall back to the defaults, irrelevant fields are dropped. */
    public static WeatherSettingsDto normalize(WeatherSettingsDto raw) {
        if (raw == null) {
            return DEFAULT;
        }
        String mode = lower(raw.mode());
        String regime = known(REGIMES, raw.regime());
        if ("fixed".equals(mode)) {
            return new WeatherSettingsDto("fixed", regime != null ? regime : "fair", null);
        }
        String pace = known(PACES, raw.pace());
        return new WeatherSettingsDto("dynamic", regime, pace != null ? pace : "dynamic");
    }

    public boolean fixed() {
        return "fixed".equals(mode);
    }

    /** {@code value} in lower case if it is one of {@code allowed}, else null (Set.of rejects a null lookup). */
    private static String known(Set<String> allowed, String value) {
        String v = lower(value);
        return v != null && allowed.contains(v) ? v : null;
    }

    private static String lower(String value) {
        return value == null ? null : value.trim().toLowerCase(Locale.ROOT);
    }
}
