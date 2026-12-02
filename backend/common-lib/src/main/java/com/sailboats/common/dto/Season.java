package com.sailboats.common.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import java.util.Locale;

/**
 * Season of a lake, chosen when it is created and kept for its whole life.
 * Summer is the open-water lake everyone knew; in winter the lake is frozen
 * (no waves, ice craft only) and the weather is cold, with snow instead of
 * rain. Spring and autumn can join here later: everything season-dependent
 * asks one of the questions below instead of comparing with WINTER.
 *
 * <p>JSON: the lowercase id ("summer", "winter"); anything unknown reads as summer.
 */
public enum Season {
    SUMMER("summer"),
    WINTER("winter");

    private final String id;

    Season(String id) {
        this.id = id;
    }

    @JsonValue
    public String id() {
        return id;
    }

    /** The lake is frozen over: a flat ice sheet, no waves, ice craft only. */
    public boolean frozen() {
        return this == WINTER;
    }

    /** Precipitation falls as snow. */
    public boolean snowy() {
        return this == WINTER;
    }

    @JsonCreator
    public static Season fromId(String raw) {
        return fromId(raw, SUMMER);
    }

    public static Season fromId(String raw, Season fallback) {
        if (raw == null) {
            return fallback;
        }
        String key = raw.trim().toLowerCase(Locale.ROOT);
        for (Season s : values()) {
            if (s.id.equals(key)) {
                return s;
            }
        }
        return fallback;
    }

    /** Null-safe: a missing season (older sender) is summer. */
    public static Season orSummer(Season season) {
        return season == null ? SUMMER : season;
    }
}
