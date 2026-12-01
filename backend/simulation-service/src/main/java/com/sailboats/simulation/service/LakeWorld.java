package com.sailboats.simulation.service;

import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.BuoyDto;
import com.sailboats.common.dto.ForecastDto;
import com.sailboats.common.dto.IslandDto;
import com.sailboats.common.dto.LakeWeatherDto;
import com.sailboats.common.dto.LakeWeatherRequest;
import com.sailboats.common.dto.LightningDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.ProjectileDto;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WorldMapDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.Projectile;
import com.sailboats.simulation.weather.LocalWeather;
import com.sailboats.simulation.weather.LocalWeather.WindSample;
import com.sailboats.simulation.world.TerrainGrid;
import com.sailboats.simulation.world.WorldMap;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicLong;

/**
 * One isolated simulation world: a single lake (akwen) with its own boats,
 * islands, health buoys and projectiles. The physics here used to live in
 * {@code SimulationEngine}; that class is now a manager that owns many of these
 * worlds and ticks them all.
 *
 * <p>The island layout is generated deterministically from the lake's seed, so
 * the same seed always rebuilds to the same geography.
 *
 * <p>Threading: all boat state is mutated only on the simulation tick thread.
 * Player input arriving on WebSocket threads ({@link #updateControls},
 * {@link #fire}) is queued and applied at the start of the next tick; joining and
 * leaving go through thread-safe maps.
 */
public class LakeWorld {

    private final double worldWidth;
    private final double worldHeight;
    private final boolean botsEnabled;
    private static final double DELTA_SECONDS = 0.05;
    private static final double COLLISION_DISTANCE = 1.5;
    private static final double BASE_DRIFT = 0.05;
    private static final double MAX_SPEED = 2.4;

    private static final double KNOTS_PER_UNIT = 4.0;
    private static final double SPEED_RESPONSE = 0.05;

    private static final double MAX_RUDDER_DEG = 60.0;
    private static final double TURN_GAIN = 70.0;
    private static final double TURN_SPEED_REF = 0.8;
    private static final double RUDDER_DRAG = 0.018;

    private static final double FALL_OFF_TORQUE = 55.0;
    private static final double FALL_OFF_DRIVE_REF = 0.12;
    private static final double FALL_OFF_SPEED_REF = 0.45;

    private static final double ANCHOR_TURN_RATE = 60.0;

    // Heel & capsize: the lateral component of the rig force leans the boat to
    // leeward; a big enough gust on a beam reach with full sail knocks it flat.
    private static final double HEEL_GAIN = 27.0; // deg per unit of heeling pressure
    private static final double MAX_HEEL_DEG = 55.0;
    private static final double HEEL_RESPONSE = 0.10; // how fast heel eases toward target
    private static final double CAPSIZE_HEEL_DEG = 50.0; // beyond this the boat capsizes
    private static final double CAPSIZE_LIE_DEG = 85.0; // heel angle while lying capsized
    private static final long CAPSIZE_RECOVER_MS = 4000; // time flat before it rights
    private static final double CAPSIZE_HEALTH_PENALTY = 8.0; // hull damage from a knockdown

    // Dynamic wind: a global gust factor that breathes over time with occasional
    // squalls, plus terrain effects read from the signed distance field:
    // wind is blocked over land, slowed in the lee of land (taller land casts a
    // longer shadow) and funnelled (venturi) through gaps with land on both sides.
    // Bots reef to keep heel below this, so a gale does not capsize them all.
    private static final double BOT_MAX_HEEL_DEG = 32.0;
    // Waves slow boats down (fraction of speed lost per metre of wave height).
    private static final double WAVE_DRAG_PER_METRE = 0.05;
    // Lightning: radius around a strike that damages boats, and the damage.
    private static final double LIGHTNING_RADIUS = 1.2;
    private static final double LIGHTNING_DAMAGE = 20.0;
    private static final long FORECAST_RESEND_MS = 5000;
    // Harbours: anchoring this close to a quay repairs the hull; boats respawn there.
    private static final double HARBOUR_RADIUS = 2.5;
    private static final double REPAIR_PER_SECOND = 4.0;
    private static final double VENTURI_RANGE = 6.0;
    private static final double VENTURI_MAX = 0.6;
    private static final double SHADOW_LENGTH = 9.0;
    private static final int SHADOW_SAMPLES = 9;
    private static final double SHADOW_STRENGTH = 0.6;
    private static final double WIND_BLOCK_FACTOR = 0.12;

    private static final double BOAT_HIT_RADIUS = 0.7;
    private static final double COLLISION_DAMAGE_SCALE = 22.0;
    private static final double COLLISION_CLOSING_THRESHOLD = 0.25;
    private static final long FIRE_COOLDOWN_MS = 2000;
    private static final double PROJECTILE_SPEED = 9.0;
    private static final double PROJECTILE_TTL = 1.1;
    private static final double PROJECTILE_DAMAGE = 16.0;
    private static final long RESPAWN_MS = 5000;

    // AI bots: each lake is topped up so that roughly half the boats are bots
    // ("50% graczy stanowia boty"). They wander the lake and hunt human players.
    private static final int BOT_MAX = 5;
    // How close a human must get before a bot notices and starts hunting it; a
    // player beyond this range is simply not spotted yet, so bots patrol/wander
    // instead of tracking someone clear across the lake.
    private static final double BOT_SIGHT_RANGE = 11.0;
    private static final double BOT_FIRE_RANGE = 5.0;
    private static final double BOT_NOGO_DEG = 42.0;
    // How far ahead a bot looks for hazards, how close it keeps to landmasses and
    // how wide a buffer it leaves around the lake edge before bearing away. These
    // are deliberately generous so bots peel off well before grazing a shore.
    private static final double BOT_AVOID_LOOKAHEAD = 6.0;
    private static final double BOT_ISLAND_CLEARANCE = 1.6;
    private static final double BOT_EDGE_MARGIN = 5.0;
    // How hard the repulsion field overrides the desired heading near an island
    // or the lake edge - higher makes bots swerve away earlier and more sharply.
    private static final double BOT_ISLAND_PUSH_SCALE = 2.6;
    private static final double BOT_EDGE_PUSH_SCALE = 2.2;
    // Below this speed while pointing into the wind a bot is "in irons" and must
    // luff its sheets to let the bow blow off the wind before it can sail again.
    private static final double BOT_IRONS_SPEED = 0.3;
    // While recovering, bear away to roughly this many degrees off the wind (a
    // broad reach) to rebuild speed, luffing until the bow is this far off the
    // wind, and stay in recovery until properly powered up past this speed.
    private static final double BOT_RECOVER_REACH_DEG = 100.0;
    private static final double BOT_RECOVER_DRIVE_DEG = 50.0;
    private static final double BOT_RECOVER_EXIT_SPEED = 0.8;
    // When beating, commit to a tack and only switch once the desired heading is
    // well onto the other side of the wind, so bots stop flip-flopping head-up.
    private static final double BOT_TACK_HYSTERESIS_DEG = 25.0;
    private static final String[] BOT_NAMES = {
        "Korsarz", "Pirat Rudy", "Czarny Jack", "Kapitan Hak", "Morski Wilk",
        "Rekin", "Sztorm", "Kraken", "Barakuda", "Mewa"
    };

