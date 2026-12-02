package com.sailboats.weather.model;

import com.sailboats.common.dto.CloudCellDto;
import com.sailboats.common.dto.CloudLayersDto;
import com.sailboats.common.dto.ForecastDto;
import com.sailboats.common.dto.ForecastEntryDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WeatherStateDto;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.EnumMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;

/**
 * The atmosphere of one lake ("mały model pogodowy"):
 * <ul>
 *   <li>a planned regime timeline with fronts ({@link WeatherTimeline}) - the truth;</li>
 *   <li>a barometer that reacts ~30 game minutes ahead of the weather;</li>
 *   <li>convective cloud cells (cumulus, congestus, cumulonimbus) with a life
 *       cycle, drifting with the wind aloft; cumulonimbi rain and throw lightning;</li>
 *   <li>sea state growing toward the wind's equilibrium;</li>
 *   <li>forecasts from a small ensemble sampling the plan with errors that grow
 *       with lead time, so short-range forecasts are reliable and long-range
 *       ones only roughly right.</li>
 * </ul>
 * Not thread-safe: {@link #update(long)} runs on one scheduler thread; readers
 * only take the immutable {@link #latest()} DTO.
 */
public final class WeatherModel {

    /** Game seconds per real second: a game hour lasts ten real minutes. */
    public static final double TIME_SCALE = 6.0;
    static final double FORECAST_EVERY_MINUTES = 15;
    static final double FORECAST_BLOCK_MINUTES = 30;
    static final int FORECAST_BLOCKS = 6;
    static final int ENSEMBLE = 12;
    private static final double LIGHTNING_MEMORY_MS = 6000;
    private static final double PRESSURE_LEAD_MINUTES = 30;
    /** Width of a large lake relative to the small one; wider lakes are mega / giga. */
    static final double LARGE_S = 10;
    /** Cap on the cloud-count multiplier of the mega / giga lakes (a large lake has 6). */
    static final double HUGE_AREA_CAP = 10;

    enum CellType { CUMULUS, CONGESTUS, CUMULONIMBUS }

    /** Cumulus cells per unit of lake area under a sky full of fair-weather cumulus. */
    static final double CUMULUS_CELLS = 10;
    /** A deck thinner than this is not named in the sky; nor a cell younger (less grown) than this. */
    static final double NAMED_COVER = 0.08;
    static final double NAMED_LIFE = 0.3;
    /** Cirrus this thick is a milky veil: cirrostratus. */
    static final double CIRROSTRATUS = 0.6;

    private static final class Cell {
        String id;
        CellType type;
        double x;
        double y;
        double r;
        double base;
        double top;
        double vx;
        double vy;
        double age;
        double duration;
        double rainMax;

        double life() {
            double grow = duration * 0.2;
            double decay = duration * 0.3;
            if (age < grow) {
                return age / grow;
            }
            if (age > duration - decay) {
                return Math.max(0, (duration - age) / decay);
            }
            return 1;
        }
    }

    private record Strike(LightningDto dto, long at) {
    }

    // Winter: a cold day around WINTER_MEAN C (this lake WINTER_SPREAD warmer or colder),
    // the sun lifting it by up to WINTER_DIURNAL, a cloud blanket keeping it milder.
    static final double WINTER_MEAN = -4;
    static final double WINTER_SPREAD = 2;
    static final double WINTER_DIURNAL = 4;
    static final double WINTER_CLOUD_WARMTH = 1.5;
    static final double WINTER_MIN = -12;
    static final double WINTER_MAX = 2;

