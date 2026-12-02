package com.sailboats.simulation.service;

import com.sailboats.common.dto.WaveSystemDto;
import java.util.ArrayList;
import java.util.List;

/**
 * The lake's waves. The server simulates them and the client draws the very
 * same surface (frontend render/scene3d/wave-field.ts, fed by
 * {@link #snapshot()}), so the waves a boat is seen riding are the waves that
 * carry it.
 *
 * <p>The sea is one or a few wave systems. Each is a long swell travelling
 * downwind, a shorter chop crossing it at an angle and a faint cross ripple,
 * the look the client always drew. A system's direction and wavelengths never
 * change while it lives, so its surface is a pure function of the server
 * clock and both sides agree on it exactly. When the wind swings or the wave
 * period changes for good, a new system builds while the old one dies away
 * ({@link #CROSSFADE_S}): no wave is ever re-phased, just as a real sea does
 * not turn on the spot either. Only the amplitude follows the weather directly
 * (eased), and that changes nothing but the height.
 *
 * <p>The trains obey deep-water dispersion with {@link #GRAVITY}. What the sea
 * does to a hull ({@link #carry}) is linear wave theory:
 * <ul>
 *   <li>the water moves under the surface, forward on the crests and back in
 *   the troughs (orbital motion), and carries the hull over the ground with it;</li>
 *   <li>the hull's speed through that moving water changes by
 *   {@code -speed x d(orbital)/d(along the hull)}. That is gravity pulling it
 *   down a face, less the part that only accelerates the water around it. A hull
 *   going about as fast as the waves therefore picks up speed on a front face
 *   and is carried (surfing), and one beating into them is slowed going up each
 *   face.</li>
 * </ul>
 * Both are taken between bow and stern, so a long hull rides over short waves.
 * Near a shore the waves first pile up and then break down to nothing at the
 * waterline (the breaker rule), on the same lake bed the client draws.
 */
final class SeaState {

    // ---- The look of the sea: keep in sync with the frontend's wave-field.ts ----
    static final double SWELL_AMP = 0.075;
    static final double SWELL_K = 0.42;
    static final double SWELL_W = 1.05;
    static final double CHOP_AMP = 0.038;
    static final double CHOP_K_ALONG = 0.8;
    static final double CHOP_K_CROSS = 0.3;
    static final double CHOP_W = 1.5;
    static final double RIPPLE_AMP = 0.02;
    static final double RIPPLE_K = 0.7;
    static final double RIPPLE_W = 0.7;
    /** Phase offsets of the chop and the ripple at a system's epoch (the swell's is 0). */
    static final double CHOP_PHASE = 2.1;
    static final double RIPPLE_PHASE = 4.2;
    static final double REFERENCE_WAVE_HEIGHT = 1.33;
    static final double REFERENCE_WAVE_PERIOD = 4.31;
    static final double MIN_HEIGHT_SCALE = 0.45;
    static final double MAX_HEIGHT_SCALE = 12;
    static final double MIN_LENGTH_SCALE = 0.45;
    static final double MAX_LENGTH_SCALE = 1.3;
    /** Share of the gustiness (wind / nominal) the swell and the chop follow. */
    static final double GUST_SHARE = 0.35;
    /** Game knots of the "nominal" breeze (client NOMINAL_WIND_STRENGTH) and the gustiness limits. */
    static final double NOMINAL_WIND = 5;
    static final double GUST_MIN = 0.6;
    static final double GUST_MAX = 1.7;
    // Shore: the breaker rule and shoaling (wave-field.ts).
    static final double BREAKER_RATIO = 0.4;
    static final double SHOAL_GAIN = 0.3;
    static final double SHOAL_FAR = 2.5;
    // The lake bed the client draws (terrain-mesh.ts TerrainRelief), in scene units.
    static final double RELIEF_DEPTH = 2.4;
    static final double OPEN_WATER_FROM = 0.09;
    static final double OPEN_WATER_TO = 0.22;
    static final double OPEN_WATER_DROP = 3;
    /** A lagoon basin counts this much shallower for the waves (client LAGOON_WAVE_DEPTH). */
    static final double LAGOON_DEPTH = 0.25;

