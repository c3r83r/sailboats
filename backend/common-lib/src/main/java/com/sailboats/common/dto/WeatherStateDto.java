package com.sailboats.common.dto;

import java.util.List;

/**
 * Lake-wide weather, sent about once a second. Wind values are in knots (the
 * same scale the HUD shows); {@code windDirection} uses the simulation heading
 * convention (direction the wind blows TOWARD). {@code gameMinutes} runs six
 * times faster than real time; {@code timeOfDay} is 0..24 h.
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
    List<String> warnings
) {
}
