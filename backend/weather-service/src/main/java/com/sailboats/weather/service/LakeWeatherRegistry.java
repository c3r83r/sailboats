package com.sailboats.weather.service;

import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.weather.model.WeatherModel;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * All lakes whose weather we run. Membership is a lease renewed by every poll
 * from simulation-service; a lake that is not reported for {@code leaseMs} is
 * dropped (it no longer exists or the simulation moved on). Models advance once
 * a second on a dedicated thread; requests only read their latest immutable DTO.
 */
@Service
public class LakeWeatherRegistry {

    private static final Logger log = LoggerFactory.getLogger(LakeWeatherRegistry.class);
    private static final int MAX_LAKES = 500;
    // Largest lake side accepted (a GIGA lake is 2520 x 1417.5 world units).
    private static final double MAX_LAKE_SIDE = 4000;

    private record Entry(WeatherModel model, long lastSeenMs) {
    }

    private final Map<String, Entry> lakes = new ConcurrentHashMap<>();
    private final long leaseMs;
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "weather-tick");
        t.setDaemon(true);
        return t;
    });

    public LakeWeatherRegistry(@Value("${app.weather.lease-ms:60000}") long leaseMs) {
        this.leaseMs = leaseMs;
    }

    @PostConstruct
    void start() {
        scheduler.scheduleWithFixedDelay(this::tickSafely, 1000, 1000, TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    void stop() {
        scheduler.shutdownNow();
    }

    /** Renews the leases of the reported lakes (creating new ones) and returns their weather. */
    public List<LakeWeatherDto> lease(List<LakeWeatherRequest> requests) {
        long now = System.currentTimeMillis();
        List<LakeWeatherDto> out = new ArrayList<>(requests.size());
        for (LakeWeatherRequest request : requests) {
            if (!valid(request)) {
                continue;
            }
            Entry entry = lakes.compute(request.lakeId(), (id, existing) -> {
                if (existing != null) {
                    return new Entry(existing.model(), now);
                }
                if (lakes.size() >= MAX_LAKES) {
                    return null;
                }
                WeatherModel model = new WeatherModel(request);
                model.update(now); // first state right away
                return new Entry(model, now);
            });
            if (entry != null && entry.model().latest() != null) {
                out.add(entry.model().latest());
            }
        }
        return out;
    }

    public Optional<LakeWeatherDto> current(String lakeId) {
        Entry entry = lakes.get(lakeId);
        return entry == null ? Optional.empty() : Optional.ofNullable(entry.model().latest());
    }

    public int size() {
        return lakes.size();
    }

    void tick(long now) {
        lakes.entrySet().removeIf(e -> now - e.getValue().lastSeenMs() > leaseMs);
        for (Entry entry : lakes.values()) {
            entry.model().update(now);
        }
    }

    private void tickSafely() {
        try {
            tick(System.currentTimeMillis());
        } catch (RuntimeException ex) {
            log.error("Weather tick failed", ex);
        }
    }

    private static boolean valid(LakeWeatherRequest r) {
        return r != null && r.lakeId() != null && !r.lakeId().isBlank() && r.lakeId().length() <= 64
            && r.width() > 0 && r.width() <= MAX_LAKE_SIDE && r.height() > 0 && r.height() <= MAX_LAKE_SIDE
            && Double.isFinite(r.prevailingDirection());
    }
}
