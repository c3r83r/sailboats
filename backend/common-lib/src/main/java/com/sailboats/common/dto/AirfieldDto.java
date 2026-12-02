package com.sailboats.common.dto;

/**
 * A landing site for the aircraft, part of the static geography. {@code kind}:
 * "helipad" (a pad on flat land near a town), "field" (a grass field: the
 * balloon and the paramotor), "launch" (a hill launch for the paraglider) or
 * "seaplane" (a slipway: the floatplane waits on the water at x, y). {@code heading}
 * (deg, the simulation's convention): the launch's run-off direction down the
 * slope, the slipway's way out to open water, the pad's / field's orientation;
 * {@code size}: the pad's / field's radius, the launch's length, the ramp's length
 * (world units).
 */
public record AirfieldDto(String id, String kind, double x, double y, double heading, double size) {
}
