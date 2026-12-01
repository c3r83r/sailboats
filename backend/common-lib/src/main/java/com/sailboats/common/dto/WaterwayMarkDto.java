package com.sailboats.common.dto;

/**
 * IALA region A lateral mark: {@code side} "port" (red, left when heading
 * toward the nearer harbour) or "starboard" (green, right).
 */
public record WaterwayMarkDto(double x, double y, String side) {
}
