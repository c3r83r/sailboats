package com.sailboats.common.dto;

import lombok.Builder;

@Builder
public record BoatStateDto(
    String boatId,
    String name,
    double x,
    double y,
    double heading,
    double speed,
    double rudder,
    double sailTrim,
    boolean anchored,
    double health,
    boolean sunk,
    int kills,
    int deaths,
    boolean bot,
    double heel,
    boolean capsized,
    // True wind at the boat (direction it blows toward, knots), incl. gusts,
    // storm outflow and terrain shelter.
    double windDir,
    double windKnots,
    // Anchored at a harbour quay: the hull is being repaired.
    boolean repairing
) {
}
