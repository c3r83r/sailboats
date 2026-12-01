package com.sailboats.common.dto;

import java.util.List;

import lombok.Builder;

@Builder(toBuilder = true)
public record SimulationSnapshotDto(
    long serverTime,
    double windDirection,
    double windStrength,
    List<BoatStateDto> boats,
    List<ProjectileDto> projectiles,
    List<BuoyDto> buoys,
    List<IslandDto> islands,
    WorldMapDto map,
    String lakeId,
    String lakeName,
    double worldWidth,
    double worldHeight,
    int lakeBoats,
    int lakeCapacity,
    int lakeTotal,
    // Present only on the ~1 Hz ticks that refreshed them (clients keep the last one).
    WeatherStateDto weather,
    ForecastDto forecast,
    // Present only in ticks with a strike.
    List<LightningDto> lightning
) {
}
