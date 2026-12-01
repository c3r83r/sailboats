package com.sailboats.simulation.weather;

import com.sailboats.common.dto.CloudCellDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.world.Noise2D;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The weather as the physics feels it on one lake. weather-service owns the
 * atmosphere (regime, base wind, cloud cells, lightning); this class turns its
 * latest state into a wind field sampled per boat per tick:
 * <ul>
 *   <li>base wind from the regime,</li>
 *   <li>gusts: a temporal "breathing" plus squall patches that travel downwind
 *       (visible as dark patches to a sharp-eyed sailor),</li>
 *   <li>outflow under cumulonimbus / congestus cells (gust fronts),</li>
 * </ul>
 * Terrain shelter is applied by the caller. When no fresh state is available
 * (weather-service down) a calm, fair default keeps the game playable.
 *
 * <p>Used only on the simulation tick thread.
 */
public final class LocalWeather {

    /** A state older than this is ignored and the fallback is used. */
    static final long STALE_AFTER_MS = 10_000;
    static final double FALLBACK_KNOTS = 5.0;
    static final double FALLBACK_GUSTINESS = 0.3;
    private static final int SEEN_STRIKES = 256;

    public record WindSample(double dirDeg, double knots) {
    }

    private final double prevailing;
    private final double patchSize;
    private final Set<String> seenStrikes = new LinkedHashSet<>();

    private LakeWeatherDto feed;
    private Noise2D gustNoise;
    private long gustSeed = Long.MIN_VALUE;

    // Per-tick derived values.
    private long now;
    private double baseDir;
    private double baseKnots;
    private double gustiness;
    private double waveHeight;
    private double temporal;
    private double advX;
    private double advY;
    private long lastAdvanceMs = Long.MIN_VALUE;
    private static final double ADVECTION_WRAP = 100_000;
    private List<CloudCellDto> cells = List.of();
    private long cellsTime;

    public LocalWeather(double prevailingDirection, double worldWidth) {
        this.prevailing = prevailingDirection;
        this.patchSize = 5 * Math.sqrt(Math.max(1, worldWidth / 28.0));
        this.baseDir = prevailingDirection;
        this.baseKnots = FALLBACK_KNOTS;
        this.gustiness = FALLBACK_GUSTINESS;
        this.waveHeight = 0.2;
    }

    /**
     * Prepare the field for this tick from the latest weather-service state.
     *
     * @return lightning strikes not seen before (to apply and broadcast once)
     */
    public List<LightningDto> beginTick(long nowMs, LakeWeatherDto latest) {
        this.now = nowMs;
        List<LightningDto> fresh = List.of();
        if (latest != null && nowMs - latest.serverTime() < STALE_AFTER_MS && latest.state() != null) {
            feed = latest;
            WeatherStateDto s = latest.state();
            baseDir = s.windDirection();
            baseKnots = s.windKnots();
            gustiness = s.windKnots() > 0.1 ? Math.max(0, s.gustKnots() / s.windKnots() - 1) : 0;
            waveHeight = s.waveHeight();
            cells = s.clouds() == null ? List.of() : s.clouds();
            cellsTime = latest.serverTime();
            if (latest.gustSeed() != gustSeed) {
                gustSeed = latest.gustSeed();
                gustNoise = new Noise2D(gustSeed);
            }
            fresh = newStrikes(latest.lightning());
        } else {
            feed = null;
            baseDir = prevailing;
            baseKnots = FALLBACK_KNOTS;
            gustiness = FALLBACK_GUSTINESS;
            waveHeight += (0.2 - waveHeight) * 0.01;
            cells = List.of();
        }
        if (gustNoise == null) {
            gustNoise = new Noise2D(Double.doubleToLongBits(prevailing));
        }
        double t = nowMs / 1000.0;
        temporal = (0.16 * Math.sin(t * 0.37) + 0.11 * Math.sin(t * 0.83 + 1.7) + 0.07 * Math.sin(t * 1.9 + 0.5)) / 0.34;
        // Squall patches ride the wind: the noise lookup is carried downwind by
        // integrating the current wind (a product with epoch time would jump the
        // whole pattern whenever the wind changed). Wrapped to stay small.
        double dt = lastAdvanceMs == Long.MIN_VALUE ? 0 : Math.max(0, Math.min(1.0, (nowMs - lastAdvanceMs) / 1000.0));
        lastAdvanceMs = nowMs;
        double rad = Math.toRadians(baseDir);
        advX = (advX + Math.cos(rad) * baseKnots * 0.12 * dt) % ADVECTION_WRAP;
        advY = (advY + Math.sin(rad) * baseKnots * 0.12 * dt) % ADVECTION_WRAP;
        return fresh;
    }

    /** True wind at (x, y) before terrain effects. */
    public WindSample windAt(double x, double y) {
        double spatial = gustNoise.fbm((x - advX) / patchSize, (y - advY) / patchSize, 2, 2.0, 0.5);
        double gust = 1 + gustiness * (0.6 * temporal + 0.9 * spatial);
        gust = Math.max(0.45, Math.min(1 + 1.6 * gustiness, gust));
        double rad = Math.toRadians(baseDir);
        double u = Math.cos(rad) * baseKnots * gust;
        double v = Math.sin(rad) * baseKnots * gust;

        // Gust fronts: cold outflow spreading from under storm cells.
        double age = (now - cellsTime) / 1000.0;
        for (CloudCellDto c : cells) {
            double strength = switch (c.type()) {
                case "cumulonimbus" -> 6.0;
                case "congestus" -> 2.5;
                default -> 0;
            };
            if (strength == 0 || c.life() < 0.3) {
                continue;
            }
            double cx = c.x() + c.vx() * age;
            double cy = c.y() + c.vy() * age;
            double dx = x - cx;
            double dy = y - cy;
            double d = Math.hypot(dx, dy);
            double reach = c.r() * 1.8;
            if (d >= reach || d < 1e-6) {
                continue;
            }
            double profile = d < c.r() ? d / c.r() : (reach - d) / (reach - c.r());
            double out = strength * c.life() * profile;
            u += dx / d * out;
            v += dy / d * out;
        }
        double knots = Math.hypot(u, v);
        double dir = Math.toDegrees(Math.atan2(v, u));
        return new WindSample(dir < 0 ? dir + 360 : dir, knots);
    }

    /** Lake-wide wind for the HUD (direction, knots incl. the temporal gust). */
    public double baseDirection() {
        return baseDir;
    }

    public double headlineKnots() {
        return baseKnots * Math.max(0.45, 1 + gustiness * 0.6 * temporal);
    }

    public double waveHeight() {
        return waveHeight;
    }

    /** Latest state from weather-service, or null while running on the fallback. */
    public LakeWeatherDto feed() {
        return feed;
    }

    private List<LightningDto> newStrikes(List<LightningDto> strikes) {
        if (strikes == null || strikes.isEmpty()) {
            return List.of();
        }
        List<LightningDto> out = new ArrayList<>(2);
        for (LightningDto s : strikes) {
            if (seenStrikes.add(s.id())) {
                out.add(s);
            }
        }
        while (seenStrikes.size() > SEEN_STRIKES) {
            seenStrikes.remove(seenStrikes.iterator().next());
        }
        return out;
    }
}
