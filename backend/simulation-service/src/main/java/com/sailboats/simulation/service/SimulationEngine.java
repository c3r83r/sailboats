package com.sailboats.simulation.service;

import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.weather.WeatherFeed;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Manages many {@link LakeWorld}s (akweny / rooms). Each connected boat lives on
 * exactly one lake; a lake holds at most {@link LakeWorld#getCapacity()} humans.
 *
 * <p>Lakes are ephemeral rooms: they exist only while at least one human is on
 * them, so the registry lives purely in memory (no database). All membership
 * changes happen under a single lock, which makes the capacity check and the
 * join atomic.
 *
 * <p>A single scheduler thread ticks every world and hands the per-lake snapshots
 * to the listeners (the WebSocket layer). Listeners must not block.
 */
@Service
public class SimulationEngine {

    private static final Logger log = LoggerFactory.getLogger(SimulationEngine.class);

    static final long TICK_MS = 50;
    private static final long TICK_NANOS = TICK_MS * 1_000_000L;
    // A run a little early still steps (scheduler and clock granularity).
    private static final long EARLY_SLACK_NANOS = 5_000_000L;
    // After a stall, catch up at most this many steps per run; a backlog longer
    // than this (host suspended, very long GC) is dropped and the clock resyncs.
    private static final int MAX_CATCH_UP_STEPS = 4;
    private static final long MAX_BACKLOG_NANOS = 500_000_000L;
    private static final long LAKE_LIST_REFRESH_MS = 1000;
    private static final long ERROR_LOG_INTERVAL_MS = 10_000;
    static final String DEFAULT_BOAT_NAME = "Żeglarz";

    private final WeatherFeed weatherFeed;
    private final Object lock = new Object();
    // Serialises map generation for new lakes (outside `lock`).
    private final Object generationLock = new Object();
    private final Map<String, LakeWorld> worlds = new ConcurrentHashMap<>();
    private final Map<String, String> boatToLake = new ConcurrentHashMap<>();
    private final Map<String, String> boatNames = new ConcurrentHashMap<>();
    // The vessel each player chose last: kept across lake changes and reconnects
    // (open-water craft here, ice craft in iceVessels: one choice per season).
    private final Map<String, com.sailboats.simulation.model.VesselClass> boatVessels = new ConcurrentHashMap<>();
    private final Map<String, VesselClass> iceVessels = new ConcurrentHashMap<>();
    private final List<Consumer<TickResult>> listeners = new CopyOnWriteArrayList<>();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "simulation-tick");
        t.setDaemon(true);
        return t;
    });

    // Tick-thread-only state. The simulation clock: every physics step advances
    // it by exactly TICK_MS, and snapshots are stamped with it.
    private long simTimeMs;
    private long simNanos;
    private boolean clockStarted;
    private long lakesRefreshedAt;
    private long lastErrorLogAt;
    private int suppressedErrors;

    /**
     * Snapshots of every lake for one tick, plus the lake list when it was
     * refreshed and each lake's player marks (by lake id; sent only on change).
     */
    public record TickResult(Map<String, SimulationSnapshotDto> snapshots, List<LakeSummary> lakes,
                             Map<String, MarkBoard> marks) {

        public TickResult(Map<String, SimulationSnapshotDto> snapshots, List<LakeSummary> lakes) {
            this(snapshots, lakes, Map.of());
        }

        /** The marks of one lake (empty for a lake this tick did not cover). */
        public MarkBoard marksOf(String lakeId) {
            MarkBoard board = marks == null || lakeId == null ? null : marks.get(lakeId);
            return board == null ? MarkBoard.EMPTY : board;
        }
    }

    /** Lightweight summary of an active lake for the browser UI. */
    public record LakeSummary(String id, String name, String size, int boats, int capacity, boolean bots,
                              WeatherSettingsDto weather, Season season) {
    }

    public SimulationEngine(WeatherFeed weatherFeed) {
        this.weatherFeed = weatherFeed;
    }

    @PostConstruct
    void start() {
        weatherFeed.watch(this::weatherRequests);
        scheduler.scheduleAtFixedRate(this::tick, 0, TICK_MS, TimeUnit.MILLISECONDS);
    }

    /** Leases of every active lake's weather (polled by the weather feed thread). */
    List<LakeWeatherRequest> weatherRequests() {
        List<LakeWeatherRequest> out = new ArrayList<>(worlds.size());
        for (LakeWorld world : worlds.values()) {
            out.add(world.weatherRequest());
        }
        return out;
    }

    @PreDestroy
    void stop() {
        scheduler.shutdownNow();
    }

    public void addTickListener(Consumer<TickResult> listener) {
        listeners.add(listener);
    }

    /**
     * One scheduler run. Physics advances in fixed steps of {@link #TICK_MS} on
     * a simulation clock, and every snapshot is stamped with that clock - not
     * with the wall time the run happened to start at. Clients place snapshots on
     * a timeline by their stamp, so a run that starts late (a GC pause, CPU taken
     * by the other services) only delays the frame; it no longer makes the boats
     * look as if they stopped and then lunged forward. A late run catches up the
     * steps it missed instead of dropping them, so the game keeps real time.
     */
    void tick() {
        tick(System.nanoTime(), System.currentTimeMillis());
    }

    /** {@link #tick()} with the clocks given (tests). */
    void tick(long nowNanos, long wallMs) {
        if (!clockStarted || nowNanos - simNanos > MAX_BACKLOG_NANOS) {
            // First run, or a stall too long to replay: resync, one step from here.
            clockStarted = true;
            simNanos = nowNanos - TICK_NANOS;
            simTimeMs = wallMs - TICK_MS;
        }
        long due = (nowNanos - simNanos + EARLY_SLACK_NANOS) / TICK_NANOS;
        if (due <= 0) {
            return; // the scheduler's catch-up burst after a stall: already done
        }
        int steps = (int) Math.min(due, MAX_CATCH_UP_STEPS);
        try {
            for (int s = 1; s < steps; s++) {
                simNanos += TICK_NANOS;
                simTimeMs += TICK_MS;
                for (LakeWorld world : worlds.values()) {
                    world.advance(simTimeMs, weatherFeed.latest(world.getLakeId()));
                }
            }
            simNanos += TICK_NANOS;
            simTimeMs += TICK_MS;
            long now = simTimeMs;
            int total = worlds.size();
            Map<String, SimulationSnapshotDto> snapshots = new HashMap<>(total * 2);
            Map<String, MarkBoard> marks = new HashMap<>(total * 2);
            for (LakeWorld world : worlds.values()) {
                SimulationSnapshotDto snap = world.tick(now, weatherFeed.latest(world.getLakeId())).toBuilder()
                    .lakeTotal(total)
                    .build();
                snapshots.put(world.getLakeId(), snap);
                marks.put(world.getLakeId(), world.markBoard());
            }
            List<LakeSummary> lakes = null;
            if (now - lakesRefreshedAt >= LAKE_LIST_REFRESH_MS) {
                lakesRefreshedAt = now;
                lakes = listLakeSummaries();
            }
            TickResult result = new TickResult(snapshots, lakes, marks);
            for (Consumer<TickResult> listener : listeners) {
                listener.accept(result);
            }
        } catch (Throwable ex) {
            // An uncaught Throwable would cancel the scheduled task and freeze every
            // lake, so keep ticking - but don't flood the log at 20 Hz.
            logThrottled(wallMs, ex);
        }
    }

    private void logThrottled(long now, Throwable ex) {
        if (now - lastErrorLogAt >= ERROR_LOG_INTERVAL_MS) {
            log.error("Simulation tick failed ({} similar errors suppressed)", suppressedErrors, ex);
            lastErrorLogAt = now;
            suppressedErrors = 0;
        } else {
            suppressedErrors++;
        }
    }

    /**
     * A player connected: remember their name for when they launch a boat. They
     * wait in the lobby until they join or create a lake (a resumed boat stays
     * where it is).
     */
    public void registerPlayer(String boatId, String name) {
        boatNames.put(boatId, sanitizeName(name));
    }

    /** Place a boat on the fullest SMALL lake with room (or a new one): bots and tests. */
    public String assignBoat(String boatId, String name) {
        synchronized (lock) {
            boatNames.put(boatId, sanitizeName(name));
            String current = boatToLake.get(boatId);
            if (current != null) {
                return current;
            }
            LakeWorld lake = findLakeWithSpace(LakeSize.SMALL)
                .orElseGet(() -> createLake(LakeSize.SMALL, true, resolveWind(null), null, WeatherSettingsDto.DEFAULT,
                    Season.SUMMER));
            joinLake(boatId, lake);
            return lake.getLakeId();
        }
    }

    /** Move a boat onto a specific existing lake chosen from the browser. */
    public String joinExistingLake(String boatId, String lakeId) {
        synchronized (lock) {
            String currentId = boatToLake.get(boatId);
            if (lakeId == null || lakeId.equals(currentId)) {
                return currentId;
            }
            LakeWorld lake = worlds.get(lakeId);
            if (lake == null || lake.humanCount() >= lake.getCapacity()) {
                return currentId; // gone or full: stay put
            }
            leaveCurrentLake(boatId);
            joinLake(boatId, lake);
            return lake.getLakeId();
        }
    }

    /**
     * Create a brand-new lake of the given size and move the boat onto it. The
     * map is generated before taking the engine lock (a GIGA map takes a good
     * fraction of a second; joins, leaves and new connections must not wait for
     * it), and at most one map is generated at a time, so lake creation never
     * takes more than one core from the tick thread.
     */
    public String createAndJoinLake(String boatId, LakeSize size, boolean bots, Double windDirection, String name,
                                    WeatherSettingsDto weather) {
        return createAndJoinLake(boatId, size, bots, windDirection, name, weather, Season.SUMMER);
    }

    /** {@link #createAndJoinLake} in the given season (null = summer). */
    public String createAndJoinLake(String boatId, LakeSize size, boolean bots, Double windDirection, String name,
                                    WeatherSettingsDto weather, Season season) {
        boolean wasOnALake = boatToLake.containsKey(boatId);
        LakeWorld lake;
        synchronized (generationLock) {
            lake = newLake(size, bots, resolveWind(windDirection), name, WeatherSettingsDto.normalize(weather),
                Season.orSummer(season));
        }
        synchronized (lock) {
            if (wasOnALake && !boatToLake.containsKey(boatId)) {
                return null; // removed (left for good) while the map was being built
            }
            worlds.put(lake.getLakeId(), lake);
            leaveCurrentLake(boatId);
            joinLake(boatId, lake);
            return lake.getLakeId();
        }
    }

    public void removeBoat(String boatId) {
        synchronized (lock) {
            leaveCurrentLake(boatId);
            boatNames.remove(boatId);
            boatVessels.remove(boatId);
            iceVessels.remove(boatId);
        }
    }

    public void updateControls(ControlInput input) {
        LakeWorld world = worldOf(input.boatId());
        if (world != null) {
            world.updateControls(input);
        }
    }

    /**
     * Remembers the player's choice for its season (open water or ice) and
     * launches it on the current lake. A craft of the other season is only
     * remembered - unless the player has not picked one for this lake's season
     * yet: then they take out its counterpart (a returning client re-sends its
     * summer choice and must not swap the iceboat it picked on the ice).
     */
    public void chooseVessel(String boatId, com.sailboats.simulation.model.VesselClass vessel) {
        chooseVessel(boatId, vessel, LakeWorld.Launch.DEFAULT);
    }

    /** The same, launched where the player is ({@code HERE}) or from the harbour ({@code HARBOUR}). */
    public void chooseVessel(String boatId, com.sailboats.simulation.model.VesselClass vessel, LakeWorld.Launch launch) {
        if (vessel == null) {
            return;
        }
        (vessel.ice() ? iceVessels : boatVessels).put(boatId, vessel);
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            boolean frozen = world.getSeason().frozen();
            if (vessel.ice() == frozen || !(frozen ? iceVessels : boatVessels).containsKey(boatId)) {
                world.chooseVessel(boatId, vessel, launch);
            }
        }
    }

    public void fire(String boatId, String side, double power) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.fire(boatId, side, power);
        }
    }

    /** Drop a mark at (x, y), or at the boat when both are null. */
    public void placeMark(String boatId, boolean shared, Double x, Double y) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.placeMark(boatId, shared, x, y);
        }
    }

    public void removeMark(String boatId, String markId) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.removeMark(boatId, markId);
        }
    }

    public void clearMarks(String boatId, boolean shared) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.clearMarks(boatId, shared);
        }
    }

    // ---- Crew (see Crew): orders go to the player's lake, answered next tick ----

    /** Ask to come aboard {@code captainId}'s boat. */
    public void requestBoarding(String boatId, String captainId) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.crew().request(boatId, captainId);
        }
    }

    /** The captain's answer to {@code requesterId}. */
    public void answerBoarding(String boatId, String requesterId, boolean accept) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.crew().answer(boatId, requesterId, accept);
        }
    }

    /** Withdraw the player's own request. */
    public void cancelBoarding(String boatId) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.crew().cancel(boatId);
        }
    }

    /** A crew member gets off (their own boat goes back alongside). */
    public void disembark(String boatId) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.crew().disembark(boatId);
        }
    }

    /** The captain puts a crew member off. */
    public void putOffCrew(String boatId, String crewId) {
        LakeWorld world = worldOf(boatId);
        if (world != null) {
            world.crew().putOff(boatId, crewId);
        }
    }

    /** What the player sees of boarding as of the last tick, or null (call on the tick thread: listeners). */
    public CrewView crewViewOf(String boatId) {
        LakeWorld world = worldOf(boatId);
        return world == null ? null : world.crew().viewOf(boatId);
    }

    /** True if this boat is already on a lake (used to resume a reconnecting player). */
    public boolean isAssigned(String boatId) {
        return boatToLake.containsKey(boatId);
    }

    /** The lake id a boat currently belongs to, or null. */
    public String lakeOf(String boatId) {
        return boatToLake.get(boatId);
    }

    public List<LakeSummary> listLakeSummaries() {
        List<LakeSummary> out = new ArrayList<>(worlds.size());
        for (LakeWorld lake : worlds.values()) {
            out.add(new LakeSummary(lake.getLakeId(), lake.getLakeName(), lake.getSize().name(),
                lake.humanCount(), lake.getCapacity(), lake.isBotsEnabled(), lake.getWeatherSettings(),
                lake.getSeason()));
        }
        out.sort(Comparator.comparing(LakeSummary::name).thenComparing(LakeSummary::id));
        return out;
    }

    /** Direct access for tests in this package. */
    LakeWorld worldForTest(String lakeId) {
        return worlds.get(lakeId);
    }

    private LakeWorld worldOf(String boatId) {
        String lakeId = boatToLake.get(boatId);
        return lakeId == null ? null : worlds.get(lakeId);
    }

    // Use the requested wind (normalised to 0..360) or a random direction.
    private static double resolveWind(Double requested) {
        if (requested == null || !Double.isFinite(requested)) {
            return ThreadLocalRandom.current().nextDouble() * 360.0;
        }
        double normalized = requested % 360.0;
        return normalized < 0 ? normalized + 360.0 : normalized;
    }

    // Trim to a safe, bounded display name; fall back to a default when blank.
    static String sanitizeName(String raw) {
        if (raw == null) {
            return DEFAULT_BOAT_NAME;
        }
        String cleaned = raw.replaceAll("\\p{Cntrl}", "").trim();
        if (cleaned.isEmpty()) {
            return DEFAULT_BOAT_NAME;
        }
        return cleaned.length() > 20 ? cleaned.substring(0, 20) : cleaned;
    }

    // ---- Lake lifecycle (callers hold `lock`) ---------------------------------

    // The fullest summer lake of the given size that still has a free slot (a
    // newcomer starts on open water; frozen lakes are joined from the browser).
    private Optional<LakeWorld> findLakeWithSpace(LakeSize size) {
        LakeWorld best = null;
        int bestHumans = -1;
        for (LakeWorld lake : worlds.values()) {
            if (lake.getSize() != size || lake.getSeason() != Season.SUMMER) {
                continue;
            }
            int humans = lake.humanCount();
            if (humans < lake.getCapacity() && humans > bestHumans) {
                best = lake;
                bestHumans = humans;
            }
        }
        return Optional.ofNullable(best);
    }

    private LakeWorld createLake(LakeSize size, boolean bots, double windDirection, String name,
                                 WeatherSettingsDto weather, Season season) {
        LakeWorld world = newLake(size, bots, windDirection, name, weather, season);
        worlds.put(world.getLakeId(), world);
        return world;
    }

    // Builds a lake (generates its map) without registering it; needs no lock.
    private static LakeWorld newLake(LakeSize size, boolean bots, double windDirection, String name,
                                     WeatherSettingsDto weather, Season season) {
        String id = UUID.randomUUID().toString();
        // Seeds stay below 2^53 so they survive the round trip through JSON numbers.
        long seed = ThreadLocalRandom.current().nextLong() & 0x1FFFFFFFFFFFFFL;
        return new LakeWorld(id, lakeName(name, size), size, seed, windDirection, bots, weather,
            System.currentTimeMillis(), season);
    }

    // The player's chosen lake name (sanitised), or a sensible default per size.
    private static String lakeName(String raw, LakeSize size) {
        if (raw != null) {
            String cleaned = raw.replaceAll("\\p{Cntrl}", "").trim();
            if (!cleaned.isEmpty()) {
                return cleaned.length() > 30 ? cleaned.substring(0, 30) : cleaned;
            }
        }
        return switch (size) {
            case SMALL -> "Mały akwen";
            case MEDIUM -> "Średni akwen";
            case LARGE -> "Duży akwen";
            case MEGA -> "Mega akwen";
            case GIGA -> "Giga akwen";
        };
    }

    private void joinLake(String boatId, LakeWorld lake) {
        lake.addBoat(boatId, boatNames.getOrDefault(boatId, DEFAULT_BOAT_NAME), preferredVessel(boatId, lake.getSeason()));
        boatToLake.put(boatId, lake.getLakeId());
    }

    /** The player's choice for this season, else the counterpart of their other one (the yacht by default). */
    private VesselClass preferredVessel(String boatId, Season season) {
        boolean frozen = season.frozen();
        VesselClass own = (frozen ? iceVessels : boatVessels).get(boatId);
        if (own == null) {
            own = (frozen ? boatVessels : iceVessels).get(boatId);
        }
        return (own == null ? VesselClass.SLOOP : own).forSeason(season);
    }

    private void leaveCurrentLake(String boatId) {
        String lakeId = boatToLake.remove(boatId);
        if (lakeId == null) {
            return;
        }
        LakeWorld world = worlds.get(lakeId);
        if (world == null) {
            return;
        }
        world.removeBoat(boatId);
        if (!world.hasHumans()) {
            // Last human out: drop the world (and its bots) so it leaves the browser.
            worlds.remove(lakeId);
        }
    }
}
