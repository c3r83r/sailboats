package com.sailboats.common.dto;

/** Coverage 0..1 of the stratiform cloud decks (low stratus, mid altostratus, high cirrus). */
public record CloudLayersDto(double stratus, double altostratus, double cirrus) {
}
