package com.sailboats.common.dto;

/**
 * A convective cloud (cumulus, congestus or cumulonimbus) drifting over the
 * lake. Position/radius in world units; {@code base}/{@code top} are heights in
 * world units; {@code vx, vy} drift in world units per real second (clients
 * extrapolate between updates); {@code rain} and {@code life} are 0..1.
 */
public record CloudCellDto(
    String id,
    String type,
    double x,
    double y,
    double r,
    double base,
    double top,
    double vx,
    double vy,
    double rain,
    double life
) {
}
