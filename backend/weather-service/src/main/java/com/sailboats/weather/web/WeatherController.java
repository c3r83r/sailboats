package com.sailboats.weather.web;

import com.sailboats.common.dto.ForecastDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.WeatherBatchRequest;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.weather.service.LakeWeatherRegistry;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class WeatherController {

    private static final int MAX_BATCH = 200;

    private final LakeWeatherRegistry registry;

    public WeatherController(LakeWeatherRegistry registry) {
        this.registry = registry;
    }

    /**
     * Internal (service-to-service, not routed by the edge): simulation-service
     * renews its lake leases and receives their weather in one round trip.
     */
    @PostMapping("/internal/weather/batch")
    public List<LakeWeatherDto> batch(@RequestBody WeatherBatchRequest request) {
        if (request == null || request.lakes() == null) {
            return List.of();
        }
        if (request.lakes().size() > MAX_BATCH) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Too many lakes");
        }
        return registry.lease(request.lakes());
    }

    /** Public read-only weather of a lake (current state without cloud cells). */
    @GetMapping("/api/weather/public/lakes/{lakeId}")
    public PublicWeather publicWeather(@PathVariable String lakeId) {
        LakeWeatherDto dto = registry.current(lakeId)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown lake"));
        WeatherStateDto s = dto.state();
        WeatherStateDto summary = new WeatherStateDto(s.gameMinutes(), s.timeOfDay(), s.regime(), s.windDirection(),
            s.windKnots(), s.gustKnots(), s.pressure(), s.pressureTrend(), s.temperature(), s.cloudCover(), s.rain(),
            s.fog(), s.visibility(), s.waveHeight(), s.wavePeriod(), s.layers(), List.of(), s.warnings(),
            s.precipitation(), s.sky());
        return new PublicWeather(summary, dto.forecast());
    }

    public record PublicWeather(WeatherStateDto current, ForecastDto forecast) {
    }
}
