package com.sailboats.common.dto;

/**
 * One wave system of a lake's sea, as the server simulates it and the client
 * draws it (simulation-service SeaState, frontend render/scene3d/wave-field.ts):
 * a long swell, a cross-running chop and a faint ripple travelling toward
 * {@code direction}. Its wavenumbers never change while it lives, so its phase
 * is a pure function of the server clock: seconds since {@code epoch}.
 *
 * @param epoch     server time (ms) the system's phases count from
 * @param direction direction the waves travel toward (deg, world angle: 0 = +x, 90 = +y)
 * @param kScale    wavenumber multiplier from the wave period (angular frequency x its square root)
 * @param swell     amplitude multiplier of the swell and the chop (1 = the fair-weather sea)
 * @param ripple    amplitude multiplier of the ripple
 */
public record WaveSystemDto(long epoch, double direction, double kScale, double swell, double ripple) {
}