    private final LakeWeatherRequest lake;
    private final Season season;
    private final double winterOffset;
    private final double s;        // lake width relative to the small lake
    private final double rs;       // cloud size scale
    // Cloud height scale: like rs, but no higher than on a large lake - the 3D
    // view only sees ~70 units through its haze, taller clouds would vanish.
    private final double rh;
    private final WeatherTimeline timeline;
    private final Random rng;
    private final long gustSeed;
    private final List<Cell> cells = new ArrayList<>();
    private final Deque<Strike> strikes = new ArrayDeque<>();
    private final Deque<double[]> pressureHistory = new ArrayDeque<>(); // {gameMinutes, hPa}
    private long cellSeq;
    private long strikeSeq;
    private int forecastIssue;
    private double pressure;
    private double waveHeight;
    private long lastUpdateMs;
    private ForecastDto forecast;
    private double lastForecastAt = Double.NEGATIVE_INFINITY;
    private volatile LakeWeatherDto latest;

    public WeatherModel(LakeWeatherRequest lake) {
        this.lake = lake;
        this.s = Math.max(1, lake.width() / 28.0);
        this.rs = Math.pow(s, 0.25);
        this.rh = Math.pow(Math.min(s, LARGE_S), 0.25);
        this.rng = new Random(lake.seed() ^ 0xC0FFEEL);
        this.gustSeed = lake.seed() * 31 + 7;
        this.season = Season.orSummer(lake.season());
        // Each winter lake has its own cold: a few degrees either way.
        this.winterOffset = (new Random(lake.seed() ^ 0x5EA5L).nextDouble() - 0.5) * 2 * WINTER_SPREAD;
        double startHour = 9 + new Random(lake.seed()).nextDouble() * 5; // late morning .. early afternoon
        WeatherSettingsDto settings = WeatherSettingsDto.normalize(lake.settings());
        Regime first;
        if (settings.regime() != null) {
            // Fixed weather, or the weather a dynamic lake was asked to start with.
            first = Regime.valueOf(settings.regime().toUpperCase(Locale.ROOT));
            if (season.snowy() && first == Regime.THUNDERSTORM) {
                first = Regime.SHOWERS; // no thunder in winter: heavy snow showers instead
            }
        } else {
            // A new lake opens with friendly weather; what follows is up to the dice.
            Regime[] gentle = {Regime.CALM, Regime.FAIR, Regime.FAIR, Regime.BREEZY};
            first = gentle[new Random(lake.seed() + 1).nextInt(gentle.length)];
        }
        this.timeline = new WeatherTimeline(lake.seed(), startHour, first, settings, season);
        this.timeline.extendTo(6 * 60);
        this.pressure = timeline.at(PRESSURE_LEAD_MINUTES).pressure();
        this.waveHeight = seaFor(timeline.at(0));
        this.lastUpdateMs = lake.createdAtMs();
    }

    public Season season() {
        return season;
    }

    /** Game minutes of barometer history needed before a trend is reported. */
    private static final double TREND_MIN_SPAN = 10;

    public LakeWeatherRequest lake() {
        return lake;
    }

    public LakeWeatherDto latest() {
        return latest;
    }

    public double gameMinutes(long nowMs) {
        return Math.max(0, (nowMs - lake.createdAtMs()) / 1000.0 * TIME_SCALE / 60.0);
    }

    /** Advance the atmosphere to {@code nowMs} (call about once a second). */
    public void update(long nowMs) {
        double dt = Math.max(0, Math.min(5, (nowMs - lastUpdateMs) / 1000.0));
        boolean firstUpdate = latest == null;
        lastUpdateMs = nowMs;
        double gm = gameMinutes(nowMs);
        timeline.extendTo(gm + 6 * 60);
        timeline.forgetBefore(gm - 120);
        WeatherTimeline.Conditions c = timeline.at(gm);
        double windDir = normalize(lake.prevailingDirection() + c.windOffset());

        // Barometer leads the weather: it already feels the front that is coming.
        double target = timeline.at(gm + PRESSURE_LEAD_MINUTES).pressure();
        if (firstUpdate) {
            // A model (re)built mid-life (e.g. after a weather-service restart)
            // starts settled instead of sweeping from a stale value.
            pressure = target;
            waveHeight = seaFor(c);
        }
        pressure += (target - pressure) * (1 - Math.exp(-dt / 25.0));
        pressureHistory.addLast(new double[] {gm, pressure});
        while (pressureHistory.size() > 2 && pressureHistory.peekFirst()[0] < gm - 60) {
            pressureHistory.removeFirst();
        }
        waveHeight += (seaFor(c) - waveHeight) * (1 - Math.exp(-dt / 60.0));

        if (firstUpdate) {
            seedInitialCells(c, windDir);
        }
        updateCells(dt, c, windDir);
        throwLightning(dt, c, nowMs);
        if (gm - lastForecastAt >= FORECAST_EVERY_MINUTES || forecast == null) {
            forecast = issueForecast(gm);
            lastForecastAt = gm;
        }
        latest = new LakeWeatherDto(lake.lakeId(), nowMs, gustSeed, buildState(gm, c, windDir), forecast,
            recentStrikes(nowMs));
    }

