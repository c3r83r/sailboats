package com.sailboats.common.dto;

import com.fasterxml.jackson.annotation.JsonCreator;

/**
 * simulation-service -> weather-service: "this lake exists, keep its weather".
 * Sent every second for every active lake (a lease: lakes not reported for a
 * while are dropped). Everything needed to rebuild the same weather after a
 * weather-service restart is here.
 *
 * @param prevailingDirection wind direction chosen at lake creation (blows toward, degrees)
 * @param createdAtMs         epoch millis of lake creation; anchors the game clock
 * @param settings            fixed or evolving weather (and its pace), chosen at creation
 * @param season              season of the lake (null from an older sender = summer)
 */
public record LakeWeatherRequest(
    String lakeId,
    long seed,
    double width,
    double height,
    double prevailingDirection,
    long createdAtMs,
    WeatherSettingsDto settings,
    Season season
) {

    @JsonCreator
    public LakeWeatherRequest {
    }

    /** A summer lake (the request as it was before seasons). */
    public LakeWeatherRequest(String lakeId, long seed, double width, double height, double prevailingDirection,
                              long createdAtMs, WeatherSettingsDto settings) {
        this(lakeId, seed, width, height, prevailingDirection, createdAtMs, settings, Season.SUMMER);
    }
}