    /**
     * Gravity of the drawn sea (units/s^2): every train obeys w^2 = g k with
     * this g, about 13 m/s^2 at 5 m per unit, close to the real 9.8.
     */
    static final double GRAVITY = SWELL_W * SWELL_W / SWELL_K;

    // ---- How the sea follows the weather ----------------------------------------
    /** 1/s: the amplitude eases toward the weather's wave height, the chop toward the gusts. */
    static final double SEA_RATE = 0.25;
    static final double GUST_RATE = 0.6;
    /** Seconds: the wind direction the sea follows lags this much (a gust's swing does not turn it). */
    static final double DIRECTION_LAG_S = 20;
    /** A new system builds once the wind has swung this far from the newest one (deg)... */
    static final double NEW_SEA_TURN_DEG = 20;
    /** ...or the period has changed its wavenumber by this share. */
    static final double NEW_SEA_RELENGTH = 0.12;
    /** Seconds for an old system to die away while the new one builds. */
    static final double CROSSFADE_S = 45;
    static final int MAX_SYSTEMS = 3;

    /** Water depth (scene units) the waves feel at a point of the lake. */
    interface Depths {
        double at(double x, double y);
    }

    /** One wave system: a fixed direction and wavelengths, a weight that builds or dies away. */
    static final class WaveSystem {
        final long epoch;
        final double direction;
        final double dx;
        final double dy;
        final double kScale;
        final double wScale;
        /** Crossfade progress 0..1; the amplitude weight is sin(level x pi / 2), so two crossing systems keep the sea's energy. */
        double level;
        boolean dying;

        WaveSystem(long epoch, double direction, double kScale, double level) {
            this.epoch = epoch;
            this.direction = direction;
            double r = Math.toRadians(direction);
            this.dx = Math.cos(r);
            this.dy = Math.sin(r);
            this.kScale = kScale;
            this.wScale = Math.sqrt(kScale);
            this.level = level;
        }

        double weight() {
            return Math.sin(Math.max(0, Math.min(1, level)) * Math.PI / 2);
        }
    }

    private final List<WaveSystem> systems = new ArrayList<>();
    private double heightScale = 1;
    private double gust = 1;
    /** The wind direction (deg, toward) the sea follows, lagged. */
    private double seaDirection = Double.NaN;
    private boolean frozen;
    private long lastUpdate = Long.MIN_VALUE;
    /** Changes whenever a system is born or dies: clients want that news at once. */
    private int revision;
    private final double[] bow = new double[2];
    private final double[] stern = new double[2];

