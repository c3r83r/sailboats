package com.sailboats.common.dto;

/**
 * Height field over the lake: {@code cols x rows} nodes spaced {@code cell}
 * world units apart, row-major, base64 bytes (0 = deepest water, 128 = sea
 * level, 255 = highest peak).
 */
public record TerrainGridDto(int cols, int rows, double cell, String heights) {
}
