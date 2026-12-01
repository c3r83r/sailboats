package com.sailboats.common.dto;

/**
 * A harbour: the quay ({@code x, y}, on the water) and the town centre
 * ({@code landX, landY}, on land). {@code facing} is the heading (degrees,
 * simulation convention) from the town toward the water; {@code size} 1..3.
 * Buildings are generated client-side from {@code seed}.
 */
public record PortDto(
    String id,
    String name,
    String kind,
    double x,
    double y,
    double landX,
    double landY,
    double facing,
    int size,
    long seed
) {
}
