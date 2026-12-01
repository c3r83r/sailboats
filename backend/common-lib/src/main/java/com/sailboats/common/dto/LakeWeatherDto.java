package com.sailboats.common.dto;

import java.util.List;

/**
 * weather-service -> simulation-service: the atmosphere of one lake.
 *
 * @param serverTime epoch millis the state refers to (cloud positions are at this time)
 * @param gustSeed   seed for the gust/squall noise the simulation samples locally
 * @param lightning  strikes of the last few seconds (ids are unique; consumers de-duplicate)
 */
public record LakeWeatherDto(
    String lakeId,
    long serverTime,
    long gustSeed,
    WeatherStateDto state,
    ForecastDto forecast,
    List<LightningDto> lightning
) {
}
