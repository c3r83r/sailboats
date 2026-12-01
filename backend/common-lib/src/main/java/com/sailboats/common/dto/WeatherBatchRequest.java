package com.sailboats.common.dto;

import java.util.List;

/** Batch of lake leases polled by simulation-service once a second. */
public record WeatherBatchRequest(List<LakeWeatherRequest> lakes) {
}
