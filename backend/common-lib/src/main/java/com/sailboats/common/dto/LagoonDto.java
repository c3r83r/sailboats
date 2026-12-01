package com.sailboats.common.dto;

/**
 * A shallow lagoon behind a sand spit: flat, knee-deep water for windsurfing and
 * kitesurfing. Keelboats cannot enter (they run aground on the bar).
 */
public record LagoonDto(String id, String name, double x, double y, double radius) {
}
