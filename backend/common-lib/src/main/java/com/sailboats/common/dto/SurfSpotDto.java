package com.sailboats.common.dto;

/**
 * A surf spot: a round reef (kind "reef"), a point bank ("point") or a sand bar
 * off a beach ("beach") the swell piles up on and breaks across. Inside
 * {@code radius} the sea's waves are bigger and break (SeaState.spotAt, mirrored
 * by the client's wave-field).
 */
public record SurfSpotDto(String id, String name, String kind, double x, double y, double radius) {
}
