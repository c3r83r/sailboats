package com.sailboats.common.dto;

/**
 * A buoy a player dropped as a navigation aid (no physics, bots ignore it).
 * {@code shared} marks are seen by everyone on the lake and numbered 1..3
 * (shown as I, II, III); private ones are seen only by their owner and
 * numbered 1..10. Sent only when a player's marks change, not every tick.
 */
public record MarkDto(
    String id,
    String ownerId,
    String ownerName,
    double x,
    double y,
    int number,
    boolean shared
) {
}