    private static final double TWO_PI = Math.PI * 2;

    // Health pickups: green buoys that patch part of the hull when reached.
    private static final int BUOY_MAX = 3;
    private static final long BUOY_SPAWN_MS = 15000;
    private static final double BUOY_PICKUP_RADIUS = 0.75;
    private static final double BUOY_HEAL = 30.0;

    // Land: running aground pushes the boat back out and grinds the hull.
    private static final double SHORE_MARGIN = 0.35;
    private static final double GROUND_DAMAGE = 6.0;
    private static final long GROUND_INTERVAL_MS = 900;
    // Spawns and pickups keep this much open water around them.
    private static final double SPAWN_CLEARANCE = 1.0;
    // Bots on patrol follow the marked waterways between harbours this often.
    private static final double BOT_ROUTE_CHANCE = 0.6;
    private static final double BOT_ROUTE_REACHED = 1.6;

    private final String lakeId;
    private final String lakeName;
    private final LakeSize size;
    private final int capacity;

    private final Map<String, BoatState> boats = new ConcurrentHashMap<>();

    // Per-bot AI memory (waypoints / repath timers), keyed by bot boat id.
    private final Map<String, BotBrain> botBrains = new ConcurrentHashMap<>();
    private final AtomicLong botSeq = new AtomicLong();

    private final List<Projectile> projectiles = new ArrayList<>();
    private final AtomicLong projectileSeq = new AtomicLong();

    // Player input from WebSocket threads, applied on the tick thread. Controls
    // are "latest wins" per boat; fire orders queue up in arrival order.
    private final Map<String, ControlInput> pendingControls = new ConcurrentHashMap<>();
    private final Queue<FireOrder> pendingFire = new ConcurrentLinkedQueue<>();

    private record FireOrder(String boatId, String side, double power) {
    }

    private final WorldMap map;
    private final TerrainGrid terrain;
    private final List<IslandDto> islandDtos;
    private final WorldMapDto mapDto;
    private final List<double[]> docks;
    private List<BuoyDto> buoys = new ArrayList<>();
    private final AtomicLong buoySeq = new AtomicLong();
    private long lastBuoySpawnAt;

    // Prevailing wind chosen at creation; the weather swings around it.
    private final double windDirection;
    private final long seed;
    private final long createdAtMs;
    private final WeatherSettingsDto weatherSettings;
    private final LocalWeather weather;
    // Weather relay to clients: only new states / forecasts / strikes are sent.
    private long lastWeatherSent = Long.MIN_VALUE;
    private double lastForecastIssued = Double.NaN;
    private long lastForecastSentAt;
    private List<LightningDto> strikesThisTick = List.of();

    public LakeWorld(String lakeId, String lakeName, LakeSize size, long seed,
                     double windDirection, boolean botsEnabled) {
        this(lakeId, lakeName, size, seed, windDirection, botsEnabled, WeatherSettingsDto.DEFAULT,
            System.currentTimeMillis());
    }

    public LakeWorld(String lakeId, String lakeName, LakeSize size, long seed, double windDirection,
                     boolean botsEnabled, WeatherSettingsDto weatherSettings, long createdAtMs) {
        this.lakeId = lakeId;
        this.lakeName = lakeName;
        this.size = size;
        this.capacity = size.getCapacity();
        this.worldWidth = size.getWorldWidth();
        this.worldHeight = size.getWorldHeight();
        this.windDirection = windDirection;
        this.botsEnabled = botsEnabled;
        this.map = WorldMap.generate(seed, size);
        this.terrain = map.terrain();
        this.islandDtos = map.islands();
        this.mapDto = map.dto();
        this.docks = map.docks();
        this.seed = seed;
        this.createdAtMs = createdAtMs;
        this.weatherSettings = WeatherSettingsDto.normalize(weatherSettings);
        this.weather = new LocalWeather(windDirection, worldWidth);
        // Spawn the first buoy on the first tick, then one every BUOY_SPAWN_MS.
        this.lastBuoySpawnAt = System.currentTimeMillis() - BUOY_SPAWN_MS;
    }

    public String getLakeId() {
        return lakeId;
    }

    public String getLakeName() {
        return lakeName;
    }

    public LakeSize getSize() {
        return size;
    }

    public int getCapacity() {
        return capacity;
    }

    public WeatherSettingsDto getWeatherSettings() {
        return weatherSettings;
    }

    /** Lease of this lake's weather at weather-service (renewed every poll). */
    public LakeWeatherRequest weatherRequest() {
        return new LakeWeatherRequest(lakeId, seed, worldWidth, worldHeight, windDirection, createdAtMs,
            weatherSettings);
    }

    public boolean isBotsEnabled() {
        return botsEnabled;
    }

    /** Number of human (non-bot) boats currently on this lake. */
    public int humanCount() {
        int n = 0;
        for (BoatState boat : boats.values()) {
            if (!boat.isBot()) {
                n++;
            }
        }
        return n;
    }

    /** True while at least one human is still on the lake (bots don't keep it alive). */
    public boolean hasHumans() {
        return humanCount() > 0;
    }

    public void addBoat(String boatId, String name) {
        boats.computeIfAbsent(boatId, id -> {
            BoatState boat = new BoatState();
            boat.setBoatId(id);
            boat.setName(name);
            double[] spot = randomFreePosition();
            boat.setX(spot[0]);
            boat.setY(spot[1]);
            boat.setHeading(ThreadLocalRandom.current().nextDouble() * 360.0);
            boat.setSpeed(0);
            boat.setRudder(0);
            boat.setSailTrim(0);
            boat.setAnchored(true);
            boat.setHealth(100);
            boat.setSunk(false);
            return boat;
        });
    }

    /** Direct access for tests in this package. */
    BoatState boatForTest(String boatId) {
        return boats.get(boatId);
    }

    List<double[]> docksForTest() {
        return docks;
    }

    public void removeBoat(String boatId) {
        boats.remove(boatId);
        pendingControls.remove(boatId);
    }

    /** Queue the latest helm input for a boat (applied on the next tick). */
    public void updateControls(ControlInput input) {
        if (boats.containsKey(input.boatId())) {
            pendingControls.put(input.boatId(), input);
        }
    }

    /** Queue a broadside (applied on the next tick, subject to the cooldown). */
    public void fire(String boatId, String side, double power) {
        if (side != null && boats.containsKey(boatId)) {
            pendingFire.add(new FireOrder(boatId, side, power));
        }
    }

