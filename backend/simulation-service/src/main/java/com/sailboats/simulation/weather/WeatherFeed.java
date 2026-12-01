package com.sailboats.simulation.weather;

import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import java.util.List;
import java.util.function.Supplier;

/** Source of per-lake weather for the simulation (weather-service client in production). */
public interface WeatherFeed {

    /** No weather service: every lake runs on the built-in fair-weather fallback. */
    WeatherFeed NONE = lakeId -> null;

    /** Latest weather of a lake, or null if none is available yet. */
    LakeWeatherDto latest(String lakeId);

    /** Tells the feed which lakes exist (polled by the feed on its own thread). */
    default void watch(Supplier<List<LakeWeatherRequest>> lakes) {
    }
}
