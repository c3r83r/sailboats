package com.sailboats.common.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import java.util.List;

/**
 * Lake-wide weather, sent about once a second. Wind values are in knots (the
 * same scale the HUD shows); {@code windDirection} uses the simulation heading
 * convention (direction the wind blows TOWARD). {@code gameMinutes} runs six
 * times faster than real time; {@code timeOfDay} is 0..24 h. {@code rain} is
 * the precipitation intensity 0..1, falling as {@code precipitation}: "rain",
 * or "snow" on a winter lake (null from an older sender = rain). {@code sky}
 * names the clouds seen from the lake, the most telling first (see
 * {@link #CLOUD_GENERA}); empty under a clear sky, null from an older sender.
 */
public record WeatherStateDto(
    double gameMinutes,
    double timeOfDay,
    String regime,
    double windDirection,
    double windKnots,
    double gustKnots,
    double pressure,
    double pressureTrend,
    double temperature,
    double cloudCover,
    double rain,
    double fog,
    double visibility,
    double waveHeight,
    double wavePeriod,
    CloudLayersDto layers,
    List<CloudCellDto> clouds,
    List<String> warnings,
    String precipitation,
    List<String> sky
) {

    public static final String RAIN = "rain";
    public static final String SNOW = "snow";

    /** The names {@code sky} uses: cloud genera, and congestus (towering cumulus). */
    public static final List<String> CLOUD_GENERA = List.of("cumulonimbus", "nimbostratus", "congestus",
        "cirrocumulus", "altostratus", "cirrostratus", "cirrus", "stratocumulus", "stratus", "cumulus");

    @JsonCreator
    public WeatherStateDto {
    }

    /** Weather without named clouds (the state as it was before {@code sky}). */
    public WeatherStateDto(double gameMinutes, double timeOfDay, String regime, double windDirection,
                           double windKnots, double gustKnots, double pressure, double pressureTrend,
                           double temperature, double cloudCover, double rain, double fog, double visibility,
                           double waveHeight, double wavePeriod, CloudLayersDto layers, List<CloudCellDto> clouds,
                           List<String> warnings, String precipitation) {
        this(gameMinutes, timeOfDay, regime, windDirection, windKnots, gustKnots, pressure, pressureTrend,
            temperature, cloudCover, rain, fog, visibility, waveHeight, wavePeriod, layers, clouds, warnings,
            precipitation, null);
    }

    /** Weather whose precipitation falls as rain (the state as it was before seasons). */
    public WeatherStateDto(double gameMinutes, double timeOfDay, String regime, double windDirection,
                           double windKnots, double gustKnots, double pressure, double pressureTrend,
                           double temperature, double cloudCover, double rain, double fog, double visibility,
                           double waveHeight, double wavePeriod, CloudLayersDto layers, List<CloudCellDto> clouds,
                           List<String> warnings) {
        this(gameMinutes, timeOfDay, regime, windDirection, windKnots, gustKnots, pressure, pressureTrend,
            temperature, cloudCover, rain, fog, visibility, waveHeight, wavePeriod, layers, clouds, warnings, RAIN);
    }
}
