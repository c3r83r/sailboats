package com.sailboats.simulation.weather;

import com.sailboats.common.dto.CloudCellDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.WeatherStateDto;
import com.sailboats.simulation.world.Noise2D;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The weather as the physics feels it on one lake. weather-service owns the
 * atmosphere (regime, base wind, cloud cells, lightning); this class turns its
 * latest state into a wind field sampled per boat per tick:
 * <ul>
 *   <li>base wind from the regime,</li>
 *   <li>gusts: a temporal "breathing" plus squall patches that travel downwind
 *       (visible as dark patches to a sharp-eyed sailor),</li>
 *   <li>outflow under cumulonimbus / congestus cells (gust fronts), strongest
 *       ahead of a moving cumulonimbus,</li>
 *   <li>inflow toward an approaching cumulonimbus: ahead of the cloud the wind
 *       slackens and turns toward it before the gust front hits (podręcznik
 *       s. 138; ABC kitesurfingu s. 39). A growing cell only draws air in, a
 *       dissipating one only blows out.</li>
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

    /** Peak outflow (game knots) under a mature cell; reaches out to {@link #OUTFLOW_REACH} radii. */
    static final double CB_OUTFLOW = 6.0;
    static final double CONGESTUS_OUTFLOW = 2.5;
    static final double OUTFLOW_REACH = 1.8;
    /** Peak inflow toward a cumulonimbus, felt on its leading side out to {@link #INFLOW_REACH} radii. */
    static final double CB_INFLOW = 3.0;
    static final double INFLOW_REACH = 4.0;
    /** The gust front runs ahead of the storm: outflow x(1 + this x cos(angle to the cell's track)). */
    private static final double OUTFLOW_AHEAD = 0.5;

    public record WindSample(double dirDeg, double knots) {
    }

    /** Life stage of a cumulonimbus, read from how its {@code life} changes between feeds. */
    enum Phase { GROWING, MATURE, DECAYING }

    private record Track(double life, Phase phase) {
    }

    /** A cell that bends the wind this tick: position extrapolated, unit vector of its track. */
    private record Storm(double x, double y, double r, double outflow, double inflow, double aheadBoost, double hx,
                         double hy) {
    }

    private final double prevailing;
    private final double patchSize;
    private final Set<String> seenStrikes = new LinkedHashSet<>();
    private final Map<String, Track> tracks = new HashMap<>();

    private LakeWeatherDto feed;
    private Noise2D gustNoise;
    private long gustSeed = Long.MIN_VALUE;

    // Per-tick derived values.
    private double baseDir;
    private double baseKnots;
    private double gustiness;
    private double waveHeight;
    /** Wave period (s) of the weather's sea, 0 = unknown. */
    private double wavePeriod;
    private double temporal;
    private double advX;
    private double advY;
    private long lastAdvanceMs = Long.MIN_VALUE;
    private static final double ADVECTION_WRAP = 100_000;
    private List<CloudCellDto> cells = List.of();
    private long cellsTime = Long.MIN_VALUE;
    private List<Storm> storms = List.of();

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
        List<LightningDto> fresh = List.of();
        if (latest != null && nowMs - latest.serverTime() < STALE_AFTER_MS && latest.state() != null) {
            feed = latest;
            WeatherStateDto s = latest.state();
            baseDir = s.windDirection();
            baseKnots = s.windKnots();
            gustiness = s.windKnots() > 0.1 ? Math.max(0, s.gustKnots() / s.windKnots() - 1) : 0;
            waveHeight = s.waveHeight();
            wavePeriod = s.wavePeriod();
            cells = s.clouds() == null ? List.of() : s.clouds();
            if (latest.serverTime() != cellsTime) {
                trackPhases(cells); // a new state: see which storms grow and which decay
            }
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
        storms = prepareStorms(nowMs);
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

        for (Storm st : storms) {
            double dx = x - st.x();
            double dy = y - st.y();
            double d = Math.hypot(dx, dy);
            if (d < 1e-6 || d >= st.r() * Math.max(OUTFLOW_REACH, st.inflow() > 0 ? INFLOW_REACH : 0)) {
                continue;
            }
            double ex = dx / d;
            double ey = dy / d;
            double along = ex * st.hx() + ey * st.hy(); // 1 straight ahead of the cell, -1 behind it
            double reach = st.r() * OUTFLOW_REACH;
            if (d < reach) {
                // Gust front: cold outflow spreading from under the cell.
                if (st.outflow() > 0) {
                    double profile = d < st.r() ? d / st.r() : (reach - d) / (reach - st.r());
                    double out = st.outflow() * profile * (1 + st.aheadBoost() * along);
                    u += ex * out;
                    v += ey * out;
                }
            } else if (along > 0) {
                // Inflow: ahead of the storm the air is drawn toward it, fading with distance.
                double k = (d - reach) / (st.r() * (INFLOW_REACH - OUTFLOW_REACH));
                double in = st.inflow() * along * Math.min(1, k / 0.15) * (1 - k);
                u -= ex * in;
                v -= ey * in;
            }
        }
        double knots = Math.hypot(u, v);
        double dir = Math.toDegrees(Math.atan2(v, u));
        return new WindSample(dir < 0 ? dir + 360 : dir, knots);
    }

    /**
     * How deep (x, y) lies under a thunderstorm (a cumulonimbus with its gust
     * front out): 0 outside its cell .. 1 at its centre. The up- and downdrafts
     * there throw aircraft about (service/Aircraft).
     */
    public double stormCore(double x, double y) {
        double core = 0;
        for (Storm st : storms) {
            if (st.aheadBoost() <= 0 || st.outflow() <= 0) {
                continue; // a towering cumulus or a cell still growing
            }
            double d = Math.hypot(x - st.x(), y - st.y());
            if (d < st.r()) {
                core = Math.max(core, 1 - d / st.r());
            }
        }
        return core;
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

    /** Wave period (s) of the weather's sea; 0 until the weather says. */
    public double wavePeriod() {
        return wavePeriod;
    }

    /** Latest state from weather-service, or null while running on the fallback. */
    public LakeWeatherDto feed() {
        return feed;
    }

    /** Life stage of the cumulonimbus {@code id} as last seen (mature if unknown). */
    Phase phaseOf(String id) {
        Track t = tracks.get(id);
        return t == null ? Phase.MATURE : t.phase();
    }

    /**
     * A cell's {@code life} rises while it grows, stays at 1 while mature and
     * falls while it dissipates. A cell seen for the first time below full
     * life is taken as growing (new cells start at zero).
     */
    private void trackPhases(List<CloudCellDto> list) {
        Map<String, Track> next = new HashMap<>();
        for (CloudCellDto c : list) {
            if (!"cumulonimbus".equals(c.type()) || c.id() == null) {
                continue;
            }
            double life = c.life();
            Track prev = tracks.get(c.id());
            Phase phase;
            if (life >= 0.995) {
                phase = Phase.MATURE;
            } else if (prev == null) {
                phase = Phase.GROWING;
            } else if (life > prev.life() + 1e-9) {
                phase = Phase.GROWING;
            } else if (life < prev.life() - 1e-9) {
                phase = Phase.DECAYING;
            } else {
                phase = prev.phase();
            }
            next.put(c.id(), new Track(life, phase));
        }
        tracks.clear();
        tracks.putAll(next);
    }

    private List<Storm> prepareStorms(long nowMs) {
        if (cells.isEmpty()) {
            return List.of();
        }
        double age = (nowMs - cellsTime) / 1000.0;
        double aloft = Math.toRadians(baseDir + 20); // cells drift with the wind aloft
        List<Storm> out = new ArrayList<>(cells.size());
        for (CloudCellDto c : cells) {
            boolean cb = "cumulonimbus".equals(c.type());
            if ((!cb && !"congestus".equals(c.type())) || !(c.r() > 0)) {
                continue;
            }
            double life = Math.max(0, Math.min(1, c.life()));
            Phase phase = cb ? phaseOf(c.id()) : Phase.MATURE;
            double outflow = phase != Phase.GROWING && life >= 0.3 ? (cb ? CB_OUTFLOW : CONGESTUS_OUTFLOW) * life : 0;
            double inflow = cb && phase != Phase.DECAYING ? CB_INFLOW * life : 0;
            if (outflow == 0 && inflow == 0) {
                continue;
            }
            double speed = Math.hypot(c.vx(), c.vy());
            double hx = speed > 1e-6 ? c.vx() / speed : Math.cos(aloft);
            double hy = speed > 1e-6 ? c.vy() / speed : Math.sin(aloft);
            out.add(new Storm(c.x() + c.vx() * age, c.y() + c.vy() * age, c.r(), outflow, inflow,
                cb ? OUTFLOW_AHEAD : 0, hx, hy));
        }
        return out;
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
