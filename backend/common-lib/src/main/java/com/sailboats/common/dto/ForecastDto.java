package com.sailboats.common.dto;

import java.util.List;

/** An issued forecast ("prognoza wydana o ..."), re-issued every 15 game minutes. */
public record ForecastDto(double issuedAtMinutes, List<ForecastEntryDto> entries) {
}