    // ---- Clouds -------------------------------------------------------------------

    private Map<CellType, Integer> targets(WeatherTimeline.Conditions c) {
        double area = Math.min(6, Math.pow(s, 0.8));
        if (huge()) {
            // Mega / giga lakes: somewhat more cells than a large lake, but capped -
            // every client gets the whole sky once a second (~175 cells at most).
            area = Math.min(HUGE_AREA_CAP, 6 * Math.pow(s / LARGE_S, 0.35));
        }
        // Layered cloud (stratus below, an altostratus sheet above) shades the
        // ground and damps convection; showers come from convective cells only,
        // steady warm-front rain falls from the nimbostratus deck.
        double cumulus = c.cumulus() * CUMULUS_CELLS * (1 - c.stratus()) * (1 - 0.4 * c.altostratus());
        double congestus = c.convectiveRain() * 6 * (1 - c.stratus() * 0.5);
        double cb = c.storm() * 1.6;
        Map<CellType, Integer> t = new EnumMap<>(CellType.class);
        t.put(CellType.CUMULUS, (int) Math.round(cumulus * area));
        t.put(CellType.CONGESTUS, (int) Math.round(congestus * area));
        t.put(CellType.CUMULONIMBUS, (int) Math.round(cb * area));
        return t;
    }

    private void seedInitialCells(WeatherTimeline.Conditions c, double windDir) {
        for (Map.Entry<CellType, Integer> e : targets(c).entrySet()) {
            for (int k = 0; k < e.getValue(); k++) {
                Cell cell = newCell(e.getKey(), c, windDir, false);
                cell.age = rng.nextDouble() * cell.duration * 0.6;
                cells.add(cell);
            }
        }
    }

    private void updateCells(double dt, WeatherTimeline.Conditions c, double windDir) {
        double aloft = Math.toRadians(windDir + 20); // wind veers with height
        double speed = (0.05 + 0.006 * c.windKnots()) * Math.sqrt(s);
        Map<CellType, Integer> counts = new EnumMap<>(CellType.class);
        Iterator<Cell> it = cells.iterator();
        while (it.hasNext()) {
            Cell cell = it.next();
            cell.vx = Math.cos(aloft) * speed;
            cell.vy = Math.sin(aloft) * speed;
            cell.x += cell.vx * dt;
            cell.y += cell.vy * dt;
            cell.age += dt;
            double margin = cell.r * 2.5;
            boolean gone = cell.x < -margin || cell.y < -margin
                || cell.x > lake.width() + margin || cell.y > lake.height() + margin;
            if (cell.age >= cell.duration || gone) {
                it.remove();
            } else {
                counts.merge(cell.type, 1, Integer::sum);
            }
        }
        for (Map.Entry<CellType, Integer> e : targets(c).entrySet()) {
            int have = counts.getOrDefault(e.getKey(), 0);
            if (have < e.getValue()) {
                cells.add(newCell(e.getKey(), c, windDir, true)); // at most one new cell per type per update
            } else if (have > e.getValue()) {
                // The regime moved on: let the oldest surplus cell start dissipating.
                for (Cell cell : cells) {
                    if (cell.type == e.getKey() && cell.age < cell.duration * 0.7) {
                        cell.duration = Math.max(cell.age + 30, cell.duration * 0.7);
                        cell.age = Math.max(cell.age, cell.duration * 0.7);
                        break;
                    }
                }
            }
        }
    }

