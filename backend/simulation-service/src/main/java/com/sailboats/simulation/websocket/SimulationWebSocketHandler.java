package com.sailboats.simulation.websocket;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.common.dto.Season;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.common.dto.WeatherSettingsDto;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.service.CrewView;
import com.sailboats.simulation.service.LakeWorld;
import com.sailboats.simulation.service.MarkBoard;
import com.sailboats.simulation.service.SimulationEngine;
import com.sailboats.simulation.service.SimulationEngine.LakeSummary;
import com.sailboats.simulation.service.SimulationEngine.TickResult;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

/**
 * Routes player input to the {@link SimulationEngine} and streams each lake's
 * snapshot to the sessions on that lake.
 *
 * <p>Connection lifecycle (connect, disconnect, delayed removal after the
 * reconnect grace window) is serialized by {@code lifecycleLock}, so a reconnect
 * can never race the removal of the same boat.
 */
@Component
public class SimulationWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(SimulationWebSocketHandler.class);

    // Keep a disconnected player's boat alive briefly so a tab refresh/switch resumes it.
    private static final long RECONNECT_GRACE_SECONDS = 45;

    private final ObjectMapper objectMapper;
    private final SimulationEngine simulationEngine;
    private final int maxSessionsPerUser;
    private final long sendStallTimeoutMs;

    private final Object lifecycleLock = new Object();
    private final Map<String, ClientConnection> connections = new ConcurrentHashMap<>();
    private final Map<String, ScheduledFuture<?>> pendingRemovals = new ConcurrentHashMap<>();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "ws-reconnect-grace");
        t.setDaemon(true);
        return t;
    });


    public SimulationWebSocketHandler(ObjectMapper objectMapper,
                                      SimulationEngine simulationEngine,
                                      @Value("${app.ws.max-sessions-per-user:3}") int maxSessionsPerUser,
                                      @Value("${app.ws.send-stall-timeout-ms:15000}") long sendStallTimeoutMs) {
        this.objectMapper = objectMapper;
        this.simulationEngine = simulationEngine;
        this.maxSessionsPerUser = maxSessionsPerUser;
        this.sendStallTimeoutMs = sendStallTimeoutMs;
        this.simulationEngine.addTickListener(this::broadcast);
    }

    public long countOnlineUsers() {
        return connections.values().stream()
            .filter(ClientConnection::isOpen)
            .map(c -> c.userId)
            .distinct()
            .count();
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        // userId/userName are set by AuthHandshakeInterceptor after validating the token.
        String userId = (String) session.getAttributes().get("userId");
        String name = (String) session.getAttributes().get("userName");
        if (userId == null || userId.isBlank()) {
            session.close(CloseStatus.POLICY_VIOLATION.withReason("Unauthenticated"));
            return;
        }
        String boatId = "user-" + userId;
        synchronized (lifecycleLock) {
            long open = connections.values().stream()
                .filter(c -> c.boatId.equals(boatId) && c.isOpen())
                .count();
            if (open >= maxSessionsPerUser) {
                session.close(CloseStatus.POLICY_VIOLATION.withReason("Too many connections"));
                return;
            }
            connections.put(session.getId(), new ClientConnection(
                session, boatId, userId, objectMapper.writeValueAsString(boatId), sendStallTimeoutMs));
            // A reconnect within the grace window resumes the same boat. Otherwise the
            // player waits in the lobby: they pick a lake, then a craft, and only
            // then is their boat launched (joinLake / createLake after chooseVessel).
            cancelPendingRemoval(boatId);
            simulationEngine.registerPlayer(boatId, name);
        }
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        ClientConnection connection = connections.get(session.getId());
        if (connection == null) {
            return;
        }
        if (!connection.messages.tryConsume()) {
            connection.recordDroppedMessage();
            return;
        }

        ControlPayload payload;
        try {
            payload = objectMapper.readValue(message.getPayload(), ControlPayload.class);
        } catch (JsonProcessingException ex) {
            connection.recordDroppedMessage();
            return;
        }

        String boatId = connection.boatId;
        String type = payload.type() == null ? "controls" : payload.type();
        switch (type) {
            case "fire" -> simulationEngine.fire(boatId, payload.side(), payload.power());
            case "joinLake" -> {
                if (connection.lakeOps.tryConsume()) {
                    simulationEngine.joinExistingLake(boatId, payload.lakeId());
                }
            }
            case "createLake" -> {
                if (connection.lakeOps.tryConsume()) {
                    LakeSize size = LakeSize.fromString(payload.size(), LakeSize.SMALL);
                    simulationEngine.createAndJoinLake(boatId, size, payload.bots(), payload.windDirection(),
                        payload.name(), payload.weather(), Season.fromId(payload.season(), Season.SUMMER));
                }
            }
            case "chooseVessel" -> {
                if (connection.vesselOps.tryConsume()) {
                    // `here`: true = where the player is now, false = from the harbour (the same
                    // craft too: back to port), absent = the first launch / an older client.
                    Boolean here = payload.here();
                    simulationEngine.chooseVessel(boatId,
                        com.sailboats.simulation.model.VesselClass.fromId(payload.vessel(), null),
                        here == null ? LakeWorld.Launch.DEFAULT : here ? LakeWorld.Launch.HERE : LakeWorld.Launch.HARBOUR);
                }
            }
            // Player marks: no x/y = at the boat; one shared budget for all three.
            case "placeMark" -> {
                if (connection.markOps.tryConsume()) {
                    simulationEngine.placeMark(boatId, payload.shared(), payload.x(), payload.y());
                }
            }
            case "removeMark" -> {
                if (connection.markOps.tryConsume()) {
                    simulationEngine.removeMark(boatId, payload.id());
                }
            }
            case "clearMarks" -> {
                if (connection.markOps.tryConsume()) {
                    simulationEngine.clearMarks(boatId, payload.shared());
                }
            }
            // Crew: `id` is the other player (the captain asked, the requester answered, the crew member put off).
            case "boardRequest", "boardCancel", "boardAnswer", "disembark", "putOff" -> {
                if (connection.crewOps.tryConsume()) {
                    switch (type) {
                        case "boardRequest" -> simulationEngine.requestBoarding(boatId, payload.id());
                        case "boardCancel" -> simulationEngine.cancelBoarding(boatId);
                        case "boardAnswer" -> simulationEngine.answerBoarding(boatId, payload.id(), payload.accept());
                        case "disembark" -> simulationEngine.disembark(boatId);
                        default -> simulationEngine.putOffCrew(boatId, payload.id());
                    }
                }
            }
            case "controls" -> simulationEngine.updateControls(
                new ControlInput(boatId, payload.rudder(), payload.sailTrim(), payload.heelLoad(), payload.anchored(),
                    payload.rake(), payload.kitePos(), payload.rigDown(), payload.zenith(), payload.jump(), payload.walk(),
                    payload.kiteSteer(), payload.kiteAuto(), payload.engineDown(), payload.engineOn(),
                    payload.throttle(), payload.lift(), payload.foresail(), payload.winged(), payload.switchStance(),
                    payload.gearIdx() == null ? -1 : payload.gearIdx()));
            default -> connection.recordDroppedMessage();
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        synchronized (lifecycleLock) {
            ClientConnection connection = connections.remove(session.getId());
            if (connection == null) {
                return;
            }
            // If the player still has another open tab, keep the boat as-is.
            if (!hasOpenConnection(connection.boatId)) {
                scheduleRemoval(connection.boatId);
            }
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        log.debug("WebSocket transport error on {}: {}", session.getId(), exception.toString());
    }

    // ---- Reconnect grace ------------------------------------------------------

    private void scheduleRemoval(String boatId) {
        ScheduledFuture<?> future = scheduler.schedule(() -> {
            synchronized (lifecycleLock) {
                pendingRemovals.remove(boatId);
                if (!hasOpenConnection(boatId)) {
                    simulationEngine.removeBoat(boatId);
                }
            }
        }, RECONNECT_GRACE_SECONDS, TimeUnit.SECONDS);
        ScheduledFuture<?> previous = pendingRemovals.put(boatId, future);
        if (previous != null) {
            previous.cancel(false);
        }
    }

    private void cancelPendingRemoval(String boatId) {
        ScheduledFuture<?> future = pendingRemovals.remove(boatId);
        if (future != null) {
            future.cancel(false);
        }
    }

    private boolean hasOpenConnection(String boatId) {
        for (ClientConnection c : connections.values()) {
            if (c.isOpen() && boatId.equals(c.boatId)) {
                return true;
            }
        }
        return false;
    }

    // ---- Broadcast (simulation tick thread; must never block) -----------------

    private void broadcast(TickResult tick) {
        List<LakeSummary> lakes = tick.lakes();
        Map<String, String> baseByLake = new HashMap<>();
        Map<String, String> staticByLake = new HashMap<>();
        Map<String, String> sharedMarksByLake = new HashMap<>();
        for (ClientConnection connection : connections.values()) {
            try {
                if (!connection.isOpen()) {
                    continue;
                }
                // Always route by the engine's current assignment so every tab of a
                // player follows a lake change made in any of them.
                String lakeId = simulationEngine.lakeOf(connection.boatId);
                if (lakeId == null) {
                    // In the lobby: the lake list (at once, then on every refresh) for the browser.
                    if (lakes != null || !connection.lobbySent) {
                        if (connection.offer(lobbyFrame(connection, lakes != null ? lakes : simulationEngine.listLakeSummaries()))) {
                            connection.lobbySent = true;
                        }
                    }
                    continue;
                }
                connection.lobbySent = false;
                SimulationSnapshotDto snapshot = tick.snapshots().get(lakeId);
                if (snapshot == null) {
                    continue;
                }
                String base = baseByLake.computeIfAbsent(lakeId,
                    id -> toJson(baseEnvelope(snapshot, lakes)));
                // Geography (coastlines + terrain, ports, waterways) is static and
                // large: send it once per lake; the client keeps the last set.
                boolean needsIslands = !lakeId.equals(connection.islandsSentFor);
                String geography = needsIslands
                    ? staticByLake.computeIfAbsent(lakeId, id -> geographyFragment(snapshot))
                    : null;
                // Player marks change rarely: only to a client that has not seen
                // this version yet (and once on joining a lake). The private ones
                // only ever go to their owner.
                MarkBoard board = tick.marksOf(lakeId);
                MarkBoard.Mine mine = board.mineOf(connection.boatId);
                boolean needsMarks = !lakeId.equals(connection.marksSentFor)
                    || board.sharedVersion() != connection.sharedMarksSent
                    || mine.version() != connection.myMarksSent;
                String marks = needsMarks
                    ? marksFragment(sharedMarksByLake.computeIfAbsent(lakeId, id -> toJson(board.shared())), mine)
                    : null;
                // Boarding requests and outcomes: only to the player concerned, in every frame while there are any.
                CrewView crew = simulationEngine.crewViewOf(connection.boatId);
                String crewFragment = crew == null ? null : "\"crew\":" + toJson(crew);
                if (connection.offer(compose(connection.quotedBoatId, join(join(geography, marks), crewFragment), base))) {
                    if (needsIslands) {
                        connection.islandsSentFor = lakeId;
                    }
                    if (needsMarks) {
                        connection.marksSentFor = lakeId;
                        connection.sharedMarksSent = board.sharedVersion();
                        connection.myMarksSent = mine.version();
                    }
                }
            } catch (RuntimeException ex) {
                // One broken session must not cost everyone else their frame.
                log.debug("Broadcast to {} failed: {}", connection.session.getId(), ex.toString());
            }
        }
    }

    /** A player with no boat yet: `lobby` and the lake list, to pick a lake and then a craft. */
    private String lobbyFrame(ClientConnection connection, List<LakeSummary> lakes) {
        Map<String, Object> envelope = new LinkedHashMap<>();
        envelope.put("lobby", true);
        envelope.put("yourBoatId", connection.boatId);
        envelope.put("serverTime", System.currentTimeMillis());
        envelope.put("windDirection", 0);
        envelope.put("windStrength", 0);
        envelope.put("boats", List.of());
        envelope.put("lakeTotal", lakes.size());
        envelope.put("lakes", lakes);
        return toJson(envelope);
    }

    // `lakes` is non-null only on the ~1 Hz ticks that refreshed the lake list;
    // the client keeps the last list it received.
    private Map<String, Object> baseEnvelope(SimulationSnapshotDto snapshot, List<LakeSummary> lakes) {
        Map<String, Object> envelope = new LinkedHashMap<>();
        envelope.put("serverTime", snapshot.serverTime());
        envelope.put("windDirection", snapshot.windDirection());
        envelope.put("windStrength", snapshot.windStrength());
        envelope.put("boats", snapshot.boats());
        envelope.put("projectiles", snapshot.projectiles());
        envelope.put("buoys", snapshot.buoys());
        envelope.put("worldWidth", snapshot.worldWidth());
        envelope.put("worldHeight", snapshot.worldHeight());
        envelope.put("lakeId", snapshot.lakeId());
        envelope.put("lakeName", snapshot.lakeName());
        envelope.put("lakeBoats", snapshot.lakeBoats());
        envelope.put("lakeCapacity", snapshot.lakeCapacity());
        envelope.put("lakeTotal", snapshot.lakeTotal());
        if (snapshot.season() != null && snapshot.season() != Season.SUMMER) {
            envelope.put("season", snapshot.season()); // absent = summer
        }
        if (snapshot.weather() != null) {
            envelope.put("weather", snapshot.weather());
        }
        if (snapshot.sea() != null) {
            envelope.put("sea", snapshot.sea()); // the waves the boats ride (WaveSystemDto)
        }
        if (snapshot.forecast() != null) {
            envelope.put("forecast", snapshot.forecast());
        }
        if (snapshot.lightning() != null) {
            envelope.put("lightning", snapshot.lightning());
        }
        if (lakes != null) {
            envelope.put("lakes", lakes);
        }
        return envelope;
    }

    // `"islands":[...],"map":{...}` - a JSON object body fragment.
    private String geographyFragment(SimulationSnapshotDto snapshot) {
        return "\"islands\":" + toJson(snapshot.islands()) + ",\"map\":" + toJson(snapshot.map());
    }

    // `"marks":{"shared":[...],"mine":[...]}`: every shared mark of the lake
    // (pre-serialized once per lake) and this player's private ones.
    private String marksFragment(String sharedJson, MarkBoard.Mine mine) {
        return "\"marks\":{\"shared\":" + sharedJson + ",\"mine\":" + toJson(mine.marks()) + "}";
    }

    // Two optional fragments as one (null when both are absent).
    static String join(String a, String b) {
        if (a == null) {
            return b;
        }
        return b == null ? a : a + ',' + b;
    }

    /**
     * Prepends the per-session fields to a shared, pre-serialized envelope.
     *
     * @param fragment extra members ({@code "a":1,"b":2}) or null
     */
    static String compose(String quotedBoatId, String fragment, String baseJson) {
        StringBuilder sb = new StringBuilder(baseJson.length() + 64
            + (fragment == null ? 0 : fragment.length()));
        sb.append("{\"yourBoatId\":").append(quotedBoatId);
        if (fragment != null) {
            sb.append(',').append(fragment);
        }
        if (baseJson.length() > 2) {
            sb.append(',').append(baseJson, 1, baseJson.length());
        } else {
            sb.append('}');
        }
        return sb.toString();
    }

    private String toJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Snapshot serialization failed", ex);
        }
    }

    // Marks: `shared` (placeMark, clearMarks), the spot `x` / `y` (placeMark;
    // both absent = at the boat) and the mark `id` (removeMark). `season`:
    // createLake ("summer" / "winter"; absent = summer). Crew: `id` and the
    // captain's `accept` (boardAnswer). Aircraft: `lift`, the up/down control (controls).
    // chooseVessel: `here` (see there).
    record ControlPayload(String type, double rudder, double sailTrim, double heelLoad, boolean anchored, String side,
                          double power, String lakeId, String size, boolean bots, Double windDirection,
                          String name, WeatherSettingsDto weather, String vessel, double rake, double kitePos,
                          boolean rigDown, boolean zenith, boolean jump, double walk, double kiteSteer,
                          boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle,
                          boolean shared, Double x, Double y, String id, String season, boolean accept,
                          double lift, String foresail, boolean winged, boolean switchStance, Integer gearIdx,
                          Boolean here) {
    }
}