    /**
     * Follows the weather. Call once per tick before the boats move.
     *
     * @param windDirection direction the wind blows toward (deg, world angle)
     * @param windStrength  lake wind in game knots (sets the gustiness of the chop)
     * @param waveHeight    the weather's wave height (m)
     * @param wavePeriod    the weather's wave period (s, 0 = unknown)
     * @param frozen        an ice sheet: no waves at all
     */
    void update(long now, double windDirection, double windStrength, double waveHeight, double wavePeriod, boolean frozen) {
        this.frozen = frozen;
        double targetHeight = seaHeightScale(waveHeight);
        double targetK = kScaleFor(wavePeriod);
        double targetGust = gustiness(windStrength);
        double dir = Double.isFinite(windDirection) ? windDirection : 0;
        if (systems.isEmpty() || lastUpdate == Long.MIN_VALUE) {
            // The first sea is already there, fully grown.
            systems.clear();
            seaDirection = dir;
            heightScale = targetHeight;
            gust = targetGust;
            systems.add(new WaveSystem(now, round(seaDirection), targetK, 1));
            revision++;
            lastUpdate = now;
            return;
        }
        double dt = Math.max(0, Math.min(1.0, (now - lastUpdate) / 1000.0));
        lastUpdate = now;
        seaDirection = normalize(seaDirection + delta(seaDirection, dir) * ease(1 / DIRECTION_LAG_S, dt));
        heightScale += (targetHeight - heightScale) * ease(SEA_RATE, dt);
        gust += (targetGust - gust) * ease(GUST_RATE, dt);

        WaveSystem newest = systems.get(systems.size() - 1);
        boolean turned = Math.abs(delta(newest.direction, seaDirection)) > NEW_SEA_TURN_DEG;
        boolean relength = Math.abs(targetK / newest.kScale - 1) > NEW_SEA_RELENGTH;
        if (turned || relength) {
            for (WaveSystem s : systems) {
                s.dying = true;
            }
            systems.add(new WaveSystem(now, round(seaDirection), targetK, 0));
            revision++;
            while (systems.size() > MAX_SYSTEMS) {
                systems.remove(weakest());
            }
        }
        double step = dt / CROSSFADE_S;
        for (int i = systems.size() - 1; i >= 0; i--) {
            WaveSystem s = systems.get(i);
            s.level = Math.max(0, Math.min(1, s.level + (s.dying ? -step : step)));
            if (s.dying && s.level <= 0) {
                systems.remove(i);
                revision++;
            }
        }
    }

    private int weakest() {
        int at = 0;
        for (int i = 1; i < systems.size(); i++) {
            if (systems.get(i).level < systems.get(at).level) {
                at = i;
            }
        }
        return at;
    }

    /** The systems as the clients draw them: ice and dead calm send none. */
    List<WaveSystemDto> snapshot() {
        if (frozen) {
            return List.of();
        }
        double g = gustFactor();
        List<WaveSystemDto> out = new ArrayList<>(systems.size());
        for (WaveSystem s : systems) {
            double w = s.weight();
            out.add(new WaveSystemDto(s.epoch, s.direction, s.kScale, round4(heightScale * g * w), round4(heightScale * w)));
        }
        return out;
    }

    int revision() {
        return revision;
    }

    List<WaveSystem> systemsForTest() {
        return systems;
    }

    boolean isFlat() {
        return frozen || systems.isEmpty();
    }

    /** Highest crest above the mean surface in open water (units), all systems together. */
    double amplitude() {
        if (frozen) {
            return 0;
        }
        double g = gustFactor();
        double sum = 0;
        for (WaveSystem s : systems) {
            sum += ((SWELL_AMP + CHOP_AMP) * g + RIPPLE_AMP) * heightScale * s.weight();
        }
        return sum;
    }

    /** Surface height (units above the mean water) at (x, y), server time `now`. */
    double heightAt(double x, double y, long now, Depths depths) {
        if (isFlat()) {
            return 0;
        }
        return openHeight(x, y, now) * surfaceFactor(x, y, depths);
    }

    /**
     * Slope of the surface at (x, y) (dimensionless rise per unit): out[0] =
     * d/dx, out[1] = d/dy, over a short base so a small board feels the faces.
     */
    void gradient(double x, double y, long now, Depths depths, double[] out) {
        double e = 0.15;
        out[0] = (heightAt(x + e, y, now, depths) - heightAt(x - e, y, now, depths)) / (2 * e);
        out[1] = (heightAt(x, y + e, now, depths) - heightAt(x, y - e, now, depths)) / (2 * e);
    }

