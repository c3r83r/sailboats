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
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WaveSystemDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.common.dto.WorldMapDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.Foresail;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.Projectile;
import com.sailboats.simulation.model.VesselClass;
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
    private static final double BASE_DRIFT = 0.05;

    private static final double KNOTS_PER_UNIT = 4.0;

    private static final double MAX_RUDDER_DEG = 60.0;
    private static final double TURN_SPEED_REF = 0.8;
    private static final double RUDDER_DRAG = 0.018;

    private static final double FALL_OFF_TORQUE = 55.0;
    private static final double FALL_OFF_DRIVE_REF = 0.12;
    private static final double FALL_OFF_SPEED_REF = 0.45;

    private static final double ANCHOR_TURN_RATE = 60.0;

    // Heel & capsize: the lateral component of the rig force leans the boat to
    // leeward (per-vessel gain, capsize angle and recovery time in VesselClass);
    // a dinghy knocked flat lies at CAPSIZE_LIE_DEG.
    private static final double MAX_HEEL_DEG = 55.0;
    private static final double HEEL_RESPONSE = 0.10; // how fast heel eases toward target
    private static final double CAPSIZE_LIE_DEG = 85.0; // heel angle while lying capsized
    private static final double CAPSIZE_HEALTH_PENALTY = 8.0; // hull damage from a knockdown

    // Dynamic wind: a global gust factor that breathes over time with occasional
    // squalls, plus terrain effects read from the signed distance field:
    // wind is blocked over land, slowed in the lee of land (taller land casts a
    // longer shadow) and funnelled (venturi) through gaps with land on both sides.
    // Bots reef to keep heel below this, so a gale does not capsize them all.
    private static final double BOT_MAX_HEEL_DEG = 32.0;
    // Waves slow boats down (fraction of speed lost per metre of wave height), up
    // to this height: beyond it a storm sea slows them no further.
    private static final double WAVE_DRAG_PER_METRE = 0.03;
    private static final double WAVE_DRAG_MAX_HEIGHT = 6.0;
    // Lightning: radius around a strike that damages boats, and the damage.
    private static final double LIGHTNING_RADIUS = 1.2;
    private static final double LIGHTNING_DAMAGE = 20.0;
    private static final long FORECAST_RESEND_MS = 5000;
    /** The wave systems go out this often (ms) even when none was born or died. */
    private static final long SEA_RESEND_MS = 1000;
    // Boards (windsurf, kite): no anchor; deep water drifts them downwind, in the
    // shallows the rider simply stands on the bottom.
    private static final double BOARD_DRIFT = 0.18;
    // Speed kept per tick by a craft heading straight out through the lake edge.
    private static final double LAKE_EDGE_BRAKE = 0.4;
    private static final double BOARD_STAND_SDF = 1.4;
    private static final double BOARD_STAND_DEPTH = -0.08;
    // On foot: walking the board along a beach (only the low, flat sand), wading
    // in the shallows, turning on the spot (units/s, deg/s).
    private static final double BEACH_WALK_HEIGHT = 0.1;
    private static final double WALK_SPEED = 0.35;
    private static final double WADE_SPEED = 0.22;
    private static final double WALK_TURN_RATE = 110;
    // Boards: pivot rate when slow or stopped (deg/s at full A/D), swimming speed
    // with the board in deep water (units/s), minimum rake effect on a flagging sail.
    private static final double BOARD_PIVOT_RATE = 45;
    private static final double SWIM_SPEED = 0.12;
    private static final double RAKE_MIN_DRIVE = 0.3;
    // Kite: keeps flying in lulls down to this fraction of the launch minimum, for
    // up to the grace time below it; lands at this window-edge spot (deg off the
    // apparent downwind), flown out to the very edge of the window for it.
    private static final double KITE_KEEP_FRACTION = 0.7;
    private static final long KITE_LULL_GRACE_MS = 2500;
    private static final double KITE_LANDING_AZ = 82;
    private static final double KITE_LANDING_EL = 10;
    private static final double KITE_LANDING_EDGE = 86;
    // A kite pulling harder than this drags a rider standing on the sand.
    private static final double BEACH_DRAG_PULL = 1.2;
    // Board speed vs. wind in apparent-wind sums (speed units vs. wind units).
    private static final double APPARENT_SPEED = 0.4;
    // Weather helm / lee helm from an unbalanced rig, deg/s at full imbalance.
    private static final double SAIL_BALANCE_TURN = 10;
    // Rudder: best at up to ~45 deg; beyond it brakes (fraction of the target speed
    // at full lock) and turns less. Bots stay at the optimum.
    private static final double RUDDER_OPTIMUM_DEG = 45;
    private static final double RUDDER_OVERSTEER_BRAKE = 0.35;
    private static final double RUDDER_OVERSTEER_TURN = 0.6;
    private static final double BOT_MAX_RUDDER = RUDDER_OPTIMUM_DEG / 60.0;
    // Slowing down happens at this fraction of the speed-up response (momentum).
    private static final double COAST_RESPONSE = 0.35;
    // Leeway per unit of wind x sail load (units/s), and the crash gybe thresholds
    // (wind units, sheet/load below which the main counts as let out).
    private static final double LEEWAY = 0.035;
    private static final double CRASH_GYBE_WIND = 1.5;
    private static final double CRASH_GYBE_SHEET = 0.3;
    // Heel: free up to this angle, then the drive falls off as cos^2 of the excess.
    private static final double HEEL_FREE_DEG = 12;
    // Ballasted keelboats: heel saturates toward this limit; past BROACH_HEEL_DEG
    // they round up into the wind at up to BROACH_RATE deg/s.
    private static final double BALLAST_HEEL_LIMIT = 62;
    private static final double BROACH_HEEL_DEG = 35;
    private static final double BROACH_RATE = 40;
    // A lowered outboard that is not running drags a little.
    private static final double ENGINE_DRAG = 0.97;
    // The outboard pulling against the way the hull carries (astern while it
    // still runs ahead, ahead while it backs up) slows it at this fraction of
    // the speed-up response, well above coasting (COAST_RESPONSE). Making
    // sternway the rudder works the other way round, with this share of its grip.
    private static final double ENGINE_BRAKE_RESPONSE = 0.6;
    private static final double ASTERN_RUDDER = 0.5;
    // Waves inside a lagoon, as a fraction of the open lake's.
    private static final double LAGOON_WAVES = 0.15;
    private static final long RIG_RAISE_MS = 1500;
    // Kite relaunch: it slides along the water to the window edge (deg/s) and
    // rises there (deg off the apparent downwind), at the earliest after this.
    private static final long KITE_RELAUNCH_MIN_MS = 1500;
    private static final double KITE_RELAUNCH_SLIDE = 35;
    private static final double KITE_RELAUNCH_AZ = 76;
    // Kite window: azimuth edge (in-air redirects), riding elevation, how fast a
    // dropped kite sinks, how fast its parking edge follows the bar (deg/s).
    private static final double KITE_EDGE_DEG = 85;
    private static final double KITE_RIDE_ELEVATION = 35;
    private static final double KITE_CLIMB_RATE = 45; // deg/s down to the water
    private static final double KITE_EDGE_RATE = 12;
    // A launch ends once the kite is this close (deg of clock angle) to its spot,
    // or as soon as the rider steers it (bar tilt beyond this).
    private static final double KITE_LAUNCH_DONE_DEG = 6;
    private static final double KITE_TAKEOVER_STEER = 0.15;
    // Boards glide: they lose speed at this fraction of the speed-up response
    // (on skates, on the ice, far more slowly).
    private static final double BOARD_COAST_RESPONSE = 0.3;
    private static final double ICE_BOARD_COAST_RESPONSE = 0.06;
    // A board rider crashing onto hard ice hurts (hull points, as a knock on a hull).
    private static final double ICE_FALL_DAMAGE = 6.0;
    // A board under sail that runs onto the sand is stopped this far out in the
    // water (the rider steps off in the shallows), keeping this share of its speed.
    private static final double BEACH_STOP_MARGIN = 0.06;
    private static final double BEACH_STOP_SPEED = 0.2;
    // Jet ski: speed astern at full reverse (units/s); braking with the reverse
    // bucket and coasting with the throttle closed, as multiples of the throttle
    // response; top speed lost per metre of waves; steering left with the
    // throttle closed (a jet steers with its thrust); speed from which it planes;
    // lean into a full-lock turn at speed (deg); share of the speed a full-lock
    // turn scrubs off per second; drift downwind while idle (share of BASE_DRIFT).
    private static final double JET_REVERSE_SPEED = 0.7;
    private static final double JET_BRAKE_RESPONSE = 1.6;
    private static final double JET_COAST_RESPONSE = 0.4;
    private static final double JET_WAVE_DRAG = 0.06;
    private static final double JET_IDLE_STEER = 0.2;
    private static final double JET_PLANE_SPEED = 2.4;
    private static final double JET_LEAN_DEG = 26;
    private static final double JET_TURN_SCRUB = 0.35;
    private static final double JET_WINDAGE = 0.5;
    // Kite power zone: travel is efficient when the kite flies a bit toward the
    // side you head to (fraction of the heading-vs-downwind angle).
    private static final double KITE_LEAD = 0.4;
    // Kite pull (see kiteWindowPower): parked at the edge of the window, plus
    // this much deep in the power zone, at most; the pull that counts for
    // overpowering is smoothed over this long (s), so a loop's surge is not a crash.
    private static final double KITE_PULL_EDGE = 0.45;
    private static final double KITE_PULL_ZONE = 1.1;
    private static final double KITE_POWER_ZONE_MAX = 1.6;
    private static final double KITE_PULL_LAG = 0.4;
    // The window turns with the apparent wind (true wind minus the board's
    // motion), up to this far, following the board's speed with this lag (s).
    private static final double APPARENT_WINDOW_MAX = 70;
    private static final double APPARENT_LAG = 1.0;
    // Foiling boats fly only while their sails draw at least this much (or the engine drives them).
    private static final double FOIL_MIN_TRIM = 0.1;
    // Windsurf: the rider counters the rig up to this load (wind x sheet), leaning this much.
    private static final double RIDER_HOLD = 2.6;
    private static final double RIDER_LEAN_DEG = 14;
    // Windsurf: rig rake swings the bow (CE moves vs. CLR): deg/s at full rake.
    private static final double RAKE_TURN_RATE = 48;

    // Harbours: anchoring this close to a quay repairs the hull; boats respawn there.
    private static final double HARBOUR_RADIUS = 2.5;
    private static final double REPAIR_PER_SECOND = 4.0;
    private static final double VENTURI_RANGE = 6.0;
    private static final double VENTURI_MAX = 0.6;
    private static final double SHADOW_LENGTH = 9.0;
    // Shadow reach = SHADOW_PER_HEIGHT x obstacle height (world units); terrain
    // height 1.0 ~ TERRAIN_HEIGHT_UNITS world units; venturi needs walls this high.
    private static final double SHADOW_PER_HEIGHT = 12;
    private static final double TERRAIN_HEIGHT_UNITS = 3.0;
    private static final double SHADOW_SEARCH = 30;
    private static final double VENTURI_TALL = 0.15;
    private static final int SHADOW_SAMPLES = 9;
    private static final double SHADOW_STRENGTH = 0.6;
    private static final double WIND_BLOCK_FACTOR = 0.12;

    private static final double COLLISION_DAMAGE_SCALE = 22.0;
    private static final double COLLISION_CLOSING_THRESHOLD = 0.25;
    private static final long FIRE_COOLDOWN_MS = 2000;
    private static final double PROJECTILE_SPEED = 9.0;
    private static final double PROJECTILE_TTL = 1.1;
    static final long RESPAWN_MS = 5000;

    // AI bots: each lake is topped up so that roughly half the boats are bots
    // ("50% graczy stanowia boty"). They wander the lake and hunt human players.
    private static final int BOT_MAX = 5;
    // How close a human must get before a bot notices and starts hunting it; a
    // player beyond this range is simply not spotted yet, so bots patrol/wander
    // instead of tracking someone clear across the lake.
    private static final double BOT_SIGHT_RANGE = 11.0;
    private static final double BOT_FIRE_RANGE = 5.0;
    // Bots treat this much past the vessel's no-go edge as "in irons".
    private static final double BOT_NOGO_MARGIN_DEG = 8.0;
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
    // Pushed back to just this far off the shore: the hull stops at the coast.
    // (A wide margin threw the boat ~2 m back in one tick, and a boat running
    // along a shore kept bouncing off it - visible as jumps.)
    private static final double SHORE_MARGIN = 0.08;
    private static final double GROUND_DAMAGE = 6.0;
    private static final long GROUND_INTERVAL_MS = 900;
    // Driven ashore faster than this (units/s; the jet ski's top speed is below it) grinds harder in proportion.
    private static final double GROUND_FAST_SPEED = 7.0;
    // Spawns and pickups keep this much open water around them.
    private static final double SPAWN_CLEARANCE = 1.0;
    // Bots on patrol follow the marked waterways between harbours this often.
    private static final double BOT_ROUTE_CHANCE = 0.6;
    private static final double BOT_ROUTE_REACHED = 1.6;

    private final String lakeId;
    private final String lakeName;
    private final LakeSize size;
    private final int capacity;
    // MEGA / GIGA: see "Mega / giga lakes" at the end of the class.
    private final boolean archipelago;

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

    // Vessel switches requested from WebSocket threads, applied on the tick thread.
    private final Map<String, VesselOrder> pendingVessel = new ConcurrentHashMap<>();
    // A boat that took damage this recently cannot switch (no escaping a fight).
    static final long VESSEL_SWITCH_LOCK_MS = 10_000;
    /** A craft launched where the player was ("here"), or sent to port because it did not fit there ("harbour"). */
    static final String VESSEL_NOTE_HERE = "here";
    static final String VESSEL_NOTE_HARBOUR = "harbour";
    /** How long the deck is told where the new craft was launched (ms). */
    static final long VESSEL_NOTE_MS = 5000;
    /** Water clearance (units) the deepest point of a craft launched in place needs, for its draught. */
    private static final double HERE_CLEARANCE = 0.1;

    // Buoys the players drop (navigation aids, tick thread only); requests from
    // WebSocket threads queue up in arrival order, a player leaving included.
    private final PlayerMarks marks = new PlayerMarks();
    private final Queue<MarkOrder> pendingMarks = new ConcurrentLinkedQueue<>();
    // Players aboard other players' boats (their own boats are out of the water meanwhile).
    private final Crew crew;

    private enum MarkOp { PLACE, REMOVE, CLEAR, FORGET }

    // x / y null = at the boat.
    private record MarkOrder(MarkOp op, String boatId, boolean shared, Double x, Double y, String markId) {
    }

    private final WorldMap map;
    private final TerrainGrid terrain;
    // The same terrain for keelboats: lagoon shoals count as shore.
    private final TerrainGrid keelTerrain;
    private final List<double[]> lagoons;
    private final List<double[]> surfSpots;
    private final List<IslandDto> islandDtos;
    private final WorldMapDto mapDto;
    private final List<double[]> docks;
    private List<BuoyDto> buoys = new ArrayList<>();
    private final AtomicLong buoySeq = new AtomicLong();
    private long lastBuoySpawnAt;

    // Prevailing wind chosen at creation; the weather swings around it.
    private final double windDirection;
    /** The waves: simulated here, drawn by the clients from the same numbers. */
    private final SeaState sea = new SeaState();
    private final Surfing surfing = new Surfing();
    private final SeaState.Depths seaDepths = this::seaDepth;
    /** The water's velocity under the hull being moved (units/s) and the change of its speed (units/s^2). */
    private final double[] waveCarry = new double[3];
    private long tickNow;
    private int seaSentRevision = -1;
    private long seaSentAt = Long.MIN_VALUE;
    private final long seed;
    private final long createdAtMs;
    private final WeatherSettingsDto weatherSettings;
    private final LocalWeather weather;
    // Season (chosen at creation): a frozen lake has no waves and only ice craft.
    private final Season season;
    private final boolean frozen;
    private final IceSailing ice;
    // The aircraft's flight model and landing sites.
    private final Aircraft air;
    // Weather relay to clients: only new states / forecasts / strikes are sent.
    private long lastWeatherSent = Long.MIN_VALUE;
    private double lastForecastIssued = Double.NaN;
    private long lastForecastSentAt;
    private List<LightningDto> strikesThisTick = List.of();
    // Strikes since the last snapshot (a catch-up step makes no snapshot of its own).
    private final List<LightningDto> strikesToSend = new ArrayList<>();
    // How far a big hull's outline reaches toward each lake edge (tick thread scratch, see HullFootprint).
    private final double[] edgeMargins = new double[4];

    public LakeWorld(String lakeId, String lakeName, LakeSize size, long seed,
                     double windDirection, boolean botsEnabled) {
        this(lakeId, lakeName, size, seed, windDirection, botsEnabled, WeatherSettingsDto.DEFAULT,
            System.currentTimeMillis());
    }

    public LakeWorld(String lakeId, String lakeName, LakeSize size, long seed, double windDirection,
                     boolean botsEnabled, WeatherSettingsDto weatherSettings, long createdAtMs) {
        this(lakeId, lakeName, size, seed, windDirection, botsEnabled, weatherSettings, createdAtMs, Season.SUMMER);
    }

    public LakeWorld(String lakeId, String lakeName, LakeSize size, long seed, double windDirection,
                     boolean botsEnabled, WeatherSettingsDto weatherSettings, long createdAtMs, Season season) {
        this.lakeId = lakeId;
        this.lakeName = lakeName;
        this.size = size;
        this.archipelago = size.isArchipelago();
        this.capacity = size.getCapacity();
        this.worldWidth = size.getWorldWidth();
        this.worldHeight = size.getWorldHeight();
        this.windDirection = windDirection;
        this.botsEnabled = botsEnabled;
        this.map = WorldMap.generate(seed, size);
        this.terrain = map.terrain();
        this.keelTerrain = map.keelTerrain();
        this.lagoons = map.lagoons();
        this.surfSpots = map.surfSpots();
        this.sea.setSpots(surfSpots);
        this.islandDtos = map.islands();
        this.mapDto = map.dto();
        this.docks = map.docks();
        this.crew = new Crew(boats, terrain, keelTerrain, docks, worldWidth, worldHeight, this::respawn, RESPAWN_MS);
        this.seed = seed;
        this.createdAtMs = createdAtMs;
        this.weatherSettings = WeatherSettingsDto.normalize(weatherSettings);
        this.weather = new LocalWeather(windDirection, worldWidth);
        this.season = Season.orSummer(season);
        this.frozen = this.season.frozen();
        this.ice = new IceSailing(terrain, worldWidth, worldHeight, this::lakeEdgeBrake);
        this.air = new Aircraft(terrain, worldWidth, worldHeight, map.airfields(),
            (boat, amount, at) -> applyDamage(boat, amount, at, null));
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

    public Season getSeason() {
        return season;
    }

    /** Lease of this lake's weather at weather-service (renewed every poll). */
    public LakeWeatherRequest weatherRequest() {
        return new LakeWeatherRequest(lakeId, seed, worldWidth, worldHeight, windDirection, createdAtMs,
            weatherSettings, season);
    }

    /** Wave height (m) the craft feel: none at all on a frozen lake. */
    private double waveHeight() {
        return frozen ? 0 : weather.waveHeight();
    }

    public boolean isBotsEnabled() {
        return botsEnabled;
    }

    /** Number of human players on this lake: their boats plus the crew aboard other boats. */
    public int humanCount() {
        return humanBoats() + crew.aboardCount();
    }

    /** Players aboard other players' boats: boarding requests, crew, put-offs (package: the engine). */
    Crew crew() {
        return crew;
    }

    private int humanBoats() {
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
        addBoat(boatId, name, VesselClass.SLOOP);
    }

    /**
     * Joins with the vessel the player sailed last (boards launch from their
     * spot). On a frozen lake that is its ice counterpart, launched off a
     * harbour on the ice.
     */
    public void addBoat(String boatId, String name, VesselClass requested) {
        VesselClass vessel = (requested == null ? VesselClass.SLOOP : requested).forSeason(season);
        boats.computeIfAbsent(boatId, id -> {
            BoatState boat = new BoatState();
            boat.setBoatId(id);
            boat.setName(name);
            double[] spot = archipelago ? joinSpot() : randomFreePosition();
            boat.setX(spot[0]);
            boat.setY(spot[1]);
            boat.setHeading(ThreadLocalRandom.current().nextDouble() * 360.0);
            boat.setSpeed(0);
            boat.setRudder(0);
            boat.setSailTrim(0);
            boat.setAnchored(true);
            boat.setHealth(100);
            boat.setSunk(false);
            if (vessel != VesselClass.SLOOP) {
                boat.setVessel(vessel);
                respawn(boat);
            }
            return boat;
        });
    }

    /** Direct access for tests in this package. */
    BoatState boatForTest(String boatId) {
        return boats.get(boatId);
    }

    List<double[]> lagoonsForTest() {
        return lagoons;
    }

    boolean inShoalForTest(double x, double y) {
        return terrain.inShoal(x, y);
    }

    double beachHeightForTest(double x, double y) {
        return terrain.heightAt(x, y);
    }

    boolean boardStandsForTest(double x, double y) {
        return boardStands(x, y);
    }

    boolean isLandForTest(double x, double y) {
        return terrain.isLand(x, y);
    }

    List<double[]> docksForTest() {
        return docks;
    }

    List<com.sailboats.simulation.world.Airfields.Site> airfieldsForTest() {
        return map.airfields();
    }

    /** Height (m) of an aircraft above the ground or water under it. */
    double aglForTest(BoatState boat) {
        return boat.getAltitude() - air.ground(boat.getX(), boat.getY());
    }

    public void removeBoat(String boatId) {
        // Its crew is put off next tick (a crew member's own boat just goes with them).
        crew.left(boatId, boats.remove(boatId));
        pendingControls.remove(boatId);
        // Leaving the lake takes the player's marks along (applied on the next tick).
        pendingMarks.add(new MarkOrder(MarkOp.FORGET, boatId, false, null, null, null));
    }

    /** Queue the latest helm input for a boat (applied on the next tick). */
    public void updateControls(ControlInput input) {
        if (boats.containsKey(input.boatId())) {
            pendingControls.put(input.boatId(), input);
        }
    }

    /**
     * Where a new craft is launched. DEFAULT: from the harbour (boards: the
     * lagoon, surfers: by a reef, aircraft: their landing site); the same craft
     * again changes nothing (an aircraft back on the ground: to its site).
     * HERE: where the player is now, if the new craft fits there (afloat, deep
     * enough for its draught), else as DEFAULT, and the deck is told so.
     * HARBOUR: as DEFAULT, and the same craft again goes back to port.
     */
    public enum Launch { DEFAULT, HERE, HARBOUR }

    private record VesselOrder(VesselClass vessel, Launch launch) {
    }

    /** Queue a vessel change (applied on the next tick unless the boat was hit recently). */
    public void chooseVessel(String boatId, VesselClass vessel) {
        chooseVessel(boatId, vessel, Launch.DEFAULT);
    }

    /** The same, launched as {@code launch} says. */
    public void chooseVessel(String boatId, VesselClass vessel, Launch launch) {
        if (vessel != null && boats.containsKey(boatId)) {
            pendingVessel.put(boatId, new VesselOrder(vessel, launch == null ? Launch.DEFAULT : launch));
        }
    }

    /** Queue a broadside (applied on the next tick, subject to the cooldown). */
    public void fire(String boatId, String side, double power) {
        if (side != null && (boats.containsKey(boatId) || crew.isAboard(boatId))) {
            pendingFire.add(new FireOrder(boatId, side, power));
        }
    }

    /**
     * Queue a mark drop at (x, y), or at the boat when both are null (applied on
     * the next tick; a spot on land or outside the lake is ignored).
     */
    public void placeMark(String boatId, boolean shared, Double x, Double y) {
        if (boats.containsKey(boatId)) {
            pendingMarks.add(new MarkOrder(MarkOp.PLACE, boatId, shared, x, y, null));
        }
    }

    /** Queue the removal of one of the player's own marks. */
    public void removeMark(String boatId, String markId) {
        if (markId != null && boats.containsKey(boatId)) {
            pendingMarks.add(new MarkOrder(MarkOp.REMOVE, boatId, false, null, null, markId));
        }
    }

    /** Queue the removal of all the player's private (or all their shared) marks. */
    public void clearMarks(String boatId, boolean shared) {
        if (boats.containsKey(boatId)) {
            pendingMarks.add(new MarkOrder(MarkOp.CLEAR, boatId, shared, null, null, null));
        }
    }

    /** The players' marks as of the last tick (tick thread). */
    public MarkBoard markBoard() {
        return marks.board();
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
            // The headsail the class carries (else the jib) caps the drive and the load the client may report.
            Foresail foresail = Foresail.of(boat.getVessel(), input.foresail());
            boat.setForesail(foresail);
            boat.setWinged(input.winged() && foresail.poled());
            boat.setSwitchStance(input.switchStance() && boat.getVessel().needsKiteWind());
            Gear.request(boat, input.gearIdx());
            boat.setSailTrim(clampFinite(input.sailTrim(), 0, foresail.maxTrim()));
            boat.setHeelLoad(clampFinite(input.heelLoad(), 0, foresail.maxHeelLoad()));
            boolean board = boat.getVessel().board();
            boolean aircraft = boat.getVessel().aircraft();
            boolean surf = boat.getVessel().surf();
            boat.setAnchored(!board && !aircraft && !surf && input.anchored());
            // The up/down control; surfers and the pumped foils: the pump key.
            boolean lifts = aircraft || surf || boat.getVessel().pumps();
            boat.setAirLift(lifts && Double.isFinite(input.lift()) ? clampFinite(input.lift(), -1, 1) : 0);
            boat.setRake(clampFinite(input.rake(), -1, 1));
            boat.setKitePosTarget(clampFinite(input.kitePos(), -1, 1));
            boat.setZenith(input.zenith());
            boat.setRigWantedUp(!input.rigDown());
            boolean jump = (board || surf) && input.jump();
            if (jump && !boat.isJumpHeld()) {
                boat.setJumpLatch(BoardJumps.JUMP_LATCH_TICKS);
            }
            boat.setJumpHeld(jump);
            boat.setWalkInput(board ? clampFinite(input.walk(), -1, 1) : 0);
            boat.setKiteSteer(board ? clampFinite(input.kiteSteer(), -1, 1) : 0);
            boat.setKiteAuto(board && input.kiteAuto());
            boolean engine = boat.getVessel().hasEngine();
            // Inboard engines have nothing to lower: their props are in the water while they run.
            boolean down = boat.getVessel().inboard() ? input.engineOn() : input.engineDown();
            boat.setEngineDown(engine && down);
            boat.setEngineOn(engine && down && input.engineOn()); // only runs lowered
            // Astern .. ahead, the outboards and the jet ski alike; a broken value is neutral.
            boolean throttled = engine || boat.getVessel().motorOnly() || aircraft || surf;
            boat.setThrottle(throttled && Double.isFinite(input.throttle()) ? clampFinite(input.throttle(), -1, 1) : 0);
        }
        FireOrder order;
        while ((order = pendingFire.poll()) != null) {
            // Crew man the guns of the boat they sail on: it is that boat that fires.
            String carrier = crew.carrierOf(order.boatId());
            fireNow(carrier != null ? carrier : order.boatId(), order.side(), order.power());
        }
        Iterator<Map.Entry<String, VesselOrder>> vit = pendingVessel.entrySet().iterator();
        long now = System.currentTimeMillis();
        while (vit.hasNext()) {
            Map.Entry<String, VesselOrder> e = vit.next();
            vit.remove();
            BoatState boat = boats.get(e.getKey());
            Launch launch = e.getValue().launch();
            // Only the craft of this lake's season: a summer one asked for on the ice is its ice counterpart.
            VesselClass wanted = e.getValue().vessel().forSeason(season);
            // The same aircraft again, landed or afloat somewhere: back to its landing site;
            // the same craft from the harbour button: back to port (not out of the sky).
            boolean same = boat != null && boat.getVessel() == wanted;
            boolean backToSite = same && wanted.aircraft() && !boat.isFlying();
            boolean backToPort = same && launch == Launch.HARBOUR && !boat.isFlying();
            if (boat == null || boat.isBot() || (same && !backToSite && !backToPort)) {
                continue;
            }
            if (now - boat.getLastDamagedAt() < VESSEL_SWITCH_LOCK_MS) {
                continue; // still in a fight
            }
            // New craft launched from a harbour (boards: from the lagoon), or where
            // the player is. The hull keeps its percentage: switching is not a free repair.
            boolean sunk = boat.isSunk();
            double hereX = boat.getX();
            double hereY = boat.getY();
            double hereHeading = boat.getHeading();
            double health = sunk ? 100 : Math.max(1, boat.getHealth());
            boat.setVessel(wanted);
            respawn(boat);
            boat.setHealth(health);
            if (launch == Launch.HERE) {
                // A wreck is towed to port; elsewhere the new craft needs water that carries it.
                boolean placed = !sunk && launchHere(boat, hereX, hereY, hereHeading);
                boat.setVesselNote(placed ? VESSEL_NOTE_HERE : VESSEL_NOTE_HARBOUR);
                boat.setVesselNoteAt(now);
            }
        }
        MarkOrder markOrder;
        while ((markOrder = pendingMarks.poll()) != null) {
            applyMarkOrder(markOrder);
        }
    }

    // Must run on the tick thread (see applyPendingInput).
    private void applyMarkOrder(MarkOrder order) {
        switch (order.op()) {
            case PLACE -> {
                BoatState boat = boats.get(order.boatId());
                if (boat == null || boat.isBot()) {
                    return;
                }
                Double x = order.x();
                Double y = order.y();
                if (x == null && y == null) {
                    x = boat.getX(); // dropped over the side
                    y = boat.getY();
                } else if (x == null || y == null) {
                    return;
                }
                // Finite first: Math.round turns NaN into 0, a valid spot.
                if (!Double.isFinite(x) || !Double.isFinite(y)) {
                    return;
                }
                double mx = round3(x);
                double my = round3(y);
                if (markSpotOk(mx, my)) {
                    marks.place(boat.getBoatId(), boat.getName(), order.shared(), mx, my);
                }
            }
            case REMOVE -> marks.remove(order.boatId(), order.markId());
            case CLEAR -> marks.clear(order.boatId(), order.shared());
            case FORGET -> marks.forget(order.boatId());
        }
    }

    // Marks float: inside the lake and on water (a lagoon shoal is water too).
    private boolean markSpotOk(double x, double y) {
        return x >= 0 && x <= worldWidth && y >= 0 && y <= worldHeight && terrain.sdfAt(x, y) >= 0;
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
        if (boat == null || boat.isSunk() || side == null || !boat.getVessel().armed()) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - boat.getLastFireAt() < reloadMs(boat)) {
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

        double sign = switch (side) {
            case "starboard" -> 1.0;
            case "port" -> -1.0;
            default -> 0.0;
        };
        if (sign == 0.0) {
            return;
        }
        // Guns spread evenly along the hull; ports sit just outside the beam.
        VesselClass v = boat.getVessel();
        int guns = v.gunsPerSide();
        double spread = v.collisionRadius() * 0.8;
        double out = v.collisionRadius() * 0.67;
        for (int g = 0; g < guns; g++) {
            double along = guns == 1 ? 0 : -spread + 2 * spread * g / (guns - 1);
            spawn(boat, bx + fx * along + sign * sx * out, by + fy * along + sign * sy * out,
                sign * sx, sign * sy, speed, ttl);
        }
    }

    // One reload for both broadsides; crew at the guns shorten it (see Crew.reloadFactor).
    private long reloadMs(BoatState boat) {
        return Math.round(FIRE_COOLDOWN_MS * Crew.reloadFactor(crew.handsOn(boat.getBoatId())));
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
        advance(now, latestWeather);
        return buildSnapshot(now);
    }

    /**
     * One physics step of {@link #DELTA_SECONDS} at simulation time {@code now},
     * without a snapshot: the engine catches up after a stalled tick this way
     * and only sends the last step.
     */
    public void advance(long now, LakeWeatherDto latestWeather) {
        applyPendingInput();
        crew.tick(now); // before the physics: a wreck's crew relaunches with it
        maintainBots(now);
        strikesThisTick = weather.beginTick(now, latestWeather);
        strikesToSend.addAll(strikesThisTick);
        tickNow = now;
        sea.update(now, weather.baseDirection(), weather.headlineKnots(), waveHeight(), weather.wavePeriod(), frozen);
        applyLightning(now);
        double waveDrag = 1.0 - WAVE_DRAG_PER_METRE * Math.min(WAVE_DRAG_MAX_HEIGHT, waveHeight());
        for (BoatState boat : boats.values()) {
            if (boat.isSunk() || boat.isCapsized() || boat.isAnchored()) {
                Foils.drop(boat); // nothing flies sunk, capsized or at anchor
            }
            if (boat.isSunk()) {
                boat.setSpeed(0);
                boat.setReversing(false);
                boat.setHeel(boat.getHeel() * 0.85);
                if (now - boat.getSunkAt() >= RESPAWN_MS) {
                    respawn(boat);
                }
                continue;
            }
            if (boat.getVessel().aircraft()) {
                // Aircraft fly in the free wind (Aircraft does its own height profile and ridge lift).
                air.fly(boat, now, weather.windAt(boat.getX(), boat.getY()),
                    weather.stormCore(boat.getX(), boat.getY()));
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
                if (!frozen) { // on the ice it just lies there
                    boat.setX(clampAxis(boat.getX() + Math.cos(windRad) * BASE_DRIFT * DELTA_SECONDS, worldWidth));
                    boat.setY(clampAxis(boat.getY() + Math.sin(windRad) * BASE_DRIFT * DELTA_SECONDS, worldHeight));
                }
                double lieSign = boat.getHeel() >= 0 ? 1.0 : -1.0;
                double lie = lieSign * CAPSIZE_LIE_DEG;
                boat.setHeel(boat.getHeel() + (lie - boat.getHeel()) * 0.2);
                if (now - boat.getCapsizedAt() >= boat.getVessel().recoverMs()) {
                    // Righted: sails spilled, dead in the water, and took on some water.
                    boat.setCapsized(false);
                    boat.setHeel(boat.getHeel() * 0.3);
                    boat.setSpeed(0);
                    boat.setSailTrim(0);
                    boat.setHeelLoad(0);
                    if (isBoard(boat)) {
                        boat.setRigDown(true); // catapult / kite crash: rig in the water
                    } else {
                        boat.setHealth(Math.max(1.0, boat.getHealth() - CAPSIZE_HEALTH_PENALTY));
                    }
                }
                continue;
            }

            if (boat.isBot()) {
                // AI helm: steer, trim and fire before the shared physics runs.
                botThink(boat, now, localDir, localKnots / KNOTS_PER_UNIT);
            }

            if (boat.getVessel().iceboat()) {
                ice.sail(boat, now, localDir, localKnots);
                continue;
            }
            if (boat.getVessel().surf()) {
                driveSurfer(boat);
                continue;
            }
            if (isBoard(boat)) {
                sailBoard(boat, now, localDir, localKnots, waveDrag);
                continue;
            }
            if (boat.getVessel().motorOnly()) {
                if (boat.getVessel() == VesselClass.MOTORYACHT) {
                    driveMotorYacht(boat, localDir);
                } else {
                    driveJetSki(boat, localDir);
                }
                continue;
            }

            if (boat.isAnchored()) {
                double delta = signedDelta(windFrom, boat.getHeading());
                double turnRate = ANCHOR_TURN_RATE * Math.signum(delta) * Math.min(1.0, Math.abs(delta) / 30.0);
                boat.setHeading(normalizeHeading(boat.getHeading() + turnRate * DELTA_SECONDS));
                boat.setSpeed(0);
                boat.setReversing(false); // the anchor holds her, whatever the engine does
                boat.setHeel(boat.getHeel() * 0.85);
                continue;
            }

            double windUnits = localKnots / KNOTS_PER_UNIT;
            double beta = Math.abs(signedDelta(windFrom, boat.getHeading()));

            VesselClass vessel = boat.getVessel();
            // Waves stop a boat beating into them; running with them they barely brake (podręcznik s. 139).
            double into = Math.max(0, Math.cos(Math.toRadians(beta)));
            double courseDrag = 1.0 - WAVE_DRAG_PER_METRE * Math.min(WAVE_DRAG_MAX_HEIGHT, waveHeight()) * (0.3 + 1.7 * into);
            // Flying on a foil, the smaller waves pass underneath.
            courseDrag = 1.0 - (1.0 - courseDrag) * Foils.waveShare(boat, waveHeight());
            // A big headsail's extra drive counts only on the courses where it can draw:
            // its window is in the apparent wind, which the helm trims it to.
            double drive = Math.min(boat.getSailTrim(), boat.getForesail().trimCap(apparentBeta(windUnits, localDir, boat)));
            double targetSpeed = windUnits * vessel.polar(beta) * drive * courseDrag * vessel.speedScale();
            // Kites need enough wind to fly; below it the kite drops into the water.
            boolean kiteUp = !vessel.needsKiteWind() || localKnots >= vessel.minWindKnots();
            boat.setKiteUp(vessel.needsKiteWind() && kiteUp);
            if (!kiteUp) {
                targetSpeed = 0;
            }
            // Boards and dinghies plane: a step change in speed once the wind and
            // the point of sail allow it.
            boolean planing = vessel.planes() && localKnots >= vessel.planingKnots()
                && beta >= 60 && beta <= 160 && boat.getSailTrim() >= 0.45;
            boat.setPlaning(planing || (vessel == VesselClass.KITE && kiteUp && boat.getSpeed() > 2.0));
            if (planing) {
                targetSpeed *= vessel.planingBoost();
            }
            // A multihull is fastest with its windward hull just clear of the water.
            targetSpeed *= Multihulls.driveFactor(vessel, boat.getHeel());
            // A foil: little drag once flying, its own drag before (service/Foils).
            targetSpeed *= Foils.drive(boat, boat.getSpeed());
            // Outboard: a small engine to motor home or through a calm. A lowered,
            // idle propeller drags a little; running ahead, its push adds to the
            // sails'. Astern it pulls the other way, far more weakly; the sails
            // never drive a boat astern, the two simply add up (she may stop, or
            // keep a little way ahead). Speeds are signed from here on: - = astern.
            double enginePush = 0;
            if (vessel.hasEngine() && boat.isEngineDown()) {
                enginePush = boat.isEngineOn() ? clampFinite(boat.getThrottle(), -1, 1) : 0;
                if (enginePush > 0) {
                    double motor = vessel.motorSpeed() * enginePush;
                    targetSpeed += motor * (1 - Math.min(1, targetSpeed / vessel.maxSpeed()));
                } else if (enginePush < 0) {
                    targetSpeed += vessel.motorAsternSpeed() * enginePush;
                } else {
                    targetSpeed *= ENGINE_DRAG;
                }
            }
            double motorShare = Math.abs(enginePush);
            double velocity = boat.isReversing() ? -boat.getSpeed() : boat.getSpeed();

            // Heeling spills drive: a boat laid over sails slower (podręcznik s. 35),
            // which is what makes reefing pay off in a blow.
            double overHeel = Math.toRadians(Math.max(0, Math.abs(boat.getHeel()) - HEEL_FREE_DEG));
            targetSpeed *= Math.pow(Math.cos(Math.min(overHeel, Math.PI / 2)), 2);

            // Over-steering (past ~45 deg) brakes hard and hardly turns any faster
            // (podręcznik s. 38).
            double rudderDeg = Math.abs(boat.getRudder()) * MAX_RUDDER_DEG;
            double overSteer = Math.max(0, (rudderDeg - RUDDER_OPTIMUM_DEG) / (MAX_RUDDER_DEG - RUDDER_OPTIMUM_DEG));
            double flowNow = Math.min(1.0, boat.getSpeed() / TURN_SPEED_REF);
            targetSpeed *= 1 - RUDDER_OVERSTEER_BRAKE * overSteer * flowNow;
            // A hull carries its way: it slows more gently than it speeds up, so a
            // brisk tack keeps much of its speed (s. 47). The engine pulling the
            // other way stops it much sooner (then it gathers way the other way).
            double response;
            if (targetSpeed * velocity >= 0 && Math.abs(targetSpeed) > Math.abs(velocity)) {
                response = vessel.speedResponse(); // gathering way, ahead or astern
            } else if (enginePush * velocity < 0) {
                response = vessel.speedResponse() * ENGINE_BRAKE_RESPONSE;
            } else {
                // A light multihull stops sooner head to wind: it tacks slower than a monohull.
                response = vessel.speedResponse() * COAST_RESPONSE * Multihulls.coastFactor(vessel, beta);
            }
            double nextSpeed = velocity + (targetSpeed - velocity) * response;
            nextSpeed = Math.max(-vessel.motorAsternSpeed(), Math.min(vessel.maxSpeed(), nextSpeed));

            double rudderRad = Math.toRadians(boat.getRudder() * MAX_RUDDER_DEG);
            double flow = Math.min(1.0, Math.abs(nextSpeed) / TURN_SPEED_REF);
            // Making sternway the water meets the rudder from aft: it works the
            // other way round and bites less - the stern goes where the blade
            // points, the bow swings the opposite way.
            double rudderSense = nextSpeed < 0 ? -ASTERN_RUDDER : 1.0;
            double turn = rudderSense * vessel.turnGain() * Math.sin(2 * rudderRad) * flow
                * (1 - RUDDER_OVERSTEER_TURN * overSteer);
            // Sail balance (podręcznik s. 37-38): more main than jib luffs the boat
            // up, more jib bears it away - with way on ahead. Keelboat clients send
            // main-minus-jib drive in the otherwise unused rake field.
            // The imbalance turns her through the sideways share of the rig's
            // pull, so it fades away on a run: dead downwind there is nothing
            // to luff her up, and nothing that holds her off a gybe.
            double headway = Math.min(1.0, Math.max(0, nextSpeed) / TURN_SPEED_REF);
            turn += SAIL_BALANCE_TURN * clampFinite(boat.getRake(), -1, 1) * headway
                * Math.abs(Math.sin(Math.toRadians(beta)))
                * Math.signum(signedDelta(windFrom, boat.getHeading()));
            double nextHeading = normalizeHeading(boat.getHeading() + turn * DELTA_SECONDS);

            double rudderBrake = 1.0 - RUDDER_DRAG * Math.abs(Math.sin(rudderRad)) * flow;
            nextSpeed *= Math.max(0.5, rudderBrake);

            // Under power (ahead or astern) the boat holds its course even head to wind.
            double idle = 1.0 - Math.min(1.0, (boat.getSailTrim() + motorShare) / FALL_OFF_DRIVE_REF);
            double slow = 1.0 - Math.min(1.0, Math.abs(nextSpeed) / FALL_OFF_SPEED_REF);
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

            // Foils (service/Foils): take-off, ride height, landing, splash-downs.
            String splash = null;
            if (vessel.foil()) {
                // Taking off needs the sails drawing. Once up, a sail that luffs for a
                // moment (the apparent wind far forward at speed) does not drop the
                // foil: the speed it loses does, below the touchdown speed.
                boolean sailing = (boat.isFoiling() || boat.getSailTrim() > FOIL_MIN_TRIM || motorShare > 0) && nextSpeed > 0;
                // The Moth and the cat pump the mainsheet in rhythm (the pump key).
                if (vessel.pumps() && Foils.pumpPressed(boat) && boat.getSailTrim() > FOIL_MIN_TRIM && nextSpeed >= 0) {
                    nextSpeed = Math.min(vessel.maxSpeed(), nextSpeed + Foils.pump(boat, now, nextSpeed, drive));
                }
                splash = Foils.fly(boat, Math.max(0, nextSpeed), turn, 0, sailing,
                    !terrain.inShoal(boat.getX(), boat.getY()), DELTA_SECONDS, now);
                nextSpeed *= Foils.kept(vessel, splash);
            }

            double headingRad = Math.toRadians(nextHeading);
            // The waves carry her and speed her up down a face (SeaState).
            nextSpeed += rideWaves(boat, headingRad, nextSpeed);
            double nextX = boat.getX() + (Math.cos(headingRad) * nextSpeed + waveCarry[0]) * DELTA_SECONDS;
            double nextY = boat.getY() + (Math.sin(headingRad) * nextSpeed + waveCarry[1]) * DELTA_SECONDS;

            // Drift: a boat with drawing sails makes leeway sideways (the heeling
            // force, podręcznik s. 34, 101); an idle one is blown downwind.
            double hx = Math.cos(headingRad);
            double hy = Math.sin(headingRad);
            double wx = Math.cos(windRad);
            double wy = Math.sin(windRad);
            double along = wx * hx + wy * hy;
            double lx = wx - along * hx;
            double ly = wy - along * hy;
            double crossWind = Math.hypot(lx, ly);
            double load = boat.isBot() ? boat.getSailTrim() : boat.getHeelLoad();
            double leeway = LEEWAY * windUnits * load * crossWind;
            double downwind = BASE_DRIFT * (0.3 + 2.5 * blow);
            if (crossWind > 1e-6) {
                nextX += lx / crossWind * leeway * DELTA_SECONDS;
                nextY += ly / crossWind * leeway * DELTA_SECONDS;
            }
            nextX += wx * downwind * DELTA_SECONDS;
            nextY += wy * downwind * DELTA_SECONDS;

            // Backing up she meets the edge stern first: brake along her real direction of travel.
            // A big hull meets it with its outline, not its centre.
            HullFootprint.edgeMargins(vessel, headingRad, edgeMargins);
            nextSpeed *= lakeEdgeBrake(nextX, nextY, nextSpeed < 0 ? headingRad + Math.PI : headingRad, edgeMargins);
            nextX = clampAxis(nextX, edgeMargins[0], worldWidth - edgeMargins[1]);
            nextY = clampAxis(nextY, edgeMargins[2], worldHeight - edgeMargins[3]);

            // Gybing: the boom swings across. With the main let out in a breeze it
            // slams over (crash gybe) - speed lost and a lurch onto the new side;
            // the handbook has the main sheeted to the centreline first (s. 47-48).
            int side = signedDelta(windFrom, nextHeading) >= 0 ? 1 : -1;
            double offWind = Math.abs(signedDelta(windFrom, nextHeading));
            if (boat.getWindSide() != 0 && side != boat.getWindSide() && offWind > 140
                && windUnits > CRASH_GYBE_WIND && boat.getHeelLoad() < CRASH_GYBE_SHEET && !boat.isBot()) {
                nextSpeed *= 0.6;
                // Thrown onto the new leeward side (heel sign: wind from the new side).
                // A dinghy can be laid flat; a multihull only pops its new windward hull up.
                boat.setHeel(-side * Multihulls.gybeLurch(vessel, Math.min(45, 10 * windUnits)));
            }
            boat.setWindSide(side);

            boat.setHeading(nextHeading);
            boat.setSpeed(Math.abs(nextSpeed));
            boat.setReversing(nextSpeed < 0);
            boat.setX(nextX);
            boat.setY(nextY);

            // Heel: the lateral (heeling) component of the rig force leans the
            // boat to leeward. Driven by how hard the sails are sheeted (heelLoad)
            // rather than the forward drive, so hauling the sheets in on a beam
            // reach heels the boat hard and can knock it down. Bots use sailTrim.
            double relRad = Math.toRadians(signedDelta(windFrom, nextHeading));
            double lateral = Math.sin(relRad);
            double sailLoad = boat.isBot() ? boat.getSailTrim() : boat.getHeelLoad();
            // The sails feel the apparent wind: stronger close-hauled, weaker running
            // (backing up, the boat's own motion counts the other way).
            double k = APPARENT_SPEED * nextSpeed / Math.max(0.1, windUnits);
            double cosBeta = Math.cos(Math.toRadians(signedDelta(windFrom, nextHeading)));
            double apparent = Math.sqrt(Math.max(0, 1 + k * k + 2 * k * cosBeta));
            double heelPressure = windUnits * apparent * sailLoad * Math.abs(lateral);
            double rawHeel = vessel.heelGain() * heelPressure;
            // A ballasted hull stiffens as it heels (righting moment grows): the
            // heel saturates well short of a knock-down.
            // A multihull hardly heels until a hull lifts, then quickly (Multihulls).
            double heelMagnitude = vessel.ballasted()
                ? BALLAST_HEEL_LIMIT * Math.tanh(rawHeel / BALLAST_HEEL_LIMIT)
                : vessel.multihull() ? Math.min(MAX_HEEL_DEG, Multihulls.heel(vessel, heelPressure))
                : Math.min(MAX_HEEL_DEG, rawHeel);
            double heelTarget = -Math.signum(lateral) * heelMagnitude;
            double newHeel = boat.getHeel() + (heelTarget - boat.getHeel()) * HEEL_RESPONSE;
            boat.setHeel(newHeel);
            if (vessel.ballasted() && Math.abs(newHeel) > BROACH_HEEL_DEG) {
                // Laid over, the rudder loses grip and the boat rounds up into the wind.
                double toward = Math.signum(signedDelta(windFrom, boat.getHeading()));
                double broach = BROACH_RATE * Math.min(1, (Math.abs(newHeel) - BROACH_HEEL_DEG) / 20);
                boat.setHeading(normalizeHeading(boat.getHeading() + toward * broach * DELTA_SECONDS));
            }
            boolean kiteCrash = vessel.needsKiteWind() && kiteUp
                && windUnits * sailLoad > VesselClass.KITE_OVERPOWER;
            if ((!vessel.ballasted() && Math.abs(newHeel) >= vessel.capsizeDeg()) || kiteCrash) {
                // Knocked down: laid flat, sails spilled, dead in the water.
                boat.setCapsized(true);
                boat.setCapsizedAt(now);
                boat.setSpeed(0);
                boat.setReversing(false);
                boat.setSailTrim(0);
                boat.setHeelLoad(0);
            }
            if (splash != null && !boat.isCapsized()) {
                if (Foils.capsizes(vessel, splash)) {
                    // Breached: the foil let go at full height - the Moth goes over, the cat pitchpoles.
                    boat.setCapsized(true);
                    boat.setCapsizedAt(now);
                    boat.setSpeed(0);
                    boat.setReversing(false);
                    boat.setSailTrim(0);
                    boat.setHeelLoad(0);
                } else if (Foils.BREACH.equals(splash)) {
                    Foils.nosedive(boat); // the big trimaran only buries its bows
                }
            }
        }

        repairInHarbours();
        detectCollisions(now);
        resolveGrounding(now);
        keepHullsInLake();
        handleBuoys(now);
        updateProjectiles(now);
    }

    private static boolean isBoard(BoatState boat) {
        return boat.getVessel().board();
    }

    /**
     * Angle (deg) between the bow and the apparent wind: the true wind (blowing
     * toward `windDir`) less 0.4 x the boat's own motion, the helm's model.
     */
    private static double apparentBeta(double windUnits, double windDir, BoatState boat) {
        double v = APPARENT_SPEED * boat.getSpeed() * (boat.isReversing() ? -1 : 1);
        double h = Math.toRadians(boat.getHeading());
        double w = Math.toRadians(windDir);
        double ax = windUnits * Math.cos(w) - v * Math.cos(h);
        double ay = windUnits * Math.sin(w) - v * Math.sin(h);
        double from = Math.hypot(ax, ay) < 1e-3 ? windDir + 180 : Math.toDegrees(Math.atan2(ay, ax)) + 180;
        return Math.abs(signedDelta(from, boat.getHeading()));
    }

    /**
     * The waves under a hull heading `headingRad` at `speed` through the water:
     * returns the change of that speed this tick (down a face she speeds up,
     * up the next she slows) and leaves the water's own velocity, which carries
     * her over the ground, in waveCarry[0..1].
     */
    private double rideWaves(BoatState boat, double headingRad, double speed) {
        // Flying on a foil the smaller waves pass under the hull: no push, no carry (service/Foils).
        double share = Foils.waveShare(boat, waveHeight());
        if (boat.isAirborne() || !Double.isFinite(speed) || share <= 0) {
            waveCarry[0] = 0;
            waveCarry[1] = 0;
            return 0;
        }
        double length = Math.max(0.3, 2 * boat.getVessel().collisionRadius());
        sea.carry(boat.getX(), boat.getY(), headingRad, length, speed, tickNow, seaDepths, waveCarry);
        if (share < 1) {
            waveCarry[0] *= share;
            waveCarry[1] *= share;
            waveCarry[2] *= share;
        }
        return waveCarry[2] * DELTA_SECONDS;
    }

    /**
     * Surfboard and foil board: the surfer's paddling, pop-up and ride are in
     * {@link Surfing}; here the board is moved over the lake (and held in it).
     */
    private void driveSurfer(BoatState boat) {
        boat.setKiteUp(false);
        boat.setAnchored(false);
        surfing.step(boat, sea, seaDepths, tickNow, DELTA_SECONDS);
        double nextX = boat.getX() + surfing.velocity[0] * DELTA_SECONDS;
        double nextY = boat.getY() + surfing.velocity[1] * DELTA_SECONDS;
        double travel = Math.atan2(surfing.velocity[1], surfing.velocity[0]);
        boat.setSpeed(boat.getSpeed() * lakeEdgeBrake(nextX, nextY, travel));
        boat.setX(clampAxis(nextX, worldWidth));
        boat.setY(clampAxis(nextY, worldHeight));
    }

    /** Water depth the waves feel at (x, y): the lake bed the clients draw, a lagoon much shallower. */
    private double seaDepth(double x, double y) {
        return SeaState.depthOf(terrain.heightAt(x, y), terrain.inShoal(x, y));
    }

    /** The sea for the clients: about once a second, at once when a wave system is born or dies. */
    private List<WaveSystemDto> seaToSend(long now) {
        if (sea.revision() == seaSentRevision && now - seaSentAt < SEA_RESEND_MS) {
            return null;
        }
        seaSentRevision = sea.revision();
        seaSentAt = now;
        return sea.snapshot();
    }

    /** Surface height (units) of the lake's sea at (x, y) now, as the clients draw it. */
    double seaHeightForTest(double x, double y) {
        return sea.heightAt(x, y, tickNow, seaDepths);
    }

    SeaState seaForTest() {
        return sea;
    }

    /**
     * Jet ski: a light planing hull pushed by a water jet. The throttle sets the
     * speed (quick to answer, slowed by a chop), the handlebar turns the jet -
     * so with the throttle closed it hardly steers at all, and at top speed it
     * only carves wide arcs. It leans into its turns, scrubs speed in them, has
     * no sails (the wind merely drifts it when it idles) and draws so little
     * that it rides over lagoon bars. A small anchor holds it at a quay.
     */
    private void driveJetSki(BoatState boat, double localDir) {
        VesselClass v = boat.getVessel();
        boat.setKiteUp(false);
        if (boat.isAnchored()) {
            boat.setSpeed(0);
            boat.setReversing(false);
            boat.setPlaning(false);
            boat.setHeel(boat.getHeel() * 0.85);
            return;
        }
        double throttle = clampFinite(boat.getThrottle(), -1, 1);
        double waves = waveHeight() * (terrain.inShoal(boat.getX(), boat.getY()) ? LAGOON_WAVES : 1.0);
        double chop = 1.0 - JET_WAVE_DRAG * Math.min(WAVE_DRAG_MAX_HEIGHT, waves);
        double target = throttle >= 0 ? throttle * v.maxSpeed() * chop : throttle * JET_REVERSE_SPEED;
        double speed = boat.isReversing() ? -boat.getSpeed() : boat.getSpeed();
        double response = v.speedResponse();
        if (target * speed < 0) {
            response *= JET_BRAKE_RESPONSE; // reverse bucket against the way she carries
        } else if (Math.abs(target) < Math.abs(speed)) {
            response *= JET_COAST_RESPONSE; // throttle eased: she glides on
        }
        speed += (target - speed) * response;

        // The jet both drives and steers: thrust gives authority, and even from
        // a standstill a burst of throttle swings the stern round.
        double steer = clampFinite(boat.getRudder(), -1, 1);
        double authority = JET_IDLE_STEER + (1 - JET_IDLE_STEER) * Math.abs(throttle);
        double way = Math.max(Math.min(1.0, Math.abs(speed) / TURN_SPEED_REF), 0.6 * Math.abs(throttle));
        double fast = clampFinite(1.15 - 0.09 * Math.abs(speed), 0.55, 1.0);
        double turn = v.turnGain() * steer * authority * way * fast;
        speed *= 1 - JET_TURN_SCRUB * Math.abs(steer) * authority * DELTA_SECONDS;
        speed = Math.max(-JET_REVERSE_SPEED, Math.min(v.maxSpeed(), speed));
        double nextHeading = normalizeHeading(boat.getHeading() + turn * DELTA_SECONDS);

        double headingRad = Math.toRadians(nextHeading);
        speed += rideWaves(boat, headingRad, speed);
        double nextX = boat.getX() + (Math.cos(headingRad) * speed + waveCarry[0]) * DELTA_SECONDS;
        double nextY = boat.getY() + (Math.sin(headingRad) * speed + waveCarry[1]) * DELTA_SECONDS;
        if (Math.abs(speed) < 0.3) {
            // Idling, it is just a small hull in the wind.
            double windRad = Math.toRadians(localDir);
            nextX += Math.cos(windRad) * BASE_DRIFT * JET_WINDAGE * DELTA_SECONDS;
            nextY += Math.sin(windRad) * BASE_DRIFT * JET_WINDAGE * DELTA_SECONDS;
        }
        speed *= lakeEdgeBrake(nextX, nextY, speed >= 0 ? headingRad : headingRad + Math.PI);
        boat.setHeading(nextHeading);
        boat.setSpeed(Math.abs(speed));
        boat.setReversing(speed < 0);
        boat.setX(clampAxis(nextX, worldWidth));
        boat.setY(clampAxis(nextY, worldHeight));
        boat.setPlaning(speed > JET_PLANE_SPEED);

        // Leans into the turn like a motorbike (+ = to starboard = a turn to starboard).
        double heelTarget = JET_LEAN_DEG * steer * authority * Math.min(1.0, Math.abs(speed) / 3.0);
        boat.setHeel(boat.getHeel() + (heelTarget - boat.getHeel()) * 0.15);
    }

    /**
     * The luxury motor yacht (drive in {@link MotorYacht}): a lever that stays
     * where it is put, rudders, a heavy planing hull; an anchor holds it at a quay.
     */
    private void driveMotorYacht(BoatState boat, double localDir) {
        boat.setKiteUp(false);
        if (boat.isAnchored()) {
            boat.setSpeed(0);
            boat.setReversing(false);
            boat.setPlaning(false);
            boat.setHeel(boat.getHeel() * 0.85);
            return;
        }
        double waves = weather.waveHeight() * (terrain.inShoal(boat.getX(), boat.getY()) ? LAGOON_WAVES : 1.0);
        double speed = MotorYacht.step(boat, clampFinite(boat.getThrottle(), -1, 1), clampFinite(boat.getRudder(), -1, 1),
            Math.min(WAVE_DRAG_MAX_HEIGHT, waves), DELTA_SECONDS);
        double headingRad = Math.toRadians(boat.getHeading());
        speed += rideWaves(boat, headingRad, speed);
        double nextX = boat.getX() + (Math.cos(headingRad) * speed + waveCarry[0]) * DELTA_SECONDS;
        double nextY = boat.getY() + (Math.sin(headingRad) * speed + waveCarry[1]) * DELTA_SECONDS;
        if (Math.abs(speed) < MotorYacht.IDLE_SPEED) {
            // Idling, the wind drifts the high superstructure.
            double windRad = Math.toRadians(localDir);
            nextX += Math.cos(windRad) * BASE_DRIFT * MotorYacht.WINDAGE * DELTA_SECONDS;
            nextY += Math.sin(windRad) * BASE_DRIFT * MotorYacht.WINDAGE * DELTA_SECONDS;
        }
        HullFootprint.edgeMargins(boat.getVessel(), headingRad, edgeMargins);
        speed *= lakeEdgeBrake(nextX, nextY, speed >= 0 ? headingRad : headingRad + Math.PI, edgeMargins);
        boat.setSpeed(Math.abs(speed));
        boat.setReversing(speed < 0);
        boat.setX(clampAxis(nextX, edgeMargins[0], worldWidth - edgeMargins[1]));
        boat.setY(clampAxis(nextY, edgeMargins[2], worldHeight - edgeMargins[3]));
    }

    /**
     * Windsurf and kite physics. No anchor: the rider stops by dropping the rig
     * (or parking the kite overhead) and then drifts in deep water or stands in
     * the shallows.
     *
     * <ul>
     *   <li>Kite: the kite moves on its wind window, a quarter sphere downwind of
     *       the rider. Power ~ (cos elevation x cos azimuth): most in the middle
     *       low down, none at the window edge or in the zenith. The bar (sailTrim)
     *       depowers. Travel needs the kite on the side the rider heads to.</li>
     *   <li>Windsurf: the sheet (sailTrim from the client) drives; board tilt
     *       (rudder) carves - strong when planing; raking the rig to the stern
     *       moves the centre of effort aft and luffs up, to the bow bears away.</li>
     * </ul>
     */
    private void sailBoard(BoatState boat, long now, double localDir, double localKnots, double waveDrag) {
        VesselClass v = boat.getVessel();
        boolean kite = v.kite();
        double windUnits = localKnots / KNOTS_PER_UNIT;
        double windFrom = localDir + 180.0;
        double heading = boat.getHeading();
        double beta = Math.abs(signedDelta(windFrom, heading));
        if (boat.isAirborne()) {
            flyBoard(boat, now, localDir, windUnits, kite);
            return;
        }
        double drive = 0;
        double turn = 0;
        double heelTarget = 0;
        double slope = 0;
        boolean planing = false;

        // Raising / dropping the rig follows the rider's wish, with a delay up.
        // On the sand the rig / kite simply lies there.
        boolean ashore = terrain.sdfAt(boat.getX(), boat.getY()) < 0;
        // A kite launches at the minimum wind but, once flying, stays up in lulls
        // down to ~70% of it (more easily high up, where it blows harder; book
        // s. 48) and drops only after a few seconds below that.
        boolean enoughWind = true;
        if (kite) {
            boolean flying = !boat.isRigDown();
            double gradient = (0.85 + 0.3 * Math.sin(Math.toRadians(boat.getKiteElevation()))) / 1.02;
            double minWind = Gear.launchKnots(boat, v.minWindKnots());
            double needed = flying ? minWind * KITE_KEEP_FRACTION / gradient : minWind;
            if (localKnots >= needed) {
                boat.setLowWindSince(0);
            } else if (!flying) {
                enoughWind = false;
            } else {
                if (boat.getLowWindSince() == 0) {
                    boat.setLowWindSince(now);
                }
                enoughWind = now - boat.getLowWindSince() < KITE_LULL_GRACE_MS;
            }
        }
        // Landing a kite: the rider first brings it to the edge of the window,
        // then lays it on the water (book s. 21, 33).
        boolean landingKite = kite && !boat.isRigWantedUp() && !boat.isRigDown() && enoughWind && !ashore
            && !boat.isAirborne() && !kiteAtLandingSpot(boat);
        if ((!boat.isRigWantedUp() && !landingKite) || !enoughWind || (ashore && !kite)) {
            boat.setRigDown(true);
            boat.setRigUpAt(0);
        } else if (boat.isRigDown()) {
            if (kite) {
                relaunchKite(boat, now, heading, localDir);
            } else if (boat.getRigUpAt() == 0) {
                // A big sail, and the cambered ones above all, is heavy to waterstart.
                double heavy = Math.max(0.7, Gear.ratio(boat)) * (Gear.cambered(boat) ? 1.4 : 1.0);
                boat.setRigUpAt(now + Math.round(RIG_RAISE_MS * heavy));
            } else if (now >= boat.getRigUpAt()) {
                boat.setRigDown(false);
                boat.setRigUpAt(0);
                if (v.wing() && (boat.getWingSize() <= 0 || boardStands(boat.getX(), boat.getY()))) {
                    // Launching (or back in the shallows by the beach): a wing for the wind.
                    boat.setWingSize(Foils.wingFor(localKnots));
                }
            }
        }
        boolean rigUp = !boat.isRigDown();

        // Feet on the ground (beach or shallows) with the rig down: walk the board.
        boolean onFoot = (!rigUp && (ashore || boardStands(boat.getX(), boat.getY()))) || (ashore && kite);
        boat.setWalking(onFoot);
        boat.setAshore(ashore);
        if (onFoot) {
            boat.setSwimming(false);
        }
        if (onFoot) {
            Foils.drop(boat);
            walkBoard(boat, ashore, kite, localDir, windUnits);
            return;
        }

        if (kite) {
            boat.setKiteUp(rigUp);
            double relNow = signedDelta(heading, localDir);
            if (rigUp) {
                if (boat.isKiteSending() && !boat.isJumpHeld()) {
                    boat.setKiteSending(false); // send aborted
                } else if (!boat.isKiteSending() && boat.getJumpLatch() > 0
                    && boat.getKiteElevation() < BoardJumps.POP_ELEVATION - 5) {
                    // Jump: send the kite quickly from 10/2 o'clock up to 12.
                    boat.setJumpLatch(0);
                    boat.setKiteSending(true);
                    boat.setSendQuality(BoardJumps.sendQuality(boat.getKiteAngle(), boat.getKiteElevation(), relNow));
                }
                // The window is set by the apparent wind: the true wind minus the
                // board's own motion turns it away from the direction of travel.
                double relRad = Math.toRadians(relNow);
                // Board speed and wind are in different units (HUD x4 vs x10): scale first.
                double vs = APPARENT_SPEED * boat.getSpeed();
                double turnDeg = Math.toDegrees(Math.atan2(-vs * Math.sin(relRad), windUnits - vs * Math.cos(relRad)));
                // Smoothed: the window follows the speed with some lag, which keeps the
                // speed / window / autopilot loop from oscillating.
                double shiftTarget = clampFinite(turnDeg, -APPARENT_WINDOW_MAX, APPARENT_WINDOW_MAX);
                boat.setKiteShift(boat.getKiteShift()
                    + (shiftTarget - boat.getKiteShift()) * Math.min(1, DELTA_SECONDS / APPARENT_LAG));
                double shift = boat.getKiteShift();
                // Where the kite parks: the edge of that window, deeper in with the bar
                // pulled in; flown right out to the edge to be landed. It eases there (a
                // relaunched kite starts out at the very edge), carrying a parked kite along.
                double parking = KiteFlight.parkingEdge(clampFinite(boat.getSailTrim(), 0, 1));
                double edgeTarget = landingKite ? KITE_LANDING_EDGE : parking;
                boat.setKiteEdge(moveToward(boat.getKiteEdge(), edgeTarget, KITE_EDGE_RATE * DELTA_SECONDS));
                double edge = boat.getKiteEdge();
                if (boat.isKiteSending()) {
                    // The send: a hard pull on the back hand, straight up to 12.
                    double fromAz = boat.getKiteAngle();
                    double fromEl = boat.getKiteElevation();
                    boat.setKiteAngle(moveToward(fromAz, 0, BoardJumps.SEND_RATE * DELTA_SECONDS));
                    boat.setKiteElevation(moveToward(fromEl, 90, BoardJumps.SEND_RATE * DELTA_SECONDS));
                    KiteFlight.followMove(boat, fromAz, fromEl, shift, DELTA_SECONDS);
                    boat.setKiteLaunching(false);
                } else {
                    // A kite in light wind is lazier.
                    double pace = kitePace(windUnits) * Gear.pace(boat);
                    boolean handsOn = Math.abs(boat.getKiteSteer()) > KITE_TAKEOVER_STEER;
                    if (handsOn) {
                        boat.setKiteLaunching(false);
                    }
                    boolean crashed;
                    if (landingKite) {
                        // Bring it down at the window edge on its current side.
                        double side = boat.getKiteAngle() - shift >= 0 ? 1 : -1;
                        boat.setKiteLaunching(false);
                        crashed = KiteFlight.flyTo(boat, windowSpot(shift, side * KITE_LANDING_AZ), KITE_LANDING_EL,
                            shift, edge, pace, DELTA_SECONDS);
                    } else if (boat.isZenith() || boat.isKiteAuto() || boat.isKiteLaunching()) {
                        // The autopilot parks it at the edge on the side we head to.
                        double targetAz = boat.isZenith() ? boat.getKiteAngle()
                            : windowSpot(shift, kiteSide(boat, shift) * parking);
                        // In a blow the autopilot flies higher, out of the power zone,
                        // before the pull gets dangerous.
                        double bar = 0.3 + 0.7 * clampFinite(boat.getSailTrim(), 0, 1);
                        double load = windUnits * bar * Gear.power(boat) / VesselClass.KITE_OVERPOWER;
                        double rideEl = KITE_RIDE_ELEVATION + 35 * clampFinite((load - 0.7) / 0.35, 0, 1);
                        // Safety: deep in the power zone near the overpower limit, take it up.
                        if (boat.getKitePull() > 0.85 * VesselClass.KITE_OVERPOWER) {
                            rideEl = Math.max(rideEl, 70);
                        }
                        double targetEl = boat.isZenith() ? 90 : rideEl;
                        crashed = KiteFlight.flyTo(boat, targetAz, targetEl, shift, edge, pace, DELTA_SECONDS);
                        if (boat.isKiteLaunching() && KiteFlight.isParked(boat, shift)
                            && KiteFlight.angleBetween(KiteFlight.position(targetAz, targetEl),
                                KiteFlight.position(boat.getKiteAngle(), boat.getKiteElevation())) < KITE_LAUNCH_DONE_DEG) {
                            boat.setKiteLaunching(false); // parked at its spot: the rider has it
                        }
                    } else {
                        crashed = KiteFlight.fly(boat, boat.getKiteSteer(), shift, edge, pace, DELTA_SECONDS);
                    }
                    if (crashed) {
                        // Flown into the water: it lies there until relaunched.
                        boat.setRigDown(true);
                        boat.setRigUpAt(0);
                        boat.setKiteUp(false);
                        rigUp = false;
                    }
                }
            } else {
                // In the water it lies where it fell, at the end of its lines.
                boat.setKiteSending(false);
                boat.setKiteLaunching(false);
                boat.setKiteShift(0);
                boat.setKiteElevation(moveToward(boat.getKiteElevation(), 0, KITE_CLIMB_RATE * DELTA_SECONDS));
                KiteFlight.settle(boat, 0);
            }
            double az = Math.toRadians(boat.getKiteAngle());
            double windowPower = rigUp ? kiteWindowPower(boat.getKiteAngle() - boat.getKiteShift(),
                boat.getKiteElevation()) : 0;
            double bar = 0.3 + 0.7 * clampFinite(boat.getSailTrim(), 0, 1);
            double rel = signedDelta(heading, localDir); // heading vs. downwind
            double match = Math.max(0, Math.cos(az - Math.toRadians(rel * KITE_LEAD)));
            drive = windowPower * bar * match * Gear.driveGain(boat);
            double power = windUnits * windowPower * bar * Gear.power(boat);
            // A loop's surge through the power zone passes; a pull that stays too strong does not.
            boat.setKitePull(boat.getKitePull() + (power - boat.getKitePull()) * Math.min(1, DELTA_SECONDS / KITE_PULL_LAG));
            if (boat.getKitePull() > VesselClass.KITE_OVERPOWER) {
                // Overpowered: the kite yanks the rider off the board.
                boat.setCapsized(true);
                boat.setCapsizedAt(now);
                boat.setSpeed(0);
                boat.setRigDown(true);
                boat.setKiteUp(false);
                boat.setKitePull(0);
                return;
            }
            if (boat.isKiteSending() && boat.getKiteElevation() >= BoardJumps.POP_ELEVATION
                && BoardJumps.kitePop(boat, now, windUnits * Gear.power(boat), bar)) {
                boat.setKiteSending(false);
                return; // airborne from the next tick
            }
            // The rider leans against the pull of the kite.
            double lateral = Math.sin(Math.toRadians(localDir + boat.getKiteAngle() - heading));
            heelTarget = -Math.signum(lateral) * Math.min(40, v.heelGain() * power * Math.abs(lateral));
        }
        // A lagoon is flat water behind its sand bar: hardly any waves.
        boolean lagoon = terrain.inShoal(boat.getX(), boat.getY());
        double waves = waveHeight() * (lagoon ? LAGOON_WAVES : 1.0);
        if (lagoon) {
            waveDrag = 1 - (1 - waveDrag) * LAGOON_WAVES;
        }
        if (!kite) {
            // The faces of the lake's own waves, the ones the client draws.
            sea.gradient(boat.getX(), boat.getY(), now, seaDepths, waveCarry);
            double rad = Math.toRadians(heading);
            double along = waveCarry[0] * Math.cos(rad) + waveCarry[1] * Math.sin(rad);
            slope = BoardJumps.rampSlope(along, Math.hypot(waveCarry[0], waveCarry[1]));
            boat.setRamp(BoardJumps.rampLevel(slope));
        }
        if (!kite && rigUp) {
            drive = clampFinite(boat.getSailTrim(), 0, 1);
            boolean camber = Gear.cambered(boat);
            if (v.wing()) {
                drive *= Foils.wingDrive(boat.getWingSize()); // the wing's size (3..7 m2)
            }
            // On skates nothing planes: the blades just glide. A big sail gets up on the plane in less wind.
            planing = v.planes() && localKnots >= Gear.planingKnots(boat, v.planingKnots())
                && beta >= 60 && beta <= 160 && drive >= 0.45;
            drive *= Gear.driveGain(boat);
            if (planing) {
                // A cambered sail is the more powerful one once planing.
                drive *= v.planingBoost() * (camber ? 1.06 : 1.0);
            }
            // Rig rake: to the stern (+) luffs toward the wind, to the bow (-) bears away.
            double towardWind = Math.signum(signedDelta(windFrom, heading));
            // Tilting the rig turns the board even with the sail flagging (uphauled).
            turn += RAKE_TURN_RATE * boat.getRake() * Math.max(RAKE_MIN_DRIVE, clampFinite(boat.getSailTrim(), 0, 1))
                * (planing ? 0.5 : 1.0) * towardWind * (camber ? 0.8 : 1.0);
            // The rider hangs off the boom and holds the rig up to a point; past
            // that (sheeted in too hard for the wind) the rig wins: catapult.
            double lateral = Math.sin(Math.toRadians(signedDelta(windFrom, heading)));
            // A bigger sail loads the rider more (a cambered one sits steadier in the gusts); so does a bigger wing.
            double load = windUnits * boat.getHeelLoad() * Math.abs(lateral) * Gear.power(boat) * (camber ? 0.9 : 1.0)
                * (v.wing() ? Foils.wingLoad(boat.getWingSize()) : 1.0);
            double lean = RIDER_LEAN_DEG * Math.min(1, load / RIDER_HOLD)
                + v.heelGain() * 2 * Math.max(0, load - RIDER_HOLD);
            heelTarget = -Math.signum(lateral) * Math.min(MAX_HEEL_DEG, lean);
        }

        // A foil board flies over the smaller waves, with little drag once up (service/Foils).
        waveDrag = 1 - (1 - waveDrag) * Foils.waveShare(boat, waves);
        double targetSpeed = windUnits * v.polar(beta) * v.speedScale() * drive * waveDrag
            * Foils.drive(boat, boat.getSpeed());
        // A board glides on when the pull eases (a kite passing over the top in a
        // change of side, a lull), instead of stopping dead - on skates far longer.
        double coast = frozen ? ICE_BOARD_COAST_RESPONSE : BOARD_COAST_RESPONSE;
        double response = targetSpeed < boat.getSpeed() ? v.speedResponse() * coast : v.speedResponse();
        double nextSpeed = boat.getSpeed() + (targetSpeed - boat.getSpeed()) * response;
        nextSpeed = Math.max(0, Math.min(v.maxSpeed(), nextSpeed));

        // Board steering: carving needs speed; a windsurfer carves mainly when planing.
        double rudderRad = Math.toRadians(boat.getRudder() * MAX_RUDDER_DEG);
        double flow = Math.min(1.0, nextSpeed / TURN_SPEED_REF);
        // Blades carve at any speed; a board flying on its foil banks into the turn. A cambered sail is heavy to gybe.
        double carve = kite || frozen ? 1.0 : (planing || boat.isFoiling() ? 1.0 : 0.35);
        turn += v.turnGain() * Math.sin(2 * rudderRad) * flow * carve * (Gear.cambered(boat) ? 0.85 : 1.0);
        // Slow or stopped, the rider pivots the board with the feet (or swims it
        // round): never stuck head to wind.
        turn += BOARD_PIVOT_RATE * clampFinite(boat.getRudder(), -1, 1) * (1 - flow);
        if (kite && !boat.isKiteSending()) {
            // While the kite is being sent the rider holds the edge until the pop.
            BoardJumps.loadEdge(boat, signedDelta(heading, localDir), turn, nextSpeed, rigUp);
        }
        double nextHeading = normalizeHeading(heading + turn * DELTA_SECONDS);

        double headingRad = Math.toRadians(nextHeading);
        nextSpeed += rideWaves(boat, headingRad, nextSpeed);
        double nextX = boat.getX() + (Math.cos(headingRad) * nextSpeed + waveCarry[0]) * DELTA_SECONDS;
        double nextY = boat.getY() + (Math.sin(headingRad) * nextSpeed + waveCarry[1]) * DELTA_SECONDS;
        // No anchor: in deep water rider + rig drift downwind; in the shallows the
        // rider stands on the bottom.
        boolean standing = boardStands(nextX, nextY);
        boolean swimming = !rigUp && !standing;
        boat.setSwimming(swimming);
        if (swimming) {
            // Deep water, rig / kite in the water: swim with the board (book p. 52, 54).
            double stroke = boat.getWalkInput();
            double swim = SWIM_SPEED * (stroke >= 0 ? stroke : stroke * 0.6);
            nextX += Math.cos(headingRad) * swim * DELTA_SECONDS;
            nextY += Math.sin(headingRad) * swim * DELTA_SECONDS;
        }
        if (!standing) {
            double windRad = Math.toRadians(localDir);
            double drift = nextSpeed < 0.3 ? BOARD_DRIFT : BASE_DRIFT;
            nextX += Math.cos(windRad) * drift * DELTA_SECONDS;
            nextY += Math.sin(windRad) * drift * DELTA_SECONDS;
        } else if (!rigUp) {
            nextSpeed *= 0.8; // standing next to the board
        }
        nextSpeed *= lakeEdgeBrake(nextX, nextY, headingRad);
        // Foil boards: pumped up in rhythm (the pump key; the windfoil and the
        // wingfoil the jump key too - the kite's is its jump), then take-off,
        // ride height, landing and splash-downs (service/Foils).
        String splash = null;
        if (v.foil()) {
            boolean stroke = v.pumps() && Foils.pumpPressed(boat);
            if (!kite && v.pumps() && boat.getJumpLatch() > 0) {
                boat.setJumpLatch(0);
                stroke = true;
            }
            if (stroke && rigUp) {
                nextSpeed = Math.min(v.maxSpeed(), nextSpeed + Foils.pump(boat, now, nextSpeed, drive));
            }
            double pitch = kite ? 0 : boat.getRake();
            splash = Foils.fly(boat, nextSpeed, turn, pitch, rigUp && !frozen, !standing, DELTA_SECONDS, now);
            nextSpeed *= Foils.kept(v, splash);
        }
        boat.setHeading(nextHeading);
        boat.setSpeed(nextSpeed);
        boat.setX(clampAxis(nextX, worldWidth));
        boat.setY(clampAxis(nextY, worldHeight));
        boat.setPlaning(!frozen && (planing || (kite && rigUp && nextSpeed > 2.0)) && !boat.isFoiling());
        if (Foils.capsizes(v, splash)) {
            // Breached: the foil let go at full height and the rider is thrown off.
            boat.setCapsized(true);
            boat.setCapsizedAt(now);
            boat.setSpeed(0);
            boat.setRigDown(true);
            if (kite) {
                boat.setKiteUp(false);
                boat.setKitePull(0);
            }
            return;
        }

        double newHeel = boat.getHeel() + (heelTarget - boat.getHeel()) * HEEL_RESPONSE;
        boat.setHeel(newHeel);
        if (!kite && Math.abs(newHeel) >= v.capsizeDeg()) {
            // Catapult: thrown over the rig.
            boat.setCapsized(true);
            boat.setCapsizedAt(now);
            boat.setSpeed(0);
            boat.setRigDown(true);
            return;
        }
        if (!kite && !frozen && rigUp && boat.getJumpLatch() > 0 && nextSpeed >= BoardJumps.WS_MIN_SPEED
            && drive > 0.2 && !v.pumps()) { // (no wave to pop off on the ice; a foil board pumps instead)
            // Pop the tail: off the wave face if there is one, else a chop hop.
            boat.setJumpLatch(0);
            BoardJumps.windsurfPop(boat, now, slope, waves, heading, localDir);
            return;
        }
        if (boat.getJumpLatch() > 0) {
            boat.setJumpLatch(boat.getJumpLatch() - 1);
        }
    }

    /**
     * On foot: A/D turn on the spot, W/S walk forward / back. The rider can walk
     * along beaches and sand spits and wade through the shallows, but not climb
     * the hills inland; stepping off the shelf into deep water means swimming
     * (the board drifts again).
     */
    private void walkBoard(BoatState boat, boolean ashore, boolean kite, double localDir, double windUnits) {
        double heading = normalizeHeading(boat.getHeading()
            + WALK_TURN_RATE * clampFinite(boat.getRudder(), -1, 1) * DELTA_SECONDS);
        double walk = boat.getWalkInput();
        double pace = (ashore || frozen ? WALK_SPEED : WADE_SPEED) * (walk >= 0 ? walk : walk * 0.6);
        double rad = Math.toRadians(heading);
        double nx = boat.getX() + Math.cos(rad) * pace * DELTA_SECONDS;
        double ny = boat.getY() + Math.sin(rad) * pace * DELTA_SECONDS;
        boolean uphill = terrain.sdfAt(nx, ny) < 0 && terrain.heightAt(nx, ny) >= BEACH_WALK_HEIGHT;
        if (!uphill && nx > 0.5 && ny > 0.5 && nx < worldWidth - 0.5 && ny < worldHeight - 0.5) {
            boat.setX(nx);
            boat.setY(ny);
        } else {
            pace = 0;
        }
        boat.setHeading(heading);
        boat.setSpeed(Math.abs(pace));
        boat.setPlaning(false);
        boat.setHeel(boat.getHeel() * 0.8);
        boat.setEdge(0);
        boat.setRamp(0);
        if (kite && !boat.isRigDown()) {
            flyKiteOnFoot(boat, localDir, windUnits);
        } else if (kite) {
            boat.setKiteUp(false);
            boat.setKiteSending(false);
            boat.setKiteLaunching(false);
            boat.setKiteShift(0);
            boat.setKiteElevation(moveToward(boat.getKiteElevation(), 0, KITE_CLIMB_RATE * DELTA_SECONDS));
            KiteFlight.settle(boat, 0);
        }
        if (boat.getJumpLatch() > 0) {
            boat.setJumpLatch(boat.getJumpLatch() - 1);
        }
    }

    /**
     * Relaunching a kite from the water (book s. 32): it lies at the end of its
     * lines where it fell; the rider pulls one back line and it slides along the
     * surface to the edge of the window - on its own side when it lies well off
     * to one, else on the side we head to - rises there and is flown calmly up to
     * its riding spot.
     */
    private void relaunchKite(BoatState boat, long now, double heading, double localDir) {
        if (boat.getRigUpAt() == 0) {
            boat.setRigUpAt(now + KITE_RELAUNCH_MIN_MS);
        }
        double shift = boat.getKiteShift();
        double rel = boat.getKiteAngle() - shift;
        double travel = signedDelta(heading, localDir);
        double side = Math.abs(rel) > 20 ? Math.signum(rel) : travel >= 0 ? 1 : -1;
        double spot = windowSpot(shift, side * KITE_RELAUNCH_AZ);
        boat.setKiteAngle(moveToward(boat.getKiteAngle(), spot, KITE_RELAUNCH_SLIDE * DELTA_SECONDS));
        boat.setKiteElevation(moveToward(boat.getKiteElevation(), 0, KITE_CLIMB_RATE * DELTA_SECONDS));
        if (now >= boat.getRigUpAt() && Math.abs(boat.getKiteAngle() - spot) < 1.0) {
            boat.setRigDown(false);
            boat.setRigUpAt(0);
            boat.setKiteElevation(KiteFlight.WATER_EL + 3);
            boat.setKiteEdge(Math.min(KITE_LANDING_EDGE, Math.abs(spot - shift)));
            KiteFlight.settle(boat, shift);
            boat.setKitePull(0);
            boat.setKiteLaunching(true);
        }
    }

    /** True azimuth of a spot {@code relDeg} off the apparent downwind (window turned by {@code shift}). */
    private static double windowSpot(double shift, double relDeg) {
        return clampFinite(shift + relDeg, -KiteFlight.MAX_AZIMUTH, KiteFlight.MAX_AZIMUTH);
    }

    /** The side of the window the autopilot parks the kite on: the one we head to (the rider's pick). */
    private static double kiteSide(BoatState boat, double shift) {
        double pos = boat.getKitePosTarget();
        if (Math.abs(pos) > 0.02) {
            return Math.signum(pos);
        }
        return boat.getKiteAngle() - shift >= 0 ? 1 : -1;
    }

    /**
     * Kite pull at a window spot (azimuth vs. the apparent downwind): about 0.65
     * parked at the edge of the window at the riding height (a parked kite pulls:
     * that is how one rides; more with the bar in, which parks it deeper), up to
     * 1.6 deep in the power zone, nothing overhead (the lines pull straight up);
     * a little more higher up, where it blows harder (wind gradient).
     */
    private static double kiteWindowPower(double azimuthDeg, double elevationDeg) {
        double el = Math.toRadians(clampFinite(elevationDeg, 0, 90));
        double depth = Math.max(0, Math.cos(Math.toRadians(azimuthDeg)));
        double level = Math.pow(Math.cos(el) / Math.cos(Math.toRadians(KITE_RIDE_ELEVATION)), 1.2);
        double gradient = (0.85 + 0.3 * Math.sin(el)) / 1.02;
        return Math.min(KITE_POWER_ZONE_MAX, level * gradient * (KITE_PULL_EDGE + KITE_PULL_ZONE * Math.pow(depth, 1.5)));
    }

    /**
     * Kite up while the rider is on the sand (like landkiting): the kite keeps
     * flying (bar steering, or the autopilot parks it at 12); a kite pulling hard
     * drags the rider downwind along the beach.
     */
    private void flyKiteOnFoot(BoatState boat, double localDir, double windUnits) {
        boat.setKiteUp(true);
        boat.setKiteSending(false);
        boat.setKiteShift(0); // standing: the true wind is the apparent wind
        if (Math.abs(boat.getKiteSteer()) > KITE_TAKEOVER_STEER) {
            boat.setKiteLaunching(false);
        }
        double parking = KiteFlight.parkingEdge(clampFinite(boat.getSailTrim(), 0, 1));
        boat.setKiteEdge(moveToward(boat.getKiteEdge(), parking, KITE_EDGE_RATE * DELTA_SECONDS));
        boolean crashed;
        if (boat.isZenith() || boat.isKiteAuto() || boat.isKiteLaunching()) {
            // On land: park it overhead (a launch on the beach ends at 12).
            crashed = KiteFlight.flyTo(boat, boat.getKiteAngle(), 90, 0, boat.getKiteEdge(),
                kitePace(windUnits) * Gear.pace(boat), DELTA_SECONDS);
            if (boat.getKiteElevation() >= 78) {
                boat.setKiteLaunching(false);
            }
        } else {
            crashed = KiteFlight.fly(boat, boat.getKiteSteer(), 0, boat.getKiteEdge(), kitePace(windUnits) * Gear.pace(boat), DELTA_SECONDS);
        }
        if (crashed) {
            boat.setRigDown(true);
            boat.setRigUpAt(0);
            boat.setKiteUp(false);
            return;
        }
        double power = kiteWindowPower(boat.getKiteAngle() - boat.getKiteShift(), boat.getKiteElevation());
        double pull = windUnits * power * Gear.power(boat) * (0.3 + 0.7 * clampFinite(boat.getSailTrim(), 0, 1));
        if (pull > BEACH_DRAG_PULL) {
            double rad = Math.toRadians(localDir + boat.getKiteAngle());
            double drag = 0.3 * (pull - BEACH_DRAG_PULL);
            double nx = boat.getX() + Math.cos(rad) * drag * DELTA_SECONDS;
            double ny = boat.getY() + Math.sin(rad) * drag * DELTA_SECONDS;
            if (!(terrain.sdfAt(nx, ny) < 0 && terrain.heightAt(nx, ny) >= BEACH_WALK_HEIGHT)) {
                boat.setX(clampAxis(nx, worldWidth));
                boat.setY(clampAxis(ny, worldHeight));
            }
        }
    }

    /** How briskly a kite moves on its window: lazier in light wind. */
    private static double kitePace(double windUnits) {
        return clampFinite(windUnits / 2.5, 0.7, 1.15);
    }

    /** Low at the edge of the (apparent) window: there it can be laid on the water. */
    private static boolean kiteAtLandingSpot(BoatState boat) {
        boolean out = Math.abs(boat.getKiteAngle() - boat.getKiteShift()) >= KITE_LANDING_AZ - 6
            || Math.abs(boat.getKiteAngle()) >= KiteFlight.MAX_AZIMUTH - 2;
        return out && boat.getKiteElevation() <= KITE_LANDING_EL + 6;
    }

    /** Deep water drifts a board; here the rider can stand on the bottom. On the ice: everywhere. */
    private boolean boardStands(double x, double y) {
        return frozen || terrain.sdfAt(x, y) < BOARD_STAND_SDF || terrain.heightAt(x, y) > BOARD_STAND_DEPTH;
    }

    /**
     * A board in the air: no steering, momentum carries it on and a kite drags
     * it a little downwind; height, kite and pitch follow {@link BoardJumps}.
     */
    private void flyBoard(BoatState boat, long now, double localDir, double windUnits, boolean kite) {
        boat.setJumpLatch(0);
        double fromAz = boat.getKiteAngle();
        double fromEl = boat.getKiteElevation();
        double rel = signedDelta(boat.getHeading(), localDir);
        BoardJumps.Landing landing = kite
            ? BoardJumps.flyKite(boat, rel, windUnits, KITE_EDGE_DEG, KITE_LEAD)
            : BoardJumps.flyWindsurf(boat, windUnits);
        if (kite) {
            // In the air the kite is moved by the jump itself (held at 12, then redirected).
            boat.setKiteLaunching(false);
            KiteFlight.followMove(boat, fromAz, fromEl, boat.getKiteShift(), DELTA_SECONDS);
        }
        double speed = boat.getSpeed() * (1 - 0.12 * DELTA_SECONDS);
        double hr = Math.toRadians(boat.getHeading());
        double wr = Math.toRadians(localDir);
        double carry = (kite ? 0.10 : 0.03) * windUnits;
        boat.setSpeed(speed);
        boat.setX(clampAxis(boat.getX() + (Math.cos(hr) * speed + Math.cos(wr) * carry) * DELTA_SECONDS, worldWidth));
        boat.setY(clampAxis(boat.getY() + (Math.sin(hr) * speed + Math.sin(wr) * carry) * DELTA_SECONDS, worldHeight));
        boat.setHeel(boat.getHeel() * 0.9);
        if (landing != null && frozen) {
            // Hard ice, not water: dropping in fast hurts.
            landing = IceSailing.onIce(landing, -boat.getJumpVz());
        }
        if (landing != null) {
            BoardJumps.land(boat, now, landing);
            if (frozen && landing.crashed()) {
                applyDamage(boat, ICE_FALL_DAMAGE, now, null);
            }
        }
    }

    private static double moveToward(double value, double target, double step) {
        if (Math.abs(target - value) <= step) {
            return target;
        }
        return value + Math.signum(target - value) * step;
    }

    private void respawn(BoatState boat) {
        // Aircraft start from their landing sites (none on this lake: off a harbour, on their floats).
        double[] site = boat.getVessel().aircraft() ? air.spawn(boat, weather.baseDirection()) : null;
        double[] surfSpawn = boat.getVessel().surf() ? surfSpawn() : null;
        double[] spot = site != null ? site : surfSpawn != null ? surfSpawn : isBoard(boat) ? boardSpawn(boat) : harbourSpawn(boat);
        boat.setX(spot[0]);
        boat.setY(spot[1]);
        boat.setHeading(site != null ? site[2] : surfSpawn != null ? surfSpawn[2]
            : ThreadLocalRandom.current().nextDouble() * 360.0);
        boat.setSpeed(0);
        boat.setRudder(0);
        boat.setSailTrim(0);
        boat.setAnchored(!isBoard(boat) && !boat.getVessel().surf());
        boat.setHealth(100);
        boat.setSunk(false);
        boat.setHeel(0);
        boat.setCapsized(false);
        boat.setRigDown(true);
        boat.setRigWantedUp(false);
        boat.setRigUpAt(0);
        boat.setZenith(false);
        boat.setRake(0);
        boat.setKiteAngle(0);
        boat.setKiteElevation(0);
        BoardJumps.reset(boat);
        Gear.pickIfNeeded(boat, weather.headlineKnots());
        Surfing.reset(boat);
        Foils.reset(boat);
        boat.setWalking(false);
        boat.setAshore(false);
        boat.setSwimming(false);
        boat.setWindSide(0);
        boat.setWalkInput(0);
        boat.setKiteHeading(0);
        boat.setKiteSteer(0);
        boat.setKiteShift(0);
        boat.setKiteSpeed(0);
        boat.setKiteTurnRate(0);
        boat.setKiteBarTilt(0);
        boat.setKiteEdge(KiteFlight.parkingEdge(0.6));
        boat.setKitePull(0);
        boat.setKiteLaunching(false);
        boat.setReversing(false);
        boat.setPlaning(false);
        boat.setEngineDown(false);
        boat.setEngineOn(false);
        boat.setThrottle(0);
        Aircraft.reset(boat);
        if (boat.getVessel().aircraft()) {
            boat.setAnchored(false);
            air.settle(boat);
        }
        // Fresh life starts peaceful: bots ignore the player again until struck.
        boat.setProvoked(false);
    }

    /**
     * Moves a craft {@link #respawn} has just launched to where the player was,
     * on the same heading, if it fits there: inside the lake, its whole hull in
     * water deep enough for its draught (a keel not on a lagoon shoal); an
     * aircraft sits there on its floats. Returns false, leaving it where
     * respawn put it, when it does not fit.
     */
    private boolean launchHere(BoatState boat, double x, double y, double heading) {
        if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(heading)
            || x <= 1 || y <= 1 || x >= worldWidth - 1 || y >= worldHeight - 1) {
            return false;
        }
        double fromX = boat.getX();
        double fromY = boat.getY();
        double fromHeading = boat.getHeading();
        boat.setX(x);
        boat.setY(y);
        boat.setHeading(heading);
        VesselClass v = boat.getVessel();
        boolean fits = v.aircraft()
            ? terrain.sdfAt(x, y) >= HERE_CLEARANCE
            : HullFootprint.deepest(boat, v.shallowDraft() ? terrain : keelTerrain)[2] >= HERE_CLEARANCE;
        if (!fits) {
            boat.setX(fromX);
            boat.setY(fromY);
            boat.setHeading(fromHeading);
            return false;
        }
        if (v.aircraft()) {
            air.settle(boat); // on its floats, where it now is
        }
        return true;
    }

    private void detectCollisions(long now) {
        var entries = new ArrayList<>(boats.values());
        for (int i = 0; i < entries.size(); i++) {
            for (int j = i + 1; j < entries.size(); j++) {
                BoatState a = entries.get(i);
                BoatState b = entries.get(j);
                if (a.isSunk() || b.isSunk() || a.getJumpZ() > 1.0 || b.getJumpZ() > 1.0
                    || Aircraft.aloft(a) || Aircraft.aloft(b)) {
                    continue;
                }
                double dx = b.getX() - a.getX();
                double dy = b.getY() - a.getY();
                double distance = Math.sqrt(dx * dx + dy * dy);
                double reach = a.getVessel().collisionRadius() + b.getVessel().collisionRadius();
                if (distance >= reach) {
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

                double overlap = reach - distance;
                double push = overlap / 2.0 + 0.01; // fully separate, small bias so they don't stick
                a.setX(a.getX() - nx * push);
                a.setY(a.getY() - ny * push);
                b.setX(b.getX() + nx * push);
                b.setY(b.getY() + ny * push);

                // Direction of motion: along the bow, or the other way when going astern.
                double aSign = a.isReversing() ? -1.0 : 1.0;
                double bSign = b.isReversing() ? -1.0 : 1.0;
                double afx = Math.cos(Math.toRadians(a.getHeading())) * aSign;
                double afy = Math.sin(Math.toRadians(a.getHeading())) * aSign;
                double bfx = Math.cos(Math.toRadians(b.getHeading())) * bSign;
                double bfy = Math.sin(Math.toRadians(b.getHeading())) * bSign;
                double avx = afx * a.getSpeed();
                double avy = afy * a.getSpeed();
                double bvx = bfx * b.getSpeed();
                double bvy = bfy * b.getSpeed();
                double closing = (avx - bvx) * nx + (avy - bvy) * ny;

                // Solid hulls: cancel the part of each boat's motion that drives
                // it into the other (n points from a to b), so the boats stop
                // against each other instead of sailing through like sponges.
                double aInto = afx * nx + afy * ny; // a heading (or backing) toward b
                if (aInto > 0) {
                    a.setSpeed(a.getSpeed() * Math.max(0.0, 1.0 - aInto));
                }
                double bInto = -(bfx * nx + bfy * ny); // b heading (or backing) toward a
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
                // What a hull takes depends on what hits it: a jet ski barely dents a yacht.
                applyDamage(a, COLLISION_DAMAGE_SCALE * closing * aFactor * b.getVessel().ramWeight(), now,
                    b.getBoatId());
                applyDamage(b, COLLISION_DAMAGE_SCALE * closing * bFactor * a.getVessel().ramWeight(), now,
                    a.getBoatId());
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
                if (boat.isSunk() || boat.getBoatId().equals(p.ownerId) || boat.getJumpZ() > 1.5
                    || Aircraft.aloft(boat)) {
                    continue;
                }
                double dx = boat.getX() - p.x;
                double dy = boat.getY() - p.y;
                double hitR = boat.getVessel().hitRadius();
                if (dx * dx + dy * dy < hitR * hitR) {
                    BoatState shooter = boats.get(p.ownerId);
                    double damage = shooter == null ? 16.0 : shooter.getVessel().projectileDamage();
                    applyDamage(boat, damage, now, p.ownerId);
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
        boat.setLastDamagedAt(now);
        // Health stays a percentage; tougher hulls take proportionally less.
        double next = boat.getHealth() - amount * boat.getVessel().damageFactor();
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
        List<LightningDto> strikes = strikesToSend.isEmpty() ? null : List.copyOf(strikesToSend);
        strikesToSend.clear();
        long wall = System.currentTimeMillis(); // the guns' clock (see fireNow)
        return SimulationSnapshotDto.builder()
            .serverTime(now)
            .windDirection(round3(weather.baseDirection()))
            .windStrength(round3(weather.headlineKnots()))
            .boats(boats.values().stream().map(boat -> {
                VesselClass v = boat.getVessel();
                boolean board = isBoard(boat);
                boolean kite = v.kite();
                boolean windsurf = v.windsurf();
                boolean engine = v.hasEngine();
                boolean jet = v.motorOnly();
                boolean flier = v.aircraft();
                boolean surfer = v.surf();
                boolean surfNote = surfer && boat.getSurfNote() != null && now - boat.getSurfNoteAt() <= Surfing.NOTE_MS;
                // The bar as it is held: the rider's own tilt, or what the autopilot applies.
                double barTilt = clampFinite(boat.getKiteBarTilt(), -1, 1);
                long lock = Math.max(0, VESSEL_SWITCH_LOCK_MS - (now - boat.getLastDamagedAt()));
                long reload = v.armed() ? Math.max(0, reloadMs(boat) - (wall - boat.getLastFireAt())) : 0;
                boolean jumped = board && boat.getLastJumpHeight() > 0;
                return BoatStateDto.builder()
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
                    .windDir(round1(boat.getWindDir()))
                    .windKnots(round1(boat.getWindKnots()))
                    .repairing(boat.isRepairing() ? Boolean.TRUE : null)
                    .vessel(v.id())
                    .planing(boat.isPlaning() ? Boolean.TRUE : null)
                    .kiteUp(kite ? boat.isKiteUp() : null)
                    .vesselLockMs(lock > 0 ? lock : null)
                    .kiteAngle(kite ? round1(boat.getKiteAngle()) : null)
                    .kiteElevation(kite ? round1(boat.getKiteElevation()) : null)
                    .kiteZenith(kite ? boat.getKiteElevation() >= 80 : null)
                    .rigDown(board ? boat.isRigDown() : null)
                    .rake(windsurf ? round2(boat.getRake()) : null)
                    .airborne(board ? boat.isAirborne() : null)
                    .jumpHeight(board && boat.isAirborne() ? round2(boat.getJumpZ()) : null)
                    .jumpPitch(windsurf && boat.isAirborne() ? round1(boat.getJumpPitch()) : null)
                    .ramp(windsurf ? round2(boat.getRamp()) : null)
                    .edge(kite ? round2(boat.getEdge()) : null)
                    .landing(now - boat.getLandingAt() < BoardJumps.LANDING_SHOW_MS ? boat.getLastLanding() : null)
                    .lastJumpHeight(jumped ? round1(boat.getLastJumpHeight()) : null)
                    .lastJumpAir(jumped ? round1(boat.getLastJumpAir()) : null)
                    .bestJump(board && boat.getBestJump() > 0 ? round1(boat.getBestJump()) : null)
                    .walking(board ? boat.isWalking() : null)
                    .ashore(board && boat.isAshore() ? Boolean.TRUE : null)
                    .swimming(board && boat.isSwimming() ? Boolean.TRUE : null)
                    .kiteHeading(kite ? round1(boat.getKiteHeading()) : null)
                    .kiteSteer(kite ? round2(barTilt) : null)
                    .kiteWindowShift(kite ? round1(boat.getKiteShift()) : null)
                    .engineDown(engine ? boat.isEngineDown() : null)
                    .engineOn(engine ? boat.isEngineOn() : null)
                    // Signed: astern < 0 (the wash is thrown forward), for the outboard while it runs.
                    .throttle(jet ? Double.valueOf(round2(boat.getThrottle()))
                        : engine && boat.isEngineOn() ? round2(boat.getThrottle()) : null)
                    .reversing(boat.isReversing() && boat.getSpeed() > 0 ? Boolean.TRUE : null)
                    .crew(crew.membersOf(boat.getBoatId()))
                    .reloadMs(reload > 0 ? reload : null)
                    .foresail(boat.getForesail() == Foresail.JIB ? null : boat.getForesail().id())
                    .winged(boat.isWinged() ? Boolean.TRUE : null)
                    .switchStance(boat.isSwitchStance() ? Boolean.TRUE : null)
                    .gearIdx(Gear.has(boat.getVessel()) ? Gear.indexOf(boat) : null)
                    .gearSize(Gear.has(boat.getVessel()) ? Gear.area(boat) : null)
                    .gearFoil(Gear.foilKite(boat) ? Boolean.TRUE : null)
                    // Aircraft: height above what is below them, climb, airspeed, flight state.
                    .altitude(flier ? round1(Math.max(0, boat.getAltitude() - air.ground(boat.getX(), boat.getY())))
                        : null)
                    .climb(flier ? round1(boat.getClimb()) : null)
                    .airspeed(flier ? round2(boat.getAirspeed()) : null)
                    .flying(flier ? boat.isFlying() : null)
                    .onWater(flier && boat.isOnWater() ? Boolean.TRUE : null)
                    .power(flier ? round2(boat.getPower()) : null)
                    .pitch(flier ? round1(boat.getPitch()) : null)
                    .stalled(flier && boat.isStalled() ? Boolean.TRUE : null)
                    .heat(v == VesselClass.BALLOON ? round2(boat.getHeat()) : null)
                    .wing(v == VesselClass.PARAGLIDER || v == VesselClass.PARAMOTOR ? round2(boat.getWing()) : null)
                    .surf(surfer ? boat.getSurfState() : null)
                    .surfWave(surfer && !Double.isNaN(boat.getSurfWave()) ? round2(boat.getSurfWave()) : null)
                    .surfHeight(surfer ? round2(boat.getSurfHeightM()) : null)
                    .surfCatch(surfer && Surfing.PADDLE.equals(boat.getSurfState()) ? round2(boat.getSurfCatch()) : null)
                    .foilHeight(v == VesselClass.FOILSURFING ? round2(boat.getFoilLift() * Surfing.FOIL_HEIGHT_M) : null)
                    .surfNote(surfNote ? boat.getSurfNote() : null)
                    .surfPump(v == VesselClass.FOILSURFING && now - boat.getPumpAt() < 700 ? round2(boat.getPumpEfficiency()) : null)
                    // Foiling craft: up on the foil, the height it flies at, a splash-down, a pump stroke.
                    .foiling(v.foil() && boat.isFoiling() ? Boolean.TRUE : null)
                    .rideHeight(v.foil() && boat.getRideHeight() > 0.005 ? round2(boat.getRideHeight()) : null)
                    .splashdown(v.foil() && boat.getSplashdown() != null
                        && now - boat.getSplashdownAt() < Foils.SPLASH_SHOW_MS ? boat.getSplashdown() : null)
                    .pumping(v.pumps() && now - boat.getPumpAt() < Foils.PUMP_SHOW_MS ? Boolean.TRUE : null)
                    .wingSize(v.wing() && boat.getWingSize() > 0 ? round1(boat.getWingSize()) : null)
                    .surfDir(surfer && !Double.isNaN(boat.getSurfDir()) ? (double) Math.round(boat.getSurfDir()) : null)
                    // Stamped on the wall clock when applied (applyPendingInput): read it the same way.
                    .vesselNote(boat.getVesselNote() != null && System.currentTimeMillis() - boat.getVesselNoteAt() < VESSEL_NOTE_MS
                        ? boat.getVesselNote() : null)
                    .build();
            }).toList())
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
            .lightning(strikes)
            .season(season)
            .sea(seaToSend(now))
            .build();
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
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

    // Clamp a world coordinate to [lo, hi] (a big hull's centre: its outline stays inside the lake).
    private static double clampAxis(double value, double lo, double hi) {
        if (lo > hi) {
            return (lo + hi) / 2; // narrower than the hull: keep it in the middle
        }
        return value < lo ? lo : (value > hi ? hi : value);
    }

    /**
     * The edge of the lake: a craft heading out through it loses the way it
     * carried into the edge and slides along it; one that is only pushed against
     * it (wind drift, leeway) keeps its speed, so it can always sail off again.
     * Killing the speed outright pinned boards to the leeward edge for good: the
     * drift held them there and the only course away lies in the no-go zone.
     *
     * @param travelRad direction of travel, radians
     * @return factor for the speed this tick (1 = unaffected)
     */
    private double lakeEdgeBrake(double nextX, double nextY, double travelRad) {
        return lakeEdgeBrake(nextX, nextY, travelRad, NO_MARGINS);
    }

    /** The same for a hull whose outline reaches {@code m} = {-x, +x, -y, +y} from its centre. */
    private double lakeEdgeBrake(double nextX, double nextY, double travelRad, double[] m) {
        double cos = Math.cos(travelRad);
        double sin = Math.sin(travelRad);
        double keep = 1.0;
        if ((nextX < m[0] && cos < 0) || (nextX > worldWidth - m[1] && cos > 0)) {
            keep = Math.min(keep, Math.max(LAKE_EDGE_BRAKE, Math.abs(sin)));
        }
        if ((nextY < m[2] && sin < 0) || (nextY > worldHeight - m[3] && sin > 0)) {
            keep = Math.min(keep, Math.max(LAKE_EDGE_BRAKE, Math.abs(cos)));
        }
        return keep;
    }

    private static final double[] NO_MARGINS = {0, 0, 0, 0};

    // ---- AI bots ----------------------------------------------------------

    // Keep bot numbers at ~50% of the lake population: one bot per human, capped.
    private void maintainBots(long now) {
        int humans = humanBoats(); // one bot per boat on the water: crew ride along
        int bots = boats.size() - humans;
        if (!botsEnabled || humans == 0) {
            if (bots > 0) {
                removeAllBots();
            }
            return;
        }
        int desired = Math.min(archipelago ? hugeBotMax() : BOT_MAX, humans);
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
        double roll = ThreadLocalRandom.current().nextDouble();
        // Frozen lake: the bots' iceboats (the ice counterparts of the same mix).
        boat.setVessel((roll < 0.6 ? VesselClass.SLOOP : roll < 0.8 ? VesselClass.SCHOONER : VesselClass.OMEGA)
            .forSeason(season));
        double[] spot = archipelago ? botSpawnSpot() : randomFreePosition();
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
        double noGo = bot.getVessel().noGoDeg() + BOT_NOGO_MARGIN_DEG;
        if (!brain.recovering && bot.getSpeed() < BOT_IRONS_SPEED && offWind < noGo) {
            brain.recovering = true;
            brain.recoverSide = signedOff >= 0 ? 1.0 : -1.0;
        }
        if (brain.recovering) {
            double reach = normalizeHeading(windFrom + brain.recoverSide * BOT_RECOVER_REACH_DEG);
            // Luff while pinned head-to-wind so the fall-off torque turns the bow,
            // then sheet in once it has fallen off far enough to drive.
            bot.setSailTrim(offWind < BOT_RECOVER_DRIVE_DEG ? 0.0 : 0.9);
            double err = signedDelta(reach, bot.getHeading());
            bot.setRudder(Math.max(-BOT_MAX_RUDDER, Math.min(BOT_MAX_RUDDER, err / 45.0)));
            if (bot.getSpeed() >= BOT_RECOVER_EXIT_SPEED && offWind >= noGo) {
                brain.recovering = false;
            }
            return;
        }

        // An unarmed bot (an iceboat) has nothing to hunt with: it just sails about.
        BoatState candidate = bot.getVessel().armed() ? nearestEnemy(bot) : null;
        BoatState target = null;
        double bearing = 0;
        double d = 0;
        if (candidate != null) {
            double dx = candidate.getX() - bot.getX();
            double dy = candidate.getY() - bot.getY();
            d = Math.hypot(dx, dy);
            if (d <= (archipelago ? HUGE_BOT_SIGHT_RANGE : BOT_SIGHT_RANGE)) {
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
        targetHeading = avoidIrons(targetHeading, windFrom, brain, bot.getVessel().bestUpwindDeg());

        double err = signedDelta(targetHeading, bot.getHeading());
        bot.setRudder(Math.max(-BOT_MAX_RUDDER, Math.min(BOT_MAX_RUDDER, err / 45.0)));
        // Autotrim: keep the sheets perfectly set so the bot always sails the full
        // speed polar for its point of sail (the polar already shapes drive by
        // angle, so optimal trim is full draught) - but reef in strong wind so the
        // heel stays below BOT_MAX_HEEL_DEG instead of capsizing.
        double lateral = Math.abs(Math.sin(Math.toRadians(signedDelta(windFrom, bot.getHeading()))));
        double kb = APPARENT_SPEED * bot.getSpeed() / Math.max(0.1, windUnits);
        double cosB = Math.cos(Math.toRadians(signedDelta(windFrom, bot.getHeading())));
        double fullHeel = bot.getVessel().heelGain() * windUnits * lateral
            * Math.sqrt(Math.max(0, 1 + kb * kb + 2 * kb * cosB));
        bot.setSailTrim(fullHeel > BOT_MAX_HEEL_DEG ? Math.max(0.25, BOT_MAX_HEEL_DEG / fullHeel) : 1.0);
    }

    private BoatState nearestEnemy(BoatState bot) {
        BoatState best = null;
        double bestD = Double.MAX_VALUE;
        for (BoatState other : boats.values()) {
            if (other == bot || other.isSunk() || other.isBot() || other.getVessel().aircraft()) {
                continue; // bots hunt humans, not each other (and leave the aircraft alone)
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
            List<List<double[]>> routes = archipelago ? routesNear(bot) : map.routes();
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
            double[] spot = archipelago ? wanderSpot(bot) : randomFreePosition();
            brain.wpX = spot[0];
            brain.wpY = spot[1];
            brain.repathAt = now + 6000 + (long) (rnd.nextDouble() * 6000);
            dx = brain.wpX - bot.getX();
            dy = brain.wpY - bot.getY();
        }
        return Math.toDegrees(Math.atan2(dy, dx));
    }

    /** Keeps the course out of the no-go zone, close-hauled at the vessel's best VMG angle. */
    private double avoidIrons(double heading, double windFrom, BotBrain brain, double closeHauled) {
        double diff = signedDelta(heading, windFrom);
        if (Math.abs(diff) < closeHauled) {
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
            return normalizeHeading(windFrom + side * closeHauled);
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
        double here = keelTerrain.sdfAt(x, y);
        if (here < BOT_ISLAND_CLEARANCE) {
            double[] away = keelTerrain.awayFromLand(x, y);
            double w = (BOT_ISLAND_CLEARANCE - here) / BOT_ISLAND_CLEARANCE;
            vx += away[0] * w * BOT_ISLAND_PUSH_SCALE;
            vy += away[1] * w * BOT_ISLAND_PUSH_SCALE;
        }
        for (int k = 1; k <= 4; k++) {
            double ahead = BOT_AVOID_LOOKAHEAD * k / 4.0;
            double px = x + dirX * ahead;
            double py = y + dirY * ahead;
            double sdf = keelTerrain.sdfAt(px, py);
            if (sdf >= BOT_ISLAND_CLEARANCE) {
                continue;
            }
            double[] away = keelTerrain.awayFromLand(px, py);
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
            if (boat.getVessel().aircraft()) {
                boat.setRepairing(air.repair(boat, REPAIR_PER_SECOND)); // at its own landing site
                continue;
            }
            boolean repairing = false;
            if (!boat.isSunk() && !boat.isCapsized() && boat.isAnchored() && boat.getHealth() < 100) {
                // A big hull lies off the quay by its own size.
                double reach = HARBOUR_RADIUS + HullFootprint.radius(boat.getVessel());
                for (double[] dock : docks) {
                    if (Math.hypot(boat.getX() - dock[0], boat.getY() - dock[1]) <= reach) {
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
    /**
     * Boards launch like on a real spot: near a harbour, but out of its lee, in
     * clean wind (a kite cannot be launched in a sheltered basin).
     */
    /** A surfer starts in open water just outside a surf spot, facing it ({x, y, heading}); null when the lake has none. */
    private double[] surfSpawn() {
        if (surfSpots.isEmpty()) {
            return null;
        }
        ThreadLocalRandom r = ThreadLocalRandom.current();
        double[] spot = surfSpots.get(r.nextInt(surfSpots.size()));
        for (int i = 0; i < 40; i++) {
            double a = r.nextDouble() * Math.PI * 2;
            double d = spot[2] * (SeaState.SPOT_REACH + 0.2 + r.nextDouble() * 0.5);
            double x = spot[0] + Math.cos(a) * d;
            double y = spot[1] + Math.sin(a) * d;
            if (x > 2 && y > 2 && x < worldWidth - 2 && y < worldHeight - 2 && terrain.sdfAt(x, y) >= 2.5) {
                return new double[] {x, y, Math.toDegrees(Math.atan2(spot[1] - y, spot[0] - x))};
            }
        }
        return null;
    }

    private double[] boardSpawn(BoatState boat) {
        ThreadLocalRandom r = ThreadLocalRandom.current();
        double windDir = weather.baseDirection();
        // Archipelago: only the lagoons near the rider (not one across the lake).
        List<double[]> lagoons = archipelago ? nearest(this.lagoons, boat, 2) : this.lagoons;
        if (!lagoons.isEmpty()) {
            // The lagoon most open to today's wind (a kite needs clean wind).
            double[] lagoon = lagoons.get(r.nextInt(lagoons.size()));
            double bestExposure = -1;
            for (double[] l : lagoons) {
                double exposure = windFieldFactor(l[0], l[1], windDir) + r.nextDouble() * 0.05;
                if (exposure > bestExposure) {
                    bestExposure = exposure;
                    lagoon = l;
                }
            }
            // Launch where the longest stretch of water lies downwind, so the kite
            // does not fly out over the spit and the board has room to get going.
            double wx = Math.cos(Math.toRadians(windDir));
            double wy = Math.sin(Math.toRadians(windDir));
            double[] spot = null;
            double bestRun = -1;
            for (int i = 0; i < 60; i++) {
                double a = r.nextDouble() * Math.PI * 2;
                double d = Math.sqrt(r.nextDouble()) * lagoon[2] * 0.75;
                double x = lagoon[0] + Math.cos(a) * d;
                double y = lagoon[1] + Math.sin(a) * d;
                if (terrain.inShoal(x, y) && terrain.sdfAt(x, y) >= 1.0) {
                    double run = terrain.distanceToLand(x, y, wx, wy, lagoon[2] * 2) + r.nextDouble() * 0.2;
                    if (run > bestRun) {
                        bestRun = run;
                        spot = new double[] {x, y};
                    }
                }
            }
            if (spot != null) {
                return spot;
            }
        }
        double[] best = null;
        double bestScore = -1;
        List<double[]> docks = archipelago ? nearest(this.docks, boat, 3) : this.docks;
        for (int i = 0; i < 80; i++) {
            double[] base = docks.isEmpty() ? randomFreePosition() : docks.get(r.nextInt(docks.size()));
            double a = r.nextDouble() * Math.PI * 2;
            double d = 2 + r.nextDouble() * 8;
            double x = base[0] + Math.cos(a) * d;
            double y = base[1] + Math.sin(a) * d;
            if (x <= 2 || y <= 2 || x >= worldWidth - 2 || y >= worldHeight - 2 || terrain.sdfAt(x, y) < 2.5) {
                continue; // open water, away from the shore (no venturi gusts, no beaching)
            }
            double score = Math.min(1.0, windFieldFactor(x, y, windDir)) - 0.02 * d;
            if (score > bestScore) {
                bestScore = score;
                best = new double[] {x, y};
            }
        }
        return best != null ? best : harbourSpawn(boat);
    }

    private double[] harbourSpawn(BoatState boat) {
        double hull = HullFootprint.radius(boat.getVessel());
        if (hull > 0) {
            return bigHullSpawn(boat, hull);
        }
        if (docks.isEmpty()) {
            return randomFreePosition();
        }
        ThreadLocalRandom r = ThreadLocalRandom.current();
        // Archipelago: the harbour nearest to where the boat was (sank, switched).
        double[] dock = archipelago ? nearest(docks, boat, 1).get(0) : docks.get(r.nextInt(docks.size()));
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

    /**
     * A big hull (the multihulls, the motor yacht) is launched off a harbour,
     * as close as its size allows (within the repair reach if there is room,
     * else ring by ring further out of the bay) where its whole outline clears
     * the shore and the lake edge; failing that, wherever on the lake there is
     * the most room.
     */
    private double[] bigHullSpawn(BoatState boat, double hull) {
        ThreadLocalRandom r = ThreadLocalRandom.current();
        double clearance = hull + 0.4;
        double edge = hull + 0.3;
        double[] best = null;
        double bestSdf = Double.NEGATIVE_INFINITY;
        double[] dock = docks.isEmpty() ? null
            : archipelago ? nearest(docks, boat, 1).get(0) : docks.get(r.nextInt(docks.size()));
        for (int i = 0; i < 320; i++) {
            double x;
            double y;
            if (dock != null && i < 240) {
                // Off the quay: rings a hull's size wider every 24 tries.
                double a = r.nextDouble() * Math.PI * 2;
                double d = 0.5 + r.nextDouble() * (HARBOUR_RADIUS + hull * (1 + i / 24));
                x = dock[0] + Math.cos(a) * d;
                y = dock[1] + Math.sin(a) * d;
            } else {
                x = edge + r.nextDouble() * (worldWidth - 2 * edge);
                y = edge + r.nextDouble() * (worldHeight - 2 * edge);
            }
            if (x < edge || y < edge || x > worldWidth - edge || y > worldHeight - edge) {
                continue;
            }
            double sdf = keelTerrain.sdfAt(x, y);
            if (sdf >= clearance) {
                return new double[] {x, y};
            }
            if (sdf > bestSdf) {
                bestSdf = sdf;
                best = new double[] {x, y};
            }
        }
        return best != null ? best : randomFreePosition();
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

        // Lee shadow: an obstacle of height H shelters about 8-20 H downwind (kite
        // book s. 50). Look upwind for the strongest shadow, so a low sand spit
        // barely shades a lagoon while a wooded hill shelters a bay.
        double shadow = 0;
        for (int k = 1; k <= SHADOW_SAMPLES; k++) {
            double d = SHADOW_SEARCH * k / SHADOW_SAMPLES;
            double h = terrain.heightAt(x - wx * d, y - wy * d);
            if (h > 0) {
                double reach = Math.max(0.5, Math.min(SHADOW_SEARCH, SHADOW_PER_HEIGHT * h * TERRAIN_HEIGHT_UNITS));
                shadow = Math.max(shadow, SHADOW_STRENGTH * Math.max(0, 1 - d / reach));
            }
        }
        factor *= 1 - shadow;

        // Venturi: wind squeezed between two high obstacles (kite book s. 49) - low
        // sand banks do not funnel it.
        if (here < VENTURI_RANGE) {
            double left = terrain.distanceToLand(x, y, -wy, wx, VENTURI_RANGE);
            double right = terrain.distanceToLand(x, y, wy, -wx, VENTURI_RANGE);
            if (left < VENTURI_RANGE && right < VENTURI_RANGE) {
                double closeness = Math.max(0, 1 - (left + right) / (2 * VENTURI_RANGE));
                double hl = terrain.heightAt(x - wy * (left + 0.5), y + wx * (left + 0.5));
                double hr = terrain.heightAt(x + wy * (right + 0.5), y - wx * (right + 0.5));
                double tall = Math.max(0, Math.min(1, Math.min(hl, hr) / VENTURI_TALL));
                factor *= 1 + VENTURI_MAX * closeness * tall;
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
            if (keelTerrain.sdfAt(x, y) >= SPAWN_CLEARANCE) {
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
            if (boat.isSunk() || boat.getJumpZ() > 0.3 || boat.getVessel().aircraft()) {
                continue; // a board in the air may clear a sandbar; aircraft land where they like (Aircraft)
            }
            // Boards and the jet ski ride over lagoon bars; a keel runs aground on them.
            TerrainGrid bottom = boat.getVessel().shallowDraft() ? terrain : keelTerrain;
            // A big hull runs aground with the point of its outline deepest in the land
            // (a small craft with its centre: px, py = x, y).
            double[] probe = HullFootprint.deepest(boat, bottom);
            double px = probe[0];
            double py = probe[1];
            double sdf = probe[2];
            if (sdf >= 0) {
                continue;
            }
            if (boat.getVessel().beachable() && !isBoard(boat) && terrain.heightAt(px, py) < BEACH_WALK_HEIGHT) {
                // A beach cat runs its bows up the sand: it stops at the water's edge, unhurt.
                double[] off = terrain.awayFromLand(px, py);
                if (off[0] == 0 && off[1] == 0) {
                    off = backFromTravel(boat);
                }
                double back = -sdf + BEACH_STOP_MARGIN;
                boat.setX(clampAxis(boat.getX() + off[0] * back, worldWidth));
                boat.setY(clampAxis(boat.getY() + off[1] * back, worldHeight));
                boat.setSpeed(boat.getSpeed() * BEACH_STOP_SPEED);
                continue;
            }
            if (isBoard(boat) && terrain.heightAt(boat.getX(), boat.getY()) < BEACH_WALK_HEIGHT) {
                boolean underSail = !boat.isRigDown() && !boat.isWalking() && !boat.isCapsized();
                if (!underSail) {
                    // On foot: the sand is the rider's to walk on.
                    boat.setSpeed(boat.getSpeed() * 0.5);
                    continue;
                }
                // Sailed onto the beach: the board stops at the water's edge and the
                // rider steps off in the shallows with the rig still in hand, free
                // to turn round and sail off again (or to lay the rig down and walk).
                double[] off = terrain.awayFromLand(boat.getX(), boat.getY());
                if (off[0] == 0 && off[1] == 0) {
                    off = backFromTravel(boat);
                }
                double back = -sdf + BEACH_STOP_MARGIN;
                boat.setX(clampAxis(boat.getX() + off[0] * back, worldWidth));
                boat.setY(clampAxis(boat.getY() + off[1] * back, worldHeight));
                boat.setSpeed(boat.getSpeed() * BEACH_STOP_SPEED);
                continue;
            }
            boolean sand = terrain.sdfAt(px, py) >= 0;
            double[] away = bottom.awayFromLand(px, py);
            if (away[0] == 0 && away[1] == 0) {
                away = backFromTravel(boat);
            }
            double push = -sdf + SHORE_MARGIN;
            boat.setX(clampAxis(boat.getX() + away[0] * push, worldWidth));
            boat.setY(clampAxis(boat.getY() + away[1] * push, worldHeight));

            double impact = boat.getSpeed();
            boat.setSpeed(impact * 0.25);
            if (impact > 0.15 && now - boat.getLastGroundAt() >= GROUND_INTERVAL_MS) {
                boat.setLastGroundAt(now);
                // Boards just run up the beach; a light dinghy scrapes less than a keelboat.
                double ground = switch (boat.getVessel()) {
                    case WINDSURF, KITE, ICE_WINDSURF, ICE_KITE, SURFING, FOILSURFING -> 0.0;
                    case WINDFOIL, KITEFOIL, WINGFOIL -> 0.0;
                    case OMEGA, JETSKI, CATAMARAN -> GROUND_DAMAGE * 0.5;
                    case MOTH, FOILCAT -> GROUND_DAMAGE * 0.5;
                    default -> GROUND_DAMAGE;
                } * (sand ? 0.5 : 1.0) // a sand bar scrapes less than a rocky shore
                    // and a hull driven ashore at speed more (an iceboat's runners at their own pace)
                    * Math.max(iceboatImpact(boat.getVessel(), impact), impact / GROUND_FAST_SPEED);
                applyDamage(boat, ground, now, null);
            }
        }
    }

    // A big hull's outline stays inside the lake whatever moved it (a collision, drifting capsized).
    private void keepHullsInLake() {
        for (BoatState boat : boats.values()) {
            if (HullFootprint.points(boat.getVessel()) == null) {
                continue;
            }
            HullFootprint.edgeMargins(boat.getVessel(), Math.toRadians(boat.getHeading()), edgeMargins);
            boat.setX(clampAxis(boat.getX(), edgeMargins[0], worldWidth - edgeMargins[1]));
            boat.setY(clampAxis(boat.getY(), edgeMargins[2], worldHeight - edgeMargins[3]));
        }
    }

    /** An iceboat runs ashore far faster than a hull: the blow grows with the speed (1x at a keelboat's pace). */
    private static double iceboatImpact(VesselClass vessel, double impact) {
        return vessel.iceboat() ? Math.max(1, Math.min(3, impact / 2.5)) : 1;
    }

    // Unit vector back the way a boat came: astern of it, or ahead when it backed in.
    private static double[] backFromTravel(BoatState boat) {
        double h = Math.toRadians(boat.getHeading());
        double back = boat.isReversing() ? 1.0 : -1.0;
        return new double[] {back * Math.cos(h), back * Math.sin(h)};
    }

    // ---- Health buoys -----------------------------------------------------

    private void handleBuoys(long now) {
        if (!buoys.isEmpty()) {
            List<BuoyDto> remaining = new ArrayList<>(buoys.size());
            for (BuoyDto buoy : buoys) {
                BoatState collector = null;
                for (BoatState boat : boats.values()) {
                    if (boat.isSunk() || boat.getHealth() >= 100 || Aircraft.aloft(boat)) {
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

        if (archipelago) {
            recycleFarBuoys();
        }
        if (buoys.size() < (archipelago ? hugeBuoyMax() : BUOY_MAX)
            && now - lastBuoySpawnAt >= (archipelago ? hugeBuoySpawnMs() : BUOY_SPAWN_MS)) {
            lastBuoySpawnAt = now;
            double[] spot = archipelago ? buoySpot() : randomFreePosition();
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

    // ---- Mega / giga lakes (archipelago) -------------------------------------------
    //
    // On a 4 or 12 km lake players, bots and health buoys must not end up spread
    // over empty water: a newcomer joins near another player (else at a harbour),
    // bots appear and roam where the humans are and patrol the channels around
    // them, buoys spawn near players and are taken back once nobody is near, and
    // a boat relaunches from the harbour (lagoon) nearest to where it was. The
    // SMALL..LARGE lakes keep the constants above.

    private static final int MEGA_BOT_MAX = 8;
    private static final int GIGA_BOT_MAX = 10;
    private static final double HUGE_BOT_SIGHT_RANGE = 16.0;
    private static final int BUOYS_PER_PLAYER = 3;
    private static final int MEGA_BUOY_CAP = 9;
    private static final int GIGA_BUOY_CAP = 18;
    // Spawn rings (world units) around a player: newcomers, bots, buoys.
    private static final double JOIN_NEAR_MIN = 10;
    private static final double JOIN_NEAR_MAX = 40;
    private static final double BOT_SPAWN_MIN = 35;
    private static final double BOT_SPAWN_MAX = 90;
    private static final double BUOY_NEAR_MIN = 25;
    private static final double BUOY_NEAR_MAX = 120;
    // A buoy farther than this from every player is taken back.
    private static final double BUOY_KEEP_RANGE = 400;
    // Bots wander within this of the nearest player and patrol channels ending this close.
    private static final double WANDER_RADIUS = 150;
    private static final double PATROL_REACH = 250;

    private int hugeBotMax() {
        return size == LakeSize.GIGA ? GIGA_BOT_MAX : MEGA_BOT_MAX;
    }

    private int hugeBuoyMax() {
        int cap = size == LakeSize.GIGA ? GIGA_BUOY_CAP : MEGA_BUOY_CAP;
        return Math.min(cap, BUOYS_PER_PLAYER * Math.max(1, humanCount()));
    }

    // About one new buoy per player every BUOY_SPAWN_MS.
    private long hugeBuoySpawnMs() {
        return BUOY_SPAWN_MS / Math.max(1, Math.min(6, humanCount()));
    }

    /** A random human afloat on the lake, or null. */
    private BoatState randomHuman() {
        List<BoatState> humans = new ArrayList<>();
        for (BoatState b : boats.values()) {
            if (!b.isBot() && !b.isSunk()) {
                humans.add(b);
            }
        }
        return humans.isEmpty() ? null : humans.get(ThreadLocalRandom.current().nextInt(humans.size()));
    }

    /** Open water between {@code minD} and {@code maxD} from (x, y), or null if none was found. */
    private double[] freeSpotNear(double x, double y, double minD, double maxD) {
        ThreadLocalRandom r = ThreadLocalRandom.current();
        for (int i = 0; i < 40; i++) {
            double a = r.nextDouble() * TWO_PI;
            double d = minD + r.nextDouble() * (maxD - minD);
            double px = x + Math.cos(a) * d;
            double py = y + Math.sin(a) * d;
            if (px > 2 && py > 2 && px < worldWidth - 2 && py < worldHeight - 2
                && keelTerrain.sdfAt(px, py) >= SPAWN_CLEARANCE) {
                return new double[] {px, py};
            }
        }
        return null;
    }

    private double[] joinSpot() {
        BoatState other = randomHuman();
        double[] spot = other == null ? null : freeSpotNear(other.getX(), other.getY(), JOIN_NEAR_MIN, JOIN_NEAR_MAX);
        if (spot == null && !docks.isEmpty()) {
            double[] dock = docks.get(ThreadLocalRandom.current().nextInt(docks.size()));
            spot = freeSpotNear(dock[0], dock[1], 1.5, 8);
        }
        return spot != null ? spot : randomFreePosition();
    }

    private double[] botSpawnSpot() {
        BoatState human = randomHuman();
        double[] spot = human == null ? null : freeSpotNear(human.getX(), human.getY(), BOT_SPAWN_MIN, BOT_SPAWN_MAX);
        return spot != null ? spot : randomFreePosition();
    }

    private double[] wanderSpot(BoatState bot) {
        BoatState human = nearestEnemy(bot);
        double[] spot = human == null ? freeSpotNear(bot.getX(), bot.getY(), 10, WANDER_RADIUS)
            : freeSpotNear(human.getX(), human.getY(), 0, WANDER_RADIUS);
        return spot != null ? spot : randomFreePosition();
    }

    private List<List<double[]>> routesNear(BoatState bot) {
        List<List<double[]>> out = new ArrayList<>();
        for (List<double[]> route : map.routes()) {
            double[] a = route.get(0);
            double[] b = route.get(route.size() - 1);
            double near = Math.min(Math.hypot(a[0] - bot.getX(), a[1] - bot.getY()),
                Math.hypot(b[0] - bot.getX(), b[1] - bot.getY()));
            if (near <= PATROL_REACH) {
                out.add(route);
            }
        }
        return out;
    }

    /** The {@code n} spots ({x, y, ...}) nearest to the boat, nearest first. */
    private static List<double[]> nearest(List<double[]> spots, BoatState boat, int n) {
        if (spots.size() <= 1) {
            return spots;
        }
        List<double[]> sorted = new ArrayList<>(spots);
        sorted.sort(java.util.Comparator.comparingDouble(s -> Math.hypot(s[0] - boat.getX(), s[1] - boat.getY())));
        return sorted.subList(0, Math.min(n, sorted.size()));
    }

    private double[] buoySpot() {
        BoatState human = randomHuman();
        double[] spot = human == null ? null : freeSpotNear(human.getX(), human.getY(), BUOY_NEAR_MIN, BUOY_NEAR_MAX);
        if (spot == null) {
            spot = randomFreePosition();
        }
        return new double[] {round2(spot[0]), round2(spot[1])};
    }

    private void recycleFarBuoys() {
        if (buoys.isEmpty()) {
            return;
        }
        List<BuoyDto> kept = new ArrayList<>(buoys.size());
        for (BuoyDto buoy : buoys) {
            for (BoatState b : boats.values()) {
                if (!b.isBot() && Math.hypot(b.getX() - buoy.x(), b.getY() - buoy.y()) <= BUOY_KEEP_RANGE) {
                    kept.add(buoy);
                    break;
                }
            }
        }
        if (kept.size() != buoys.size()) {
            buoys = kept;
        }
    }

}
