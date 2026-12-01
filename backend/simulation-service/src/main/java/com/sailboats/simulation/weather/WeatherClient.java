package com.sailboats.simulation.weather;

import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.WeatherBatchRequest;
import jakarta.annotation.PreDestroy;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/**
 * Polls weather-service once a second on its own thread (never on the
 * simulation tick): the request renews the leases of all active lakes and the
 * response carries their weather. Failures are logged (throttled) and the
 * simulation falls back to fair weather until the service is back.
 */
@Component
public class WeatherClient implements WeatherFeed {

    private static final Logger log = LoggerFactory.getLogger(WeatherClient.class);
    private static final long POLL_MS = 1000;
    private static final long WARN_EVERY_MS = 60_000;

    private final RestClient client;
    private final boolean enabled;
    private final Map<String, LakeWeatherDto> latest = new ConcurrentHashMap<>();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "weather-poll");
        t.setDaemon(true);
        return t;
    });
    private volatile Supplier<List<LakeWeatherRequest>> lakes = List::of;
    private long lastWarnAt;
    private boolean healthy = true;

    public WeatherClient(RestClient.Builder builder,
                         @Value("${app.weather.url:http://localhost:8085}") String baseUrl,
                         @Value("${app.weather.enabled:true}") boolean enabled) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(500);
        factory.setReadTimeout(1500);
        this.client = builder.baseUrl(baseUrl).requestFactory(factory).build();
        this.enabled = enabled;
    }

    @Override
    public void watch(Supplier<List<LakeWeatherRequest>> lakes) {
        this.lakes = lakes;
        if (enabled) {
            scheduler.scheduleWithFixedDelay(this::poll, POLL_MS, POLL_MS, TimeUnit.MILLISECONDS);
        }
    }

    @PreDestroy
    void stop() {
        scheduler.shutdownNow();
    }

    @Override
    public LakeWeatherDto latest(String lakeId) {
        return latest.get(lakeId);
    }

    void poll() {
        List<LakeWeatherRequest> active;
        try {
            active = lakes.get();
        } catch (RuntimeException ex) {
            return;
        }
        Set<String> ids = new HashSet<>();
        active.forEach(l -> ids.add(l.lakeId()));
        latest.keySet().retainAll(ids);
        if (active.isEmpty()) {
            return;
        }
        try {
            LakeWeatherDto[] response = client.post()
                .uri("/internal/weather/batch")
                .body(new WeatherBatchRequest(active))
                .retrieve()
                .body(LakeWeatherDto[].class);
            if (response != null) {
                for (LakeWeatherDto dto : response) {
                    if (dto != null && ids.contains(dto.lakeId())) {
                        latest.put(dto.lakeId(), dto);
                    }
                }
            }
            if (!healthy) {
                log.info("weather-service reachable again");
                healthy = true;
            }
        } catch (RuntimeException ex) {
            long now = System.currentTimeMillis();
            if (healthy || now - lastWarnAt > WARN_EVERY_MS) {
                log.warn("weather-service unavailable ({}); lakes use fair-weather fallback", ex.toString());
                lastWarnAt = now;
            }
            healthy = false;
        }
    }
}