    /**
     * What the waves do to a hull `length` units long at (x, y) heading
     * `headingRad` and making `speed` through the water (units/s, < 0 astern):
     * out[0], out[1] = the water's velocity under it (units/s), which carries it
     * over the ground; out[2] = the change of its speed through the water
     * (units/s^2). Both are taken between bow and stern.
     */
    void carry(double x, double y, double headingRad, double length, double speed, long now, Depths depths, double[] out) {
        if (isFlat()) {
            out[0] = 0;
            out[1] = 0;
            out[2] = 0;
            return;
        }
        double len = Math.max(0.2, length);
        double hx = Math.cos(headingRad);
        double hy = Math.sin(headingRad);
        double bx = x + hx * len / 2;
        double by = y + hy * len / 2;
        double sx = x - hx * len / 2;
        double sy = y - hy * len / 2;
        orbital(bx, by, now, bow);
        orbital(sx, sy, now, stern);
        double fb = surfaceFactor(bx, by, depths);
        double fs = surfaceFactor(sx, sy, depths);
        double ubx = bow[0] * fb;
        double uby = bow[1] * fb;
        double usx = stern[0] * fs;
        double usy = stern[1] * fs;
        out[0] = (ubx + usx) / 2;
        out[1] = (uby + usy) / 2;
        double gradient = ((ubx - usx) * hx + (uby - usy) * hy) / len;
        out[2] = -speed * gradient;
    }