    private Cell newCell(CellType type, WeatherTimeline.Conditions c, double windDir, boolean upwind) {
        Cell cell = new Cell();
        cell.id = "cl-" + (++cellSeq);
        cell.type = type;
        switch (type) {
            case CUMULUS -> {
                cell.r = (2 + rng.nextDouble() * 2) * rs;
                cell.base = 9 * rh;
                cell.top = (12 + rng.nextDouble() * 2) * rh;
                cell.duration = 240 + rng.nextDouble() * 360;
                cell.rainMax = 0;
            }
            case CONGESTUS -> {
                cell.r = (3 + rng.nextDouble() * 2) * rs;
                cell.base = 8 * rh;
                cell.top = (16 + rng.nextDouble() * 4) * rh;
                cell.duration = 240 + rng.nextDouble() * 240;
                cell.rainMax = c.convectiveRain() > 0.2 ? 0.35 : 0;
            }
            case CUMULONIMBUS -> {
                cell.r = (4.5 + rng.nextDouble() * 2.5) * rs;
                cell.base = 6 * rh;
                cell.top = (28 + rng.nextDouble() * 6) * rh;
                cell.duration = 360 + rng.nextDouble() * 360;
                cell.rainMax = 1;
            }
        }
        if (upwind && !huge()) {
            // Enter from the upwind edge so the cell drifts across the lake. (On a
            // mega / giga lake it would die long before reaching the middle: there
            // cells form anywhere, growing from nothing, as convection does.)
            double aloft = Math.toRadians(windDir + 20);
            double ux = Math.cos(aloft);
            double uy = Math.sin(aloft);
            double cx = lake.width() / 2 - ux * (lake.width() / 2 + cell.r);
            double cy = lake.height() / 2 - uy * (lake.height() / 2 + cell.r);
            double spread = (rng.nextDouble() - 0.5) * Math.max(lake.width(), lake.height());
            cell.x = cx - uy * spread;
            cell.y = cy + ux * spread;
        } else {
            cell.x = rng.nextDouble() * lake.width();
            cell.y = rng.nextDouble() * lake.height();
        }
        return cell;
    }

    private void throwLightning(double dt, WeatherTimeline.Conditions c, long nowMs) {
        double activity = c.regime() == Regime.THUNDERSTORM ? 1.0 : 0.4;
        for (Cell cell : cells) {
            if (cell.type != CellType.CUMULONIMBUS) {
                continue;
            }
            double life = cell.life();
            double p = 0.15 * life * life * activity * dt;
            if (rng.nextDouble() < p) {
                double a = rng.nextDouble() * Math.PI * 2;
                double d = Math.sqrt(rng.nextDouble()) * cell.r * 0.6;
                LightningDto dto = new LightningDto("lt-" + lake.lakeId().hashCode() + "-" + (++strikeSeq),
                    round2(cell.x + Math.cos(a) * d), round2(cell.y + Math.sin(a) * d),
                    round2(0.6 + rng.nextDouble() * 0.4));
                strikes.addLast(new Strike(dto, nowMs));
            }
        }
        while (!strikes.isEmpty() && nowMs - strikes.peekFirst().at() > LIGHTNING_MEMORY_MS) {
            strikes.removeFirst();
        }
    }

    private List<LightningDto> recentStrikes(long nowMs) {
        List<LightningDto> out = new ArrayList<>(strikes.size());
        for (Strike strike : strikes) {
            if (nowMs - strike.at() <= LIGHTNING_MEMORY_MS) {
                out.add(strike.dto());
            }
        }
        return out;
    }

    // ---- Forecast -----------------------------------------------------------------

