package com.sailboats.common.dto;

/** A fixed landmark, e.g. {@code kind = "lighthouse"}. */
public record LandmarkDto(String id, String kind, double x, double y) {
}