    /** The open-water surface height (units) at (x, y): every train of every system. */
    double openHeight(double x, double y, long now) {
        double g = gustFactor();
        double h = 0;
        for (WaveSystem s : systems) {
            double w = s.weight();
            if (w <= 0) {
                continue;
            }
            double tau = (now - s.epoch) / 1000.0;
            double a = heightScale * w;
            double along = x * s.dx + y * s.dy;
            double cross = -x * s.dy + y * s.dx;
            h += SWELL_AMP * a * g * Math.sin(along * SWELL_K * s.kScale - SWELL_W * s.wScale * tau);
            h += CHOP_AMP * a * g * Math.sin((along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * s.kScale
                - CHOP_W * s.wScale * tau + CHOP_PHASE);
            h += RIPPLE_AMP * a * Math.sin(cross * RIPPLE_K + RIPPLE_W * tau + RIPPLE_PHASE);
        }
        return h;
    }

    /**
     * The water's velocity at the surface in open water (units/s) at (x, y):
     * each train's amplitude x angular frequency, in step with its height,
     * along its direction of travel.
     */
    void orbital(double x, double y, long now, double[] out) {
        double g = gustFactor();
        double ux = 0;
        double uy = 0;
        for (WaveSystem s : systems) {
            double w = s.weight();
            if (w <= 0) {
                continue;
            }
            double tau = (now - s.epoch) / 1000.0;
            double a = heightScale * w;
            double along = x * s.dx + y * s.dy;
            double cross = -x * s.dy + y * s.dx;
            // Swell: travels along (dx, dy).
            double w1 = SWELL_W * s.wScale;
            double u1 = SWELL_AMP * a * g * w1 * Math.sin(along * SWELL_K * s.kScale - w1 * tau);
            ux += u1 * s.dx;
            uy += u1 * s.dy;
            // Chop: travels along its wave vector (CHOP_K_ALONG, CHOP_K_CROSS) in the (along, cross) frame.
            double kx = CHOP_K_ALONG * s.dx - CHOP_K_CROSS * s.dy;
            double ky = CHOP_K_ALONG * s.dy + CHOP_K_CROSS * s.dx;
            double kn = Math.hypot(kx, ky);
            double w2 = CHOP_W * s.wScale;
            double u2 = CHOP_AMP * a * g * w2
                * Math.sin((along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * s.kScale - w2 * tau + CHOP_PHASE);
            ux += u2 * kx / kn;
            uy += u2 * ky / kn;
            // Ripple: its phase grows with time, so it travels against its wave vector (-dy, dx).
            double u3 = RIPPLE_AMP * a * RIPPLE_W * Math.sin(cross * RIPPLE_K + RIPPLE_W * tau + RIPPLE_PHASE);
            ux += u3 * s.dy;
            uy -= u3 * s.dx;
        }
        out[0] = ux;
        out[1] = uy;
    }

    /**
     * What the shore and the surf spots do to the open-water surface at (x, y):
     * the share of the open-water amplitude kept (the breaker rule over the lake
     * bed, or over a spot's reef where that is shallower) times the spot's swell boost.
     */
    double surfaceFactor(double x, double y, Depths depths) {
        if (spots.isEmpty()) {
            return shoreFactor(depths.at(x, y));
        }
        double[] spot = spotAt(x, y);
        return shoreFactor(Math.min(depths.at(x, y), spot[1]), amplitude() * spot[0]) * spot[0];
    }

    /** Share of the open-water amplitude kept over water `depth` deep: piled up in the shallows, nothing at the waterline. */
    double shoreFactor(double depth) {
        return shoreFactor(depth, amplitude());
    }

    private double shoreFactor(double depth, double amp) {
        if (!(amp > 0)) {
            return 0;
        }
        double x = depth * BREAKER_RATIO / amp;
        if (x >= SHOAL_FAR) {
            return 1;
        }
        if (!(x > 0)) {
            return 0;
        }
        double shoaling = 1;
        if (x > 1) {
            double u = (x - 1) / (SHOAL_FAR - 1);
            shoaling = 1 - u * u * (3 - 2 * u);
        }
        double piled = 1 + SHOAL_GAIN * shoaling;
        return Math.min(x, piled);
    }

    // ---- Surf spots: a reef the swell piles up on and breaks across ------------------
    /** Swell added over a spot's reef (the surface is x (1 + this) there, falling to nothing at SPOT_REACH x radius). */
    static final double SPOT_BOOST = 2.0;
    static final double SPOT_REACH = 1.6;
    /** The reef's depth (scene units) at its top and at its rim. */
    static final double SPOT_TOP_DEPTH = 0.12;
    static final double SPOT_RIM_DEPTH = 4.0;
    static final double SPOT_TOP_SHARE = 0.35;

    /** Surf spots {x, y, radius} of this lake. */
    private List<double[]> spots = List.of();

    void setSpots(List<double[]> spots) {
        this.spots = List.copyOf(spots);
    }

    /**
     * The nearest spot's effect at (x, y): out[0] = swell multiplier (1 = none),
     * out[1] = the reef's depth (infinite = no reef). The reef is a round bank:
     * a swell from any side meets its rim first and breaks across it, the line of
     * break sweeping round the bank (a peeling wave).
     */
    double[] spotAt(double x, double y) {
        double boost = 1;
        double depth = Double.POSITIVE_INFINITY;
        for (double[] sp : spots) {
            double r = Math.hypot(x - sp[0], y - sp[1]) / sp[2];
            if (r >= SPOT_REACH) {
                continue;
            }
            double w = 1 - smooth((r - 1) / (SPOT_REACH - 1));
            boost = Math.max(boost, 1 + SPOT_BOOST * w);
            if (r < 1) {
                double d = SPOT_TOP_DEPTH + (SPOT_RIM_DEPTH - SPOT_TOP_DEPTH) * smooth((r - SPOT_TOP_SHARE) / (1 - SPOT_TOP_SHARE));
                depth = Math.min(depth, d);
            }
        }
        return new double[] {boost, depth};
    }

    private static double smooth(double u) {
        double c = Math.max(0, Math.min(1, u));
        return c * c * (3 - 2 * c);
    }

    // ---- Surfing (service/Surfing) ------------------------------------------------
    /** Metres per scene unit (the drawn sea's scale, see {@link #GRAVITY}). */
    static final double UNIT_M = 5;

    /**
     * The dominant swell at (x, y), for the surfers: out[0..1] its direction of
     * travel, out[2] its celerity (units/s), out[3] its phase (rad: the surface
     * is a sin of it, so the front face is where cos is negative), out[4] the
     * steepest slope of its face (dimensionless), out[5] its height trough to
     * crest (m) and out[6] how hard it is breaking here (0 open water .. 1 a
     * plunging shore break). False on a flat sea.
     */
    boolean swellAt(double x, double y, long now, Depths depths, double[] out) {
        if (isFlat()) {
            return false;
        }
        WaveSystem best = null;
        for (WaveSystem s : systems) {
            if (best == null || s.weight() > best.weight()) {
                best = s;
            }
        }
        if (best == null || best.weight() <= 0) {
            return false;
        }
        double[] spot = spotAt(x, y);
        double depth = Math.min(depths.at(x, y), spot[1]);
        double shore = shoreFactor(depth, amplitude() * spot[0]) * spot[0];
        double amp = SWELL_AMP * heightScale * gustFactor() * best.weight() * shore;
        double k = SWELL_K * best.kScale;
        double w = SWELL_W * best.wScale;
        double tau = (now - best.epoch) / 1000.0;
        out[0] = best.dx;
        out[1] = best.dy;
        out[2] = w / k;
        out[3] = (x * best.dx + y * best.dy) * k - w * tau;
        out[4] = amp * k;
        out[5] = 2 * amp * UNIT_M;
        double ratio = depth * BREAKER_RATIO / Math.max(1e-6, amplitude() * spot[0]);
        out[6] = Math.max(0, Math.min(1, (SHOAL_FAR - ratio) / (SHOAL_FAR - 0.5)));
        return true;
    }

    /** Water depth the waves feel (scene units) over terrain of normalised height `h` (< 0 = water). */
    static double depthOf(double h, boolean lagoon) {
        if (!(h < 0)) {
            return 0;
        }
        double d = Math.min(1, -h);
        double u = Math.max(0, Math.min(1, (d - OPEN_WATER_FROM) / (OPEN_WATER_TO - OPEN_WATER_FROM)));
        double depth = RELIEF_DEPTH * Math.pow(d, 0.7) + OPEN_WATER_DROP * u * u * (3 - 2 * u);
        return lagoon ? depth * LAGOON_DEPTH : depth;
    }

    /** Amplitude multiplier for a sea of `waveHeight` m: to scale from the fair-weather sea up, gentler below it. */
    static double seaHeightScale(double waveHeight) {
        double h = Double.isFinite(waveHeight) && waveHeight > 0 ? waveHeight : REFERENCE_WAVE_HEIGHT;
        double scale = h >= REFERENCE_WAVE_HEIGHT ? h / REFERENCE_WAVE_HEIGHT : Math.sqrt(h / REFERENCE_WAVE_HEIGHT);
        return Math.max(MIN_HEIGHT_SCALE, Math.min(MAX_HEIGHT_SCALE, scale));
    }

    /** Wavenumber multiplier for a period (s): longer waves for a longer period. */
    static double kScaleFor(double wavePeriod) {
        double p = Double.isFinite(wavePeriod) && wavePeriod > 0 ? wavePeriod : REFERENCE_WAVE_PERIOD;
        return Math.round(Math.max(MIN_LENGTH_SCALE, Math.min(MAX_LENGTH_SCALE, REFERENCE_WAVE_PERIOD / p)) * 1000) / 1000.0;
    }

    static double gustiness(double windStrength) {
        double w = Double.isFinite(windStrength) ? windStrength : NOMINAL_WIND;
        return Math.max(GUST_MIN, Math.min(GUST_MAX, w / NOMINAL_WIND));
    }

    private double gustFactor() {
        return 1 + GUST_SHARE * (gust - 1);
    }

    private static double ease(double rate, double dt) {
        return 1 - Math.exp(-rate * dt);
    }

    private static double delta(double from, double to) {
        double d = (to - from) % 360;
        if (d > 180) {
            d -= 360;
        } else if (d < -180) {
            d += 360;
        }
        return d;
    }

    private static double normalize(double deg) {
        double d = deg % 360;
        return d < 0 ? d + 360 : d;
    }

    private static double round(double v) {
        return Math.round(v * 10) / 10.0;
    }

    private static double round4(double v) {
        return Math.round(v * 10_000) / 10_000.0;
    }
}