    /**
     * Ensemble forecast: each member samples the plan at a time shifted by a
     * random error and scales the wind; the spread grows with lead time.
     */
    ForecastDto issueForecast(double gm) {
        forecastIssue++;
        double firstBlock = Math.floor(gm / FORECAST_BLOCK_MINUTES) * FORECAST_BLOCK_MINUTES;
        List<ForecastEntryDto> entries = new ArrayList<>(FORECAST_BLOCKS);
        for (int b = 0; b < FORECAST_BLOCKS; b++) {
            double from = firstBlock + b * FORECAST_BLOCK_MINUTES;
            double center = from + FORECAST_BLOCK_MINUTES / 2;
            double lead = Math.max(0, center - gm);
            Random member = new Random(lake.seed() * 1_000_003L + forecastIssue * 97L + b);
            double sigmaT = 4 + lead * 0.18;
            double sigmaW = 0.05 + lead / 900.0;
            double sigmaD = 5 + lead / 10.0;
            double[] knots = new double[ENSEMBLE];
            double sumX = 0;
            double sumY = 0;
            int rain = 0;
            int storm = 0;
            int fog = 0;
            double gust = 0;
            Map<Regime, Integer> votes = new EnumMap<>(Regime.class);
            for (int m = 0; m < ENSEMBLE; m++) {
                WeatherTimeline.Conditions c = timeline.at(Math.max(0, center + member.nextGaussian() * sigmaT));
                knots[m] = Math.max(0.5, c.windKnots() * (1 + member.nextGaussian() * sigmaW));
                double dir = Math.toRadians(lake.prevailingDirection() + c.windOffset() + member.nextGaussian() * sigmaD);
                sumX += Math.cos(dir);
                sumY += Math.sin(dir);
                gust += c.gustiness();
                rain += c.rain() >= 0.3 ? 1 : 0;
                storm += c.storm() >= 0.5 ? 1 : 0;
                fog += c.fog() >= 0.5 ? 1 : 0;
                votes.merge(c.regime(), 1, Integer::sum);
            }
            Arrays.sort(knots);
            double median = (knots[ENSEMBLE / 2 - 1] + knots[ENSEMBLE / 2]) / 2;
            Regime mode = votes.entrySet().stream().max(Map.Entry.comparingByValue()).orElseThrow().getKey();
            double agreement = votes.get(mode) / (double) ENSEMBLE;
            entries.add(new ForecastEntryDto(from, from + FORECAST_BLOCK_MINUTES, name(mode),
                round2(normalize(Math.toDegrees(Math.atan2(sumY, sumX)))), round2(median),
                round2(median * (1 + gust / ENSEMBLE)), round2(rain / (double) ENSEMBLE),
                round2(storm / (double) ENSEMBLE), round2(fog / (double) ENSEMBLE), round2(agreement)));
        }
        return new ForecastDto(round2(gm), List.copyOf(entries));
    }

    // ---- State ----------------------------------------------------------------------

    private WeatherStateDto buildState(double gm, WeatherTimeline.Conditions c, double windDir) {
        double hour = timeline.hourAt(gm);
        double trend = 0;
        if (pressureHistory.size() >= 2) {
            double[] first = pressureHistory.peekFirst();
            double span = gm - first[0];
            if (span >= TREND_MIN_SPAN) {
                trend = (pressure - first[1]) / span * 60;
            }
        }
        double temperature = temperature(hour, c);
        // Falling snow hides the shore sooner than rain does.
        double visibility = (40 - 37 * c.fog()) * (1 - (season.snowy() ? 0.55 : 0.4) * c.rain());
        List<CloudCellDto> clouds = new ArrayList<>(cells.size());
        for (Cell cell : cells) {
            double life = cell.life();
            clouds.add(new CloudCellDto(cell.id, cell.type.name().toLowerCase(Locale.ROOT), round2(cell.x), round2(cell.y),
                round2(cell.r), round2(cell.base), round2(cell.top), round3(cell.vx), round3(cell.vy),
                round2(cell.rainMax * life), round2(life)));
        }
        // A frozen lake has no sea at all (no height, no period).
        double wavePeriod = season.frozen() ? 0 : 2 + 2 * Math.sqrt(waveHeight);
        return new WeatherStateDto(round2(gm), round2(hour), name(c.regime()), round2(windDir),
            round2(c.windKnots()), round2(c.windKnots() * (1 + c.gustiness())), round2(pressure), round2(trend),
            round2(temperature), round2(c.cloudCover()), round2(c.rain()), round2(c.fog()), round2(visibility),
            round2(waveHeight), round2(wavePeriod),
            new CloudLayersDto(round2(c.stratus()), round2(c.altostratus()), round2(c.cirrus()),
                round2(c.stratocumulus()), round2(c.cirrocumulus())),
            List.copyOf(clouds), warnings(gm, c), season.snowy() ? WeatherStateDto.SNOW : WeatherStateDto.RAIN,
            sky(c));
    }

