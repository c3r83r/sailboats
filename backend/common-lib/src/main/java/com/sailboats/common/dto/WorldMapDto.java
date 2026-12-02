package com.sailboats.common.dto;

import java.util.List;

/**
 * Static geography of a lake, sent once per lake (together with the coastline
 * polygons in {@code islands}). Clients build terrain, towns and channel marks
 * from it; everything is deterministic from {@code seed}. {@code airfields}:
 * the aircraft's landing sites. {@code surfSpots}: where the swell breaks for surfers.
 */
public record WorldMapDto(
    long seed,
    TerrainGridDto grid,
    List<PortDto> ports,
    List<WaterwayDto> waterways,
    List<LandmarkDto> landmarks,
    List<LagoonDto> lagoons,
    List<AirfieldDto> airfields,
    List<SurfSpotDto> surfSpots
) {
}
