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
    boolean repairing,
    // Vessel class id (sloop, schooner, omega, windsurf, kite) and visual states.
    String vessel,
    boolean planing,
    boolean kiteUp,
    // Milliseconds until this boat may switch vessel (0 = allowed).
    long vesselLockMs,
    // Kite on its quarter-sphere wind window: azimuth vs. downwind and elevation (deg).
    double kiteAngle,
    double kiteElevation,
    boolean kiteZenith,
    // Board rig / kite in the water; windsurf rig rake (-1 bow .. +1 stern).
    boolean rigDown,
    double rake,
    // Jumps: in the air, height (m), board pitch (deg, + nose up).
    boolean airborne,
    double jumpHeight,
    double jumpPitch,
    // Timing aids: windsurf wave face ahead (0..1), kite edge tension (0..1).
    double ramp,
    double edge,
    // Landing verdict for a few seconds after touchdown (clean, stall, flat, hard,
    // crash, catapult), else null; last jump height (m) and airtime (s); best landed jump (m).
    String landing,
    double lastJumpHeight,
    double lastJumpAir,
    double bestJump,
    // On foot with the board (shallows or beach); ashore = on the sand.
    boolean walking,
    boolean ashore,
    // Kite on its window: heading (deg, 0 = up, +90 = right as the rider sees it),
    // bar tilt (-1 pull left .. +1 pull right), window turned by the apparent wind (deg).
    double kiteHeading,
    double kiteSteer,
    double kiteWindowShift,
    // Outboard: lowered, running, throttle (0 neutral .. 1 full ahead).
    boolean engineDown,
    boolean engineOn,
    double throttle
) {
}