    /**
     * The clouds seen from the lake, the most telling first (podręcznik
     * s. 132-139): a cumulonimbus means a storm and squalls, nimbostratus
     * steady rain, towering congestus showers; cirrocumulus herald a cold
     * front, cirrus thickening into cirrostratus and then altostratus a warm
     * one; stratus and stratocumulus mean stable, humid air (fog is stratus on
     * the water), cumulus fair weather. Left out: clouds hidden above a closed
     * low deck, and once the towers of showery or stormy weather have grown,
     * its scud, anvil debris and young cumulus.
     */
    List<String> sky(WeatherTimeline.Conditions c) {
        Map<CellType, Integer> grown = new EnumMap<>(CellType.class);
        for (Cell cell : cells) {
            if (cell.life() >= NAMED_LIFE) {
                grown.merge(cell.type, 1, Integer::sum);
            }
        }
        boolean towers = grown.containsKey(CellType.CUMULONIMBUS) || grown.containsKey(CellType.CONGESTUS);
        boolean nimbostratus = c.stratus() >= 0.5 && c.rain() - c.convectiveRain() >= 0.2;
        List<String> out = new ArrayList<>(4);
        if (grown.containsKey(CellType.CUMULONIMBUS)) {
            out.add("cumulonimbus");
        }
        if (nimbostratus) {
            out.add("nimbostratus");
        }
        if (grown.containsKey(CellType.CONGESTUS)) {
            out.add("congestus");
        }
        if (towers && (c.storm() >= 0.3 || c.convectiveRain() >= 0.2)) {
            return List.copyOf(out); // showery or stormy weather: its towers say it all
        }
        boolean highSeen = c.stratus() < 0.6 && c.cirrus() >= NAMED_COVER;
        boolean cellular = c.cirrocumulus() >= 0.5 * c.cirrus();
        if (highSeen && cellular) {
            out.add("cirrocumulus");
        }
        if (c.stratus() < 0.8 && c.altostratus() >= NAMED_COVER) {
            out.add("altostratus");
        }
        if (highSeen && !cellular) {
            out.add(c.cirrus() >= CIRROSTRATUS ? "cirrostratus" : "cirrus");
        }
        if (!nimbostratus && c.stratus() >= NAMED_COVER) {
            out.add(c.stratocumulus() >= 0.5 * c.stratus() ? "stratocumulus" : "stratus");
        }
        if (grown.containsKey(CellType.CUMULUS) && c.stratus() < 0.8) {
            out.add("cumulus");
        }
        return List.copyOf(out);
    }

    /**
     * Air temperature (C): a summer day of 9..21 C, or in winter a frosty one
     * of about -10..+2 C - warmest early in the afternoon, colder under rain
     * in summer, milder under a cloud blanket in winter (clear winter skies
     * freeze hardest).
     */
    private double temperature(double hour, WeatherTimeline.Conditions c) {
        double day = Math.sin((hour - 9) / 24 * Math.PI * 2);
        if (!season.snowy()) {
            return 15 + 6 * day - 3 * c.cloudCover() - 4 * c.rain();
        }
        double t = WINTER_MEAN + winterOffset + WINTER_DIURNAL * day * (1 - 0.5 * c.cloudCover())
            + WINTER_CLOUD_WARMTH * (c.cloudCover() - 0.5);
        return Math.max(WINTER_MIN, Math.min(WINTER_MAX, t));
    }

