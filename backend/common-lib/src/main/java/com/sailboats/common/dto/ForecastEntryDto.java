package com.sailboats.common.dto;

/**
 * One forecast block (game minutes). Probabilities 0..1 come from an ensemble,
 * so they widen with lead time; {@code confidence} 0..1 falls accordingly.
 */
public record ForecastEntryDto(
    double fromMinutes,
    double toMinutes,
    String regime,
    double windDirection,
    double windKnots,
    double gustKnots,
    double precipProbability,
    double stormProbability,
    double fogProbability,
    double confidence
) {
}
