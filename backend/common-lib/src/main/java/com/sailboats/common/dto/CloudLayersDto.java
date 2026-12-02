package com.sailboats.common.dto;

import com.fasterxml.jackson.annotation.JsonCreator;

/**
 * Coverage 0..1 of the layered cloud decks: {@code stratus} is the whole low
 * deck (stratus, stratocumulus or nimbostratus), {@code altostratus} the mid
 * deck, {@code cirrus} the high deck (a thick veil of it is cirrostratus).
 * {@code stratocumulus} and {@code cirrocumulus} are the parts of the low and
 * the high deck broken up into cells (at most the deck's own cover; 0 from an
 * older sender: smooth decks).
 */
public record CloudLayersDto(double stratus, double altostratus, double cirrus, double stratocumulus,
                             double cirrocumulus) {

    @JsonCreator
    public CloudLayersDto {
    }

    /** Smooth decks only (the layers as they were before cellular cloud). */
    public CloudLayersDto(double stratus, double altostratus, double cirrus) {
        this(stratus, altostratus, cirrus, 0, 0);
    }
}