    private void applyPendingInput() {
        Iterator<Map.Entry<String, ControlInput>> it = pendingControls.entrySet().iterator();
        while (it.hasNext()) {
            ControlInput input = it.next().getValue();
            it.remove();
            BoatState boat = boats.get(input.boatId());
            if (boat == null || boat.isSunk()) {
                continue;
            }
            boat.setRudder(clampFinite(input.rudder(), -1, 1));
            boat.setSailTrim(clampFinite(input.sailTrim(), 0, 1));
            boat.setHeelLoad(clampFinite(input.heelLoad(), 0, 1));
            boat.setAnchored(input.anchored());
        }
        FireOrder order;
        while ((order = pendingFire.poll()) != null) {
            fireNow(order.boatId(), order.side(), order.power());
        }
    }

    private static double clampFinite(double value, double min, double max) {
        if (!Double.isFinite(value)) {
            return min;
        }
        return Math.max(min, Math.min(max, value));
    }

    // Must run on the tick thread (player orders are drained in applyPendingInput).
    private void fireNow(String boatId, String side, double power) {
        BoatState boat = boats.get(boatId);
        if (boat == null || boat.isSunk() || side == null) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - boat.getLastFireAt() < FIRE_COOLDOWN_MS) {
            return;
        }
        boat.setLastFireAt(now);

        double p = clampFinite(power, 0, 1);
        double speed = PROJECTILE_SPEED * (0.45 + 0.55 * p);
        double ttl = PROJECTILE_TTL * (0.5 + 0.5 * p);

        double headingRad = Math.toRadians(boat.getHeading());
        double fx = Math.cos(headingRad);
        double fy = Math.sin(headingRad);
        double sx = -fy;
        double sy = fx;
        double bx = boat.getX();
        double by = boat.getY();

