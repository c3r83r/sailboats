package com.sailboats.common.dto;

/**
 * Lateral mark of a waterway, Polish inland system: {@code side} is the side of the fairway
 * seen in the buoyage direction (south to north, or east to west): "starboard" = right-hand
 * boundary (red can), "port" = left-hand boundary (green cone).
 */
public record WaterwayMarkDto(double x, double y, String side) {
}