    /** The sea the wind builds up to; nothing at all on a frozen lake. */
    private double seaFor(WeatherTimeline.Conditions c) {
        return season.frozen() ? 0 : equilibriumWave(c);
    }

    private List<String> warnings(double gm, WeatherTimeline.Conditions c) {
        List<String> out = new ArrayList<>(4);
        boolean storm = c.regime() == Regime.THUNDERSTORM;
        boolean gale = c.regime() == Regime.GALE;
        boolean hurricane = c.regime() == Regime.HURRICANE;
        if (forecast != null) {
            for (ForecastEntryDto e : forecast.entries()) {
                if (e.toMinutes() < gm || e.fromMinutes() > gm + 30) {
                    continue;
                }
                storm |= e.stormProbability() >= 0.5;
                gale |= "gale".equals(e.regime()) && e.confidence() >= 0.5;
                hurricane |= "hurricane".equals(e.regime()) && e.confidence() >= 0.5;
            }
        }
        if (storm) {
            out.add("thunderstorm");
        }
        if (hurricane) {
            out.add("hurricane");
        } else if (gale) {
            out.add("gale"); // a hurricane warning says it all
        }
        if (c.fog() >= 0.5) {
            out.add("fog");
        }
        return List.copyOf(out);
    }

    WeatherTimeline timeline() {
        return timeline;
    }

    /** Mega / giga lake (wider than a large one). */
    private boolean huge() {
        return s > LARGE_S + 1e-9;
    }

    int cellCount(CellType type) {
        return (int) cells.stream().filter(cell -> cell.type == type).count();
    }

    /**
     * The wind sea the wind builds up to: the Beaufort scale's probable wave
     * height for the mean wind (a gale, 34-40 kn, raises some 5.5 m), a little
     * higher in a gusty wind. The sea gets there with a lag (see update).
     */
    private static double equilibriumWave(WeatherTimeline.Conditions c) {
        return beaufortWave(c.windKnots() * DISPLAY_KNOTS) * (1 + 0.15 * c.gustiness());
    }

    /** Game knots x this = knots as the players see them (the HUD and the Beaufort scale). */
    static final double DISPLAY_KNOTS = 2.5;
    // Beaufort scale (Met Office): mean wind (kn) -> probable height (m) of a well-developed wind sea.
    private static final double[] BEAUFORT_KNOTS = {0, 2, 5, 9, 13, 19, 24, 30, 37, 44, 52, 60, 70};
    private static final double[] BEAUFORT_WAVE = {0, 0.1, 0.2, 0.6, 1.0, 2.0, 3.0, 4.0, 5.5, 7.0, 9.0, 11.5, 14.0};

    /** Probable wave height (m) for a mean wind of {@code knots}: the Beaufort table, interpolated. */
    static double beaufortWave(double knots) {
        if (!(knots > 0)) {
            return 0;
        }
        int last = BEAUFORT_KNOTS.length - 1;
        if (knots >= BEAUFORT_KNOTS[last]) {
            return BEAUFORT_WAVE[last];
        }
        int i = 1;
        while (BEAUFORT_KNOTS[i] < knots) {
            i++;
        }
        double t = (knots - BEAUFORT_KNOTS[i - 1]) / (BEAUFORT_KNOTS[i] - BEAUFORT_KNOTS[i - 1]);
        return BEAUFORT_WAVE[i - 1] + (BEAUFORT_WAVE[i] - BEAUFORT_WAVE[i - 1]) * t;
    }

    static String name(Regime r) {
        return r.name().toLowerCase(Locale.ROOT);
    }

    private static double normalize(double deg) {
        double d = deg % 360;
        return d < 0 ? d + 360 : d;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static double round3(double v) {
        return Math.round(v * 1000.0) / 1000.0;
    }
}