        switch (side) {
            case "starboard" -> {
                spawn(boat, bx + fx * 0.3 + sx * 0.5, by + fy * 0.3 + sy * 0.5, sx, sy, speed, ttl);
                spawn(boat, bx - fx * 0.3 + sx * 0.5, by - fy * 0.3 + sy * 0.5, sx, sy, speed, ttl);
            }
            case "port" -> {
                spawn(boat, bx + fx * 0.3 - sx * 0.5, by + fy * 0.3 - sy * 0.5, -sx, -sy, speed, ttl);
                spawn(boat, bx - fx * 0.3 - sx * 0.5, by - fy * 0.3 - sy * 0.5, -sx, -sy, speed, ttl);
            }
            default -> {
            }
        }
    }

    private void spawn(BoatState owner, double x, double y, double dirX, double dirY, double speed, double ttl) {
        String id = owner.getBoatId() + "-" + projectileSeq.incrementAndGet();
        projectiles.add(new Projectile(id, owner.getBoatId(), x, y, dirX * speed, dirY * speed, ttl));
    }

    /** Advance the world one tick and return a snapshot (without lakeTotal, set by the manager). */
    public SimulationSnapshotDto tick(long now) {
        return tick(now, null);
    }

    /**
     * Advance the world one tick using the latest weather from weather-service
     * (null = fair-weather fallback) and return a snapshot.
     */
    public SimulationSnapshotDto tick(long now, LakeWeatherDto latestWeather) {
        applyPendingInput();
        maintainBots(now);
        strikesThisTick = weather.beginTick(now, latestWeather);
        applyLightning(now);
        double waveDrag = 1.0 - WAVE_DRAG_PER_METRE * Math.min(3.0, weather.waveHeight());
        for (BoatState boat : boats.values()) {
            if (boat.isSunk()) {
                boat.setSpeed(0);
                boat.setHeel(boat.getHeel() * 0.85);
                if (now - boat.getSunkAt() >= RESPAWN_MS) {
                    respawn(boat);
                }
                continue;
            }

            // True wind at the boat: weather (gusts, storm outflow) x terrain shelter.
            WindSample wind = weather.windAt(boat.getX(), boat.getY());
            double localDir = wind.dirDeg();
            double localKnots = wind.knots() * windFieldFactor(boat.getX(), boat.getY(), localDir);
            boat.setWindDir(localDir);
            boat.setWindKnots(localKnots);
            double windRad = Math.toRadians(localDir);
            double windFrom = localDir + 180.0;

            // Capsized (knocked down): the boat lies flat, dead in the water, and
            // slowly drifts to leeward until it rights itself after the recovery
            // window. No helm, sail drive or bot AI runs while capsized.
            if (boat.isCapsized()) {
                boat.setSpeed(boat.getSpeed() * 0.9);
                boat.setX(clampAxis(boat.getX() + Math.cos(windRad) * BASE_DRIFT * DELTA_SECONDS, worldWidth));
                boat.setY(clampAxis(boat.getY() + Math.sin(windRad) * BASE_DRIFT * DELTA_SECONDS, worldHeight));
                double lieSign = boat.getHeel() >= 0 ? 1.0 : -1.0;
                double lie = lieSign * CAPSIZE_LIE_DEG;
                boat.setHeel(boat.getHeel() + (lie - boat.getHeel()) * 0.2);
                if (now - boat.getCapsizedAt() >= CAPSIZE_RECOVER_MS) {
                    // Righted: sails spilled, dead in the water, and took on some water.
                    boat.setCapsized(false);
                    boat.setHeel(boat.getHeel() * 0.3);
                    boat.setSpeed(0);
                    boat.setSailTrim(0);
                    boat.setHealth(Math.max(1.0, boat.getHealth() - CAPSIZE_HEALTH_PENALTY));
                }
                continue;
            }

            if (boat.isBot()) {
                // AI helm: steer, trim and fire before the shared physics runs.
                botThink(boat, now, localDir, localKnots / KNOTS_PER_UNIT);
            }

            if (boat.isAnchored()) {
                double delta = signedDelta(windFrom, boat.getHeading());
                double turnRate = ANCHOR_TURN_RATE * Math.signum(delta) * Math.min(1.0, Math.abs(delta) / 30.0);
                boat.setHeading(normalizeHeading(boat.getHeading() + turnRate * DELTA_SECONDS));
                boat.setSpeed(0);
                boat.setHeel(boat.getHeel() * 0.85);
                continue;
            }

            double windUnits = localKnots / KNOTS_PER_UNIT;
            double beta = Math.abs(signedDelta(windFrom, boat.getHeading()));

            double targetSpeed = windUnits * speedPolar(beta) * boat.getSailTrim() * waveDrag;

            double nextSpeed = boat.getSpeed() + (targetSpeed - boat.getSpeed()) * SPEED_RESPONSE;
            nextSpeed = Math.max(0, Math.min(MAX_SPEED, nextSpeed));

            double rudderRad = Math.toRadians(boat.getRudder() * MAX_RUDDER_DEG);
            double flow = Math.min(1.0, nextSpeed / TURN_SPEED_REF);
            double turn = TURN_GAIN * Math.sin(2 * rudderRad) * flow;
            double nextHeading = normalizeHeading(boat.getHeading() + turn * DELTA_SECONDS);

            double rudderBrake = 1.0 - RUDDER_DRAG * Math.abs(Math.sin(rudderRad)) * flow;
            nextSpeed *= Math.max(0.5, rudderBrake);

            double idle = 1.0 - Math.min(1.0, boat.getSailTrim() / FALL_OFF_DRIVE_REF);
            double slow = 1.0 - Math.min(1.0, nextSpeed / FALL_OFF_SPEED_REF);
            double blow = idle * slow;
            if (blow > 0.001) {
                double offIrons = signedDelta(nextHeading, windFrom);
                double sideSign;
                if (Math.abs(boat.getRudder()) > 0.05) {
                    sideSign = Math.signum(boat.getRudder());
                } else if (Math.abs(offIrons) > 0.5) {
                    sideSign = Math.signum(offIrons);
                } else {
                    sideSign = 1.0;
                }
                double closeness = Math.max(0.0, Math.cos(Math.toRadians(offIrons)));
                double push = FALL_OFF_TORQUE * blow * closeness;
                nextHeading = normalizeHeading(nextHeading + sideSign * push * DELTA_SECONDS);
            }

            double headingRad = Math.toRadians(nextHeading);
            double nextX = boat.getX() + Math.cos(headingRad) * nextSpeed * DELTA_SECONDS;
            double nextY = boat.getY() + Math.sin(headingRad) * nextSpeed * DELTA_SECONDS;

            double driftFactor = BASE_DRIFT * (1.0 + 2.5 * blow);
            nextX += Math.cos(windRad) * driftFactor * DELTA_SECONDS;
            nextY += Math.sin(windRad) * driftFactor * DELTA_SECONDS;

            if (nextX < 0) {
                nextX = 0;
                nextSpeed *= 0.4;
            } else if (nextX > worldWidth) {
                nextX = worldWidth;
                nextSpeed *= 0.4;
            }
            if (nextY < 0) {
                nextY = 0;
                nextSpeed *= 0.4;
            } else if (nextY > worldHeight) {
                nextY = worldHeight;
                nextSpeed *= 0.4;
            }

            boat.setHeading(nextHeading);
            boat.setSpeed(nextSpeed);
            boat.setX(nextX);
            boat.setY(nextY);

            // Heel: the lateral (heeling) component of the rig force leans the
            // boat to leeward. Driven by how hard the sails are sheeted (heelLoad)
            // rather than the forward drive, so hauling the sheets in on a beam
            // reach heels the boat hard and can knock it down. Bots use sailTrim.
            double relRad = Math.toRadians(signedDelta(windFrom, nextHeading));
            double lateral = Math.sin(relRad);
            double sailLoad = boat.isBot() ? boat.getSailTrim() : boat.getHeelLoad();
            double heelPressure = windUnits * sailLoad * Math.abs(lateral);
            double heelTarget = -Math.signum(lateral) * Math.min(MAX_HEEL_DEG, HEEL_GAIN * heelPressure);
            double newHeel = boat.getHeel() + (heelTarget - boat.getHeel()) * HEEL_RESPONSE;
            boat.setHeel(newHeel);
            if (Math.abs(newHeel) >= CAPSIZE_HEEL_DEG) {
                // Knocked down: laid flat, sails spilled, dead in the water.
                boat.setCapsized(true);
                boat.setCapsizedAt(now);
                boat.setSpeed(0);
                boat.setSailTrim(0);
            }
        }

        repairInHarbours();
        detectCollisions(now);
        resolveGrounding(now);
        handleBuoys(now);
        updateProjectiles(now);
        return buildSnapshot(now);
    }

    private void respawn(BoatState boat) {
        double[] spot = harbourSpawn();
        boat.setX(spot[0]);
        boat.setY(spot[1]);
        boat.setHeading(ThreadLocalRandom.current().nextDouble() * 360.0);
        boat.setSpeed(0);
        boat.setRudder(0);
        boat.setSailTrim(0);
        boat.setAnchored(true);
        boat.setHealth(100);
        boat.setSunk(false);
        boat.setHeel(0);
        boat.setCapsized(false);
        // Fresh life starts peaceful: bots ignore the player again until struck.
        boat.setProvoked(false);
    }

    private void detectCollisions(long now) {
        var entries = new ArrayList<>(boats.values());
        for (int i = 0; i < entries.size(); i++) {
            for (int j = i + 1; j < entries.size(); j++) {
                BoatState a = entries.get(i);
                BoatState b = entries.get(j);
                if (a.isSunk() || b.isSunk()) {
                    continue;
                }
                double dx = b.getX() - a.getX();
                double dy = b.getY() - a.getY();
                double distance = Math.sqrt(dx * dx + dy * dy);
                if (distance >= COLLISION_DISTANCE) {
                    continue;
                }

                double nx;
                double ny;
                if (distance < 1e-4) {
                    nx = 1;
                    ny = 0;
                } else {
                    nx = dx / distance;
                    ny = dy / distance;
                }

                double overlap = COLLISION_DISTANCE - distance;
                double push = overlap / 2.0 + 0.01; // fully separate, small bias so they don't stick
                a.setX(a.getX() - nx * push);
                a.setY(a.getY() - ny * push);
                b.setX(b.getX() + nx * push);
                b.setY(b.getY() + ny * push);

                double afx = Math.cos(Math.toRadians(a.getHeading()));
                double afy = Math.sin(Math.toRadians(a.getHeading()));
                double bfx = Math.cos(Math.toRadians(b.getHeading()));
                double bfy = Math.sin(Math.toRadians(b.getHeading()));
                double avx = afx * a.getSpeed();
                double avy = afy * a.getSpeed();
                double bvx = bfx * b.getSpeed();
                double bvy = bfy * b.getSpeed();
                double closing = (avx - bvx) * nx + (avy - bvy) * ny;

                // Solid hulls: cancel the part of each boat's forward motion that
                // drives it into the other (n points from a to b), so the boats
                // stop against each other instead of sailing through like sponges.
                double aInto = afx * nx + afy * ny; // a's bow aimed toward b
                if (aInto > 0) {
                    a.setSpeed(a.getSpeed() * Math.max(0.0, 1.0 - aInto));
                }
                double bInto = -(bfx * nx + bfy * ny); // b's bow aimed toward a
                if (bInto > 0) {
                    b.setSpeed(b.getSpeed() * Math.max(0.0, 1.0 - bInto));
                }
                a.setSpeed(a.getSpeed() * 0.85);
                b.setSpeed(b.getSpeed() * 0.85);

                if (closing <= COLLISION_CLOSING_THRESHOLD) {
                    continue;
                }

                double aFactor = hitFactor(a.getHeading(), nx, ny);
                double bFactor = hitFactor(b.getHeading(), -nx, -ny);
                applyDamage(a, COLLISION_DAMAGE_SCALE * closing * aFactor, now, b.getBoatId());
                applyDamage(b, COLLISION_DAMAGE_SCALE * closing * bFactor, now, a.getBoatId());
            }
        }
    }

    private double hitFactor(double heading, double nx, double ny) {
        double fx = Math.cos(Math.toRadians(heading));
        double fy = Math.sin(Math.toRadians(heading));
        double forward = nx * fx + ny * fy;
        return 1.0 - 0.6 * Math.max(0.0, forward);
    }

    private void updateProjectiles(long now) {
        var survivors = new ArrayList<Projectile>();
        for (Projectile p : projectiles) {
            p.x += p.vx * DELTA_SECONDS;
            p.y += p.vy * DELTA_SECONDS;
            p.ttl -= DELTA_SECONDS;
            if (p.ttl <= 0 || p.x < 0 || p.x > worldWidth || p.y < 0 || p.y > worldHeight) {
                continue;
            }
            if (terrain.isLand(p.x, p.y)) {
                continue;
            }
            boolean hit = false;
            for (BoatState boat : boats.values()) {
                if (boat.isSunk() || boat.getBoatId().equals(p.ownerId)) {
                    continue;
                }
                double dx = boat.getX() - p.x;
                double dy = boat.getY() - p.y;
                if (dx * dx + dy * dy < BOAT_HIT_RADIUS * BOAT_HIT_RADIUS) {
                    applyDamage(boat, PROJECTILE_DAMAGE, now, p.ownerId);
                    // A bot actually struck by a human's cannonball becomes hostile
                    // toward players; being shot AT and missed never provokes it.
                    if (boat.isBot()) {
                        BoatState attacker = boats.get(p.ownerId);
                        if (attacker != null && !attacker.isBot()) {
                            boat.setProvoked(true);
                        }
                    }
                    hit = true;
                    break;
                }
            }
            if (!hit) {
                survivors.add(p);
            }
        }
        projectiles.clear();
        projectiles.addAll(survivors);
    }

    private void applyDamage(BoatState boat, double amount, long now, String attackerId) {
        if (boat.isSunk() || amount <= 0) {
            return;
        }
        double next = boat.getHealth() - amount;
        if (next <= 0) {
            boat.setHealth(0);
            boat.setSunk(true);
            boat.setSunkAt(now);
            boat.setSpeed(0);
            boat.setDeaths(boat.getDeaths() + 1);
            // Credit the sink to the attacker (cannon fire or ramming).
            if (attackerId != null && !attackerId.equals(boat.getBoatId())) {
                BoatState killer = boats.get(attackerId);
                if (killer != null) {
                    killer.setKills(killer.getKills() + 1);
                }
            }
        } else {
            boat.setHealth(next);
        }
    }

    private SimulationSnapshotDto buildSnapshot(long now) {
        return SimulationSnapshotDto.builder()
            .serverTime(now)
            .windDirection(round3(weather.baseDirection()))
            .windStrength(round3(weather.headlineKnots()))
            .boats(boats.values().stream().map(boat -> BoatStateDto.builder()
                .boatId(boat.getBoatId())
                .name(boat.getName())
                .x(round3(boat.getX()))
                .y(round3(boat.getY()))
                .heading(round3(boat.getHeading()))
                .speed(round3(boat.getSpeed()))
                .rudder(round3(boat.getRudder()))
                .sailTrim(round3(boat.getSailTrim()))
                .anchored(boat.isAnchored())
                .health(round3(boat.getHealth()))
                .sunk(boat.isSunk())
                .kills(boat.getKills())
                .deaths(boat.getDeaths())
                .bot(boat.isBot())
                .heel(round3(boat.getHeel()))
                .capsized(boat.isCapsized())
                .windDir(Math.round(boat.getWindDir() * 10.0) / 10.0)
                .windKnots(Math.round(boat.getWindKnots() * 10.0) / 10.0)
                .repairing(boat.isRepairing())
                .build()).toList())
            .projectiles(projectiles.stream().map(p -> ProjectileDto.builder()
                .id(p.id)
                .ownerId(p.ownerId)
                .x(round3(p.x))
                .y(round3(p.y))
                .build()).toList())
            .buoys(List.copyOf(buoys))
            .islands(islandDtos)
            .map(mapDto)
            .lakeId(lakeId)
            .lakeName(lakeName)
            .worldWidth(worldWidth)
            .worldHeight(worldHeight)
            .lakeBoats(humanCount())
            .lakeCapacity(capacity)
            .weather(weatherToSend())
            .forecast(forecastToSend(now))
            .lightning(strikesThisTick.isEmpty() ? null : strikesThisTick)
            .build();
    }

    // Three decimals is far below one pixel at any zoom and trims the JSON a lot.
    private static double round3(double value) {
        return Math.round(value * 1000.0) / 1000.0;
    }

    private double normalizeHeading(double heading) {
        double normalized = heading % 360;
        return normalized < 0 ? normalized + 360 : normalized;
    }

    // Clamp a world coordinate to [0, max].
    private double clampAxis(double value, double max) {
        return value < 0 ? 0 : (value > max ? max : value);
    }

    // ---- AI bots ----------------------------------------------------------

    // Keep bot numbers at ~50% of the lake population: one bot per human, capped.
    private void maintainBots(long now) {
        int humans = humanCount();
        int bots = boats.size() - humans;
        if (!botsEnabled || humans == 0) {
            if (bots > 0) {
                removeAllBots();
            }
            return;
        }
        int desired = Math.min(BOT_MAX, humans);
        while (bots < desired) {
            spawnBot();
            bots++;
        }
        while (bots > desired) {
            despawnOneBot();
            bots--;
        }
    }

    private void spawnBot() {
        long seq = botSeq.incrementAndGet();
        String id = "bot-" + lakeId + "-" + seq;
        BoatState boat = new BoatState();
        boat.setBoatId(id);
        boat.setName(BOT_NAMES[(int) (seq % BOT_NAMES.length)]);
        boat.setBot(true);
        double[] spot = randomFreePosition();
        boat.setX(spot[0]);
        boat.setY(spot[1]);
        boat.setHeading(ThreadLocalRandom.current().nextDouble() * 360.0);
        boat.setSpeed(0);
        boat.setRudder(0);
        boat.setSailTrim(0.8);
        boat.setAnchored(false);
        boat.setHealth(100);
        boat.setSunk(false);
        boats.put(id, boat);
        botBrains.put(id, new BotBrain());
    }

    private void despawnOneBot() {
        for (BoatState boat : boats.values()) {
            if (boat.isBot()) {
                boats.remove(boat.getBoatId());
                botBrains.remove(boat.getBoatId());
                return;
            }
        }
    }

    private void removeAllBots() {
        boats.values().removeIf(BoatState::isBot);
        botBrains.clear();
    }

    // One AI step: pick a heading (hunt the nearest human or wander), steer the
    // rudder toward it, keep the sails drawing and loose a broadside when in range.
    private void botThink(BoatState bot, long now, double windDir, double windUnits) {
        bot.setAnchored(false);
        double windFrom = windDir + 180.0;
        BotBrain brain = botBrains.computeIfAbsent(bot.getBoatId(), id -> new BotBrain());

        double signedOff = signedDelta(bot.getHeading(), windFrom);
        double offWind = Math.abs(signedOff);

        // In-irons recovery: when a bot loses way pointing into the wind it can no
        // longer steer, so - exactly like a helmsman - we let the wind blow the bow
        // off and rebuild speed on a reach BEFORE sailing normally again. The state
        // is sticky (commit to one side, power up past BOT_RECOVER_EXIT_SPEED) so
        // the bot does not claw straight back up and stall over and over.
        if (!brain.recovering && bot.getSpeed() < BOT_IRONS_SPEED && offWind < BOT_NOGO_DEG) {
            brain.recovering = true;
            brain.recoverSide = signedOff >= 0 ? 1.0 : -1.0;
        }
        if (brain.recovering) {
            double reach = normalizeHeading(windFrom + brain.recoverSide * BOT_RECOVER_REACH_DEG);
            // Luff while pinned head-to-wind so the fall-off torque turns the bow,
            // then sheet in once it has fallen off far enough to drive.
            bot.setSailTrim(offWind < BOT_RECOVER_DRIVE_DEG ? 0.0 : 0.9);
            double err = signedDelta(reach, bot.getHeading());
            bot.setRudder(Math.max(-1.0, Math.min(1.0, err / 45.0)));
            if (bot.getSpeed() >= BOT_RECOVER_EXIT_SPEED && offWind >= BOT_NOGO_DEG) {
                brain.recovering = false;
            }
            return;
        }

        BoatState candidate = nearestEnemy(bot);
        BoatState target = null;
        double bearing = 0;
        double d = 0;
        if (candidate != null) {
            double dx = candidate.getX() - bot.getX();
            double dy = candidate.getY() - bot.getY();
            d = Math.hypot(dx, dy);
            if (d <= BOT_SIGHT_RANGE) {
                // Only within sight range has the bot actually spotted the player;
                // beyond it, the human might as well not be on the lake yet.
                target = candidate;
                bearing = Math.toDegrees(Math.atan2(dy, dx));
            }
        }
        double targetHeading;
        if (target != null) {
            if (d <= BOT_FIRE_RANGE) {
                // Close: hold the target on the beam to bring a broadside to bear.
                targetHeading = bearing - 90.0;
                botMaybeFire(bot, target, d, now);
            } else {
                // Spotted: chase the player down.
                targetHeading = bearing;
            }
        } else {
            targetHeading = botWanderHeading(bot, now);
        }

        // Try to steer clear of islands ahead and keep off the lake edge; if the
        // path is open this leaves the chosen heading untouched (hold course).
        targetHeading = steerClear(bot, targetHeading);

        // Never steer straight into the no-go zone; bear off to close-hauled.
        targetHeading = avoidIrons(targetHeading, windFrom, brain);

        double err = signedDelta(targetHeading, bot.getHeading());
        bot.setRudder(Math.max(-1.0, Math.min(1.0, err / 45.0)));
        // Autotrim: keep the sheets perfectly set so the bot always sails the full
        // speed polar for its point of sail (the polar already shapes drive by
        // angle, so optimal trim is full draught) - but reef in strong wind so the
        // heel stays below BOT_MAX_HEEL_DEG instead of capsizing.
        double lateral = Math.abs(Math.sin(Math.toRadians(signedDelta(windFrom, bot.getHeading()))));
        double fullHeel = HEEL_GAIN * windUnits * lateral;
        bot.setSailTrim(fullHeel > BOT_MAX_HEEL_DEG ? Math.max(0.25, BOT_MAX_HEEL_DEG / fullHeel) : 1.0);
    }

    private BoatState nearestEnemy(BoatState bot) {
        BoatState best = null;
        double bestD = Double.MAX_VALUE;
        for (BoatState other : boats.values()) {
            if (other == bot || other.isSunk() || other.isBot()) {
                continue; // bots hunt humans, not each other
            }
            double dx = other.getX() - bot.getX();
            double dy = other.getY() - bot.getY();
            double d = dx * dx + dy * dy;
            if (d < bestD) {
                bestD = d;
                best = other;
            }
        }
        return best;
    }

    private double botWanderHeading(BoatState bot, long now) {
        BotBrain brain = botBrains.computeIfAbsent(bot.getBoatId(), id -> new BotBrain());
        if (brain.route != null) {
            double[] wp = brain.route.get(brain.routeIndex);
            if (Math.hypot(wp[0] - bot.getX(), wp[1] - bot.getY()) < BOT_ROUTE_REACHED) {
                brain.routeIndex += brain.routeStep;
                if (brain.routeIndex < 0 || brain.routeIndex >= brain.route.size()) {
                    brain.route = null; // arrived: pick a new plan below
                }
            }
            if (brain.route != null && now < brain.repathAt) {
                double[] next = brain.route.get(brain.routeIndex);
                return Math.toDegrees(Math.atan2(next[1] - bot.getY(), next[0] - bot.getX()));
            }
            brain.route = null;
        }
        double dx = brain.wpX - bot.getX();
        double dy = brain.wpY - bot.getY();
        if (now >= brain.repathAt || dx * dx + dy * dy < 2.0) {
            ThreadLocalRandom rnd = ThreadLocalRandom.current();
            List<List<double[]>> routes = map.routes();
            if (!routes.isEmpty() && rnd.nextDouble() < BOT_ROUTE_CHANCE) {
                // Patrol a marked channel between two harbours, from its nearer end.
                List<double[]> route = routes.get(rnd.nextInt(routes.size()));
                double[] first = route.get(0);
                double[] last = route.get(route.size() - 1);
                boolean forward = Math.hypot(first[0] - bot.getX(), first[1] - bot.getY())
                    <= Math.hypot(last[0] - bot.getX(), last[1] - bot.getY());
                brain.route = route;
                brain.routeStep = forward ? 1 : -1;
                brain.routeIndex = forward ? 0 : route.size() - 1;
                brain.repathAt = now + 90_000;
                double[] wp = route.get(brain.routeIndex);
                return Math.toDegrees(Math.atan2(wp[1] - bot.getY(), wp[0] - bot.getX()));
            }
            double[] spot = randomFreePosition();
            brain.wpX = spot[0];
            brain.wpY = spot[1];
            brain.repathAt = now + 6000 + (long) (rnd.nextDouble() * 6000);
            dx = brain.wpX - bot.getX();
            dy = brain.wpY - bot.getY();
        }
        return Math.toDegrees(Math.atan2(dy, dx));
    }

    private double avoidIrons(double heading, double windFrom, BotBrain brain) {
        double diff = signedDelta(heading, windFrom);
        if (Math.abs(diff) < BOT_NOGO_DEG) {
            // Pick a tack, but commit to it: only switch sides once the desired
            // heading is well onto the other tack, so the bot stops flip-flopping
            // around dead-upwind (which read as a string of failed tacks).
            double side;
            if (brain.tackSide == 0) {
                side = diff >= 0 ? 1.0 : -1.0;
            } else if (diff > BOT_TACK_HYSTERESIS_DEG) {
                side = 1.0;
            } else if (diff < -BOT_TACK_HYSTERESIS_DEG) {
                side = -1.0;
            } else {
                side = brain.tackSide; // hold the current tack
            }
            brain.tackSide = side;
            return normalizeHeading(windFrom + side * BOT_NOGO_DEG);
        }
        return normalizeHeading(heading);
    }

    // Nudge the desired heading away from islands lying ahead and from the lake
    // edge, using a simple repulsion field. When nothing is in the way the result
    // equals the requested heading, so bots otherwise just hold their course.
    private double steerClear(BoatState bot, double desired) {
        double x = bot.getX();
        double y = bot.getY();
        double rad = Math.toRadians(desired);
        double dirX = Math.cos(rad);
        double dirY = Math.sin(rad);
        double vx = dirX;
        double vy = dirY;

        // Edge repulsion: bear back inside before reaching the boundary.
        if (x < BOT_EDGE_MARGIN) {
            vx += (BOT_EDGE_MARGIN - x) / BOT_EDGE_MARGIN * BOT_EDGE_PUSH_SCALE;
        } else if (x > worldWidth - BOT_EDGE_MARGIN) {
            vx -= (x - (worldWidth - BOT_EDGE_MARGIN)) / BOT_EDGE_MARGIN * BOT_EDGE_PUSH_SCALE;
        }
        if (y < BOT_EDGE_MARGIN) {
            vy += (BOT_EDGE_MARGIN - y) / BOT_EDGE_MARGIN * BOT_EDGE_PUSH_SCALE;
        } else if (y > worldHeight - BOT_EDGE_MARGIN) {
            vy -= (y - (worldHeight - BOT_EDGE_MARGIN)) / BOT_EDGE_MARGIN * BOT_EDGE_PUSH_SCALE;
        }

        // Land repulsion: probe the course ahead on the distance field and bear
        // away from any shore closer than the clearance (stronger when nearer).
        double here = terrain.sdfAt(x, y);
        if (here < BOT_ISLAND_CLEARANCE) {
            double[] away = terrain.awayFromLand(x, y);
            double w = (BOT_ISLAND_CLEARANCE - here) / BOT_ISLAND_CLEARANCE;
            vx += away[0] * w * BOT_ISLAND_PUSH_SCALE;
            vy += away[1] * w * BOT_ISLAND_PUSH_SCALE;
        }
        for (int k = 1; k <= 4; k++) {
            double ahead = BOT_AVOID_LOOKAHEAD * k / 4.0;
            double px = x + dirX * ahead;
            double py = y + dirY * ahead;
            double sdf = terrain.sdfAt(px, py);
            if (sdf >= BOT_ISLAND_CLEARANCE) {
                continue;
            }
            double[] away = terrain.awayFromLand(px, py);
            double w = (BOT_ISLAND_CLEARANCE - Math.max(-BOT_ISLAND_CLEARANCE, sdf)) / (2 * BOT_ISLAND_CLEARANCE)
                * (1.0 - (ahead - BOT_AVOID_LOOKAHEAD / 4.0) / BOT_AVOID_LOOKAHEAD);
            vx += away[0] * w * BOT_ISLAND_PUSH_SCALE;
            vy += away[1] * w * BOT_ISLAND_PUSH_SCALE;
        }

        if (vx == 0 && vy == 0) {
            return desired;
        }
        return normalizeHeading(Math.toDegrees(Math.atan2(vy, vx)));
    }

    private void botMaybeFire(BoatState bot, BoatState target, double d, long now) {
        if (d > BOT_FIRE_RANGE || now - bot.getLastFireAt() < FIRE_COOLDOWN_MS) {
            return;
        }
        // Hold fire until THIS bot has actually been hit by a player's cannonball -
        // bots only retaliate once struck, they never open fire first.
        if (!bot.isProvoked()) {
            return;
        }
        double bearing = Math.toDegrees(Math.atan2(target.getY() - bot.getY(), target.getX() - bot.getX()));
        double rel = signedDelta(bearing, bot.getHeading());
        // Only broadside guns remain, so fire whichever side the target is on.
        String side = rel > 0 ? "starboard" : "port";
        fireNow(bot.getBoatId(), side, 0.6 + ThreadLocalRandom.current().nextDouble() * 0.4);
    }

    // Per-bot navigation memory.
    private static final class BotBrain {
        double wpX;
        double wpY;
        long repathAt;
        // Waterway being followed (null = free wandering) and progress along it.
        List<double[]> route;
        int routeIndex;
        int routeStep;
        boolean recovering;
        double recoverSide;
        double tackSide;
    }

    // ---- Dynamic wind ------------------------------------------------------

    // ---- Harbours -------------------------------------------------------------

    // A boat anchored at a quay gets its hull patched up a little every tick.
    private void repairInHarbours() {
        for (BoatState boat : boats.values()) {
            boolean repairing = false;
            if (!boat.isSunk() && !boat.isCapsized() && boat.isAnchored() && boat.getHealth() < 100) {
                for (double[] dock : docks) {
                    if (Math.hypot(boat.getX() - dock[0], boat.getY() - dock[1]) <= HARBOUR_RADIUS) {
                        boat.setHealth(Math.min(100, boat.getHealth() + REPAIR_PER_SECOND * DELTA_SECONDS));
                        repairing = true;
                        break;
                    }
                }
            }
            boat.setRepairing(repairing);
        }
    }

    // Respawn next to a random harbour (fresh crews come out of port), else anywhere.
    private double[] harbourSpawn() {
        if (docks.isEmpty()) {
            return randomFreePosition();
        }
        ThreadLocalRandom r = ThreadLocalRandom.current();
        double[] dock = docks.get(r.nextInt(docks.size()));
        for (int i = 0; i < 40; i++) {
            double a = r.nextDouble() * Math.PI * 2;
            double d = 0.5 + r.nextDouble() * 1.5;
            double x = dock[0] + Math.cos(a) * d;
            double y = dock[1] + Math.sin(a) * d;
            if (x > 1 && y > 1 && x < worldWidth - 1 && y < worldHeight - 1 && terrain.sdfAt(x, y) >= 0.6) {
                return new double[] {x, y};
            }
        }
        return randomFreePosition();
    }

    // ---- Weather relay -------------------------------------------------------

    // Lightning strikes damage boats close to the bolt (a mast is a lightning rod).
    private void applyLightning(long now) {
        for (LightningDto strike : strikesThisTick) {
            for (BoatState boat : boats.values()) {
                if (!boat.isSunk()
                    && Math.hypot(boat.getX() - strike.x(), boat.getY() - strike.y()) <= LIGHTNING_RADIUS) {
                    applyDamage(boat, LIGHTNING_DAMAGE * strike.strength(), now, null);
                }
            }
        }
    }

    // The weather state is relayed once per new weather-service update (~1 Hz).
    private com.sailboats.common.dto.WeatherStateDto weatherToSend() {
        LakeWeatherDto feed = weather.feed();
        if (feed == null || feed.serverTime() == lastWeatherSent) {
            return null;
        }
        lastWeatherSent = feed.serverTime();
        return feed.state();
    }

    // The forecast goes out when a new one is issued and every few seconds for
    // clients that joined since.
    private ForecastDto forecastToSend(long now) {
        LakeWeatherDto feed = weather.feed();
        if (feed == null || feed.forecast() == null) {
            return null;
        }
        boolean fresh = feed.forecast().issuedAtMinutes() != lastForecastIssued;
        if (!fresh && now - lastForecastSentAt < FORECAST_RESEND_MS) {
            return null;
        }
        lastForecastIssued = feed.forecast().issuedAtMinutes();
        lastForecastSentAt = now;
        return feed.forecast();
    }

    // Local wind multiplier from the terrain: blocked over land, slowed in the
    // lee of land upwind (taller land shades further), boosted in a gap with
    // land close on both sides across the wind (venturi).
    private double windFieldFactor(double x, double y, double windDir) {
        double here = terrain.sdfAt(x, y);
        if (here < 0) {
            return WIND_BLOCK_FACTOR;
        }
        double windRad = Math.toRadians(windDir);
        double wx = Math.cos(windRad);
        double wy = Math.sin(windRad);
        double factor = 1.0;

        // Lee shadow: march upwind until the first land, if any.
        for (int k = 1; k <= SHADOW_SAMPLES; k++) {
            double d = SHADOW_LENGTH * k / SHADOW_SAMPLES;
            double h = terrain.heightAt(x - wx * d, y - wy * d);
            if (h > 0) {
                double reach = SHADOW_LENGTH * (0.6 + 0.8 * Math.min(1.0, h * 2));
                double strength = SHADOW_STRENGTH * Math.max(0, 1 - d / reach);
                factor *= 1 - strength;
                break;
            }
        }

        // Venturi: land within range on both sides, across the wind.
        if (here < VENTURI_RANGE) {
            double left = terrain.distanceToLand(x, y, -wy, wx, VENTURI_RANGE);
            double right = terrain.distanceToLand(x, y, wy, -wx, VENTURI_RANGE);
            if (left < VENTURI_RANGE && right < VENTURI_RANGE) {
                double closeness = Math.max(0, 1 - (left + right) / (2 * VENTURI_RANGE));
                factor *= 1 + VENTURI_MAX * closeness;
            }
        }
        return Math.max(0.05, Math.min(1.7, factor));
    }

    // ---- Terrain ------------------------------------------------------------

    private double[] randomFreePosition() {
        ThreadLocalRandom r = ThreadLocalRandom.current();
        for (int i = 0; i < 300; i++) {
            double x = 2 + r.nextDouble() * (worldWidth - 4);
            double y = 2 + r.nextDouble() * (worldHeight - 4);
            if (terrain.sdfAt(x, y) >= SPAWN_CLEARANCE) {
                return new double[] {x, y};
            }
        }
        // The lake edge is always open water (see TerrainGenerator).
        return new double[] {2.0, 2.0};
    }

    // Running aground: push the boat back off the shore along the distance
    // field, kill most of its speed and grind the hull (throttled).
    private void resolveGrounding(long now) {
        for (BoatState boat : boats.values()) {
            if (boat.isSunk()) {
                continue;
            }
            double sdf = terrain.sdfAt(boat.getX(), boat.getY());
            if (sdf >= 0) {
                continue;
            }
            double[] away = terrain.awayFromLand(boat.getX(), boat.getY());
            if (away[0] == 0 && away[1] == 0) {
                double h = Math.toRadians(boat.getHeading());
                away = new double[] {-Math.cos(h), -Math.sin(h)};
            }
            double push = -sdf + SHORE_MARGIN;
            boat.setX(clampAxis(boat.getX() + away[0] * push, worldWidth));
            boat.setY(clampAxis(boat.getY() + away[1] * push, worldHeight));

            double impact = boat.getSpeed();
            boat.setSpeed(impact * 0.25);
            if (impact > 0.15 && now - boat.getLastGroundAt() >= GROUND_INTERVAL_MS) {
                boat.setLastGroundAt(now);
                applyDamage(boat, GROUND_DAMAGE, now, null);
            }
        }
    }

    // ---- Health buoys -----------------------------------------------------

    private void handleBuoys(long now) {
        if (!buoys.isEmpty()) {
            List<BuoyDto> remaining = new ArrayList<>(buoys.size());
            for (BuoyDto buoy : buoys) {
                BoatState collector = null;
                for (BoatState boat : boats.values()) {
                    if (boat.isSunk() || boat.getHealth() >= 100) {
                        continue;
                    }
                    double dx = boat.getX() - buoy.x();
                    double dy = boat.getY() - buoy.y();
                    if (dx * dx + dy * dy <= BUOY_PICKUP_RADIUS * BUOY_PICKUP_RADIUS) {
                        collector = boat;
                        break;
                    }
                }
                if (collector != null) {
                    collector.setHealth(Math.min(100, collector.getHealth() + BUOY_HEAL));
                } else {
                    remaining.add(buoy);
                }
            }
            buoys = remaining;
        }

        if (buoys.size() < BUOY_MAX && now - lastBuoySpawnAt >= BUOY_SPAWN_MS) {
            lastBuoySpawnAt = now;
            double[] spot = randomFreePosition();
            buoys.add(BuoyDto.builder()
                .id("buoy-" + buoySeq.incrementAndGet())
                .x(spot[0])
                .y(spot[1])
                .build());
        }
    }

    private static double signedDelta(double from, double to) {
        double d = (from - to) % 360.0;
        if (d < -180.0) {
            d += 360.0;
        } else if (d > 180.0) {
            d -= 360.0;
        }
        return d;
    }

    // Speed polar: terminal boat speed as a fraction of the true wind speed for a
    // given angle off the wind. beta is 0 at head-to-wind and 180 dead downwind.
    // Close-hauled and reaching values exceed 1.0 because the boat builds its own
    // apparent wind and can outrun the true wind; dead downwind stays below 1.0
    // since you can never sail faster than the wind that is pushing you.
    private static final double[] POLAR_BETA = { 0, 28, 35, 45, 60, 90, 120, 150, 170, 180 };
    private static final double[] POLAR_VALUE = { 0, 0, 0.55, 0.85, 1.05, 1.18, 1.12, 0.92, 0.80, 0.78 };

    private static double speedPolar(double beta) {
        double b = Math.abs(beta);
        if (b <= POLAR_BETA[0]) {
            return POLAR_VALUE[0];
        }
        for (int i = 1; i < POLAR_BETA.length; i++) {
            if (b <= POLAR_BETA[i]) {
                double t = (b - POLAR_BETA[i - 1]) / (POLAR_BETA[i] - POLAR_BETA[i - 1]);
                return POLAR_VALUE[i - 1] + t * (POLAR_VALUE[i] - POLAR_VALUE[i - 1]);
            }
        }
        return POLAR_VALUE[POLAR_VALUE.length - 1];
    }
}
