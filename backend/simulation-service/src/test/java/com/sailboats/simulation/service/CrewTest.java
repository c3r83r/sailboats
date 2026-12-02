package com.sailboats.simulation.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.common.dto.BoatStateDto;
import com.sailboats.common.dto.CrewMemberDto;
import com.sailboats.common.dto.SimulationSnapshotDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.ControlInput;
import com.sailboats.simulation.model.LakeSize;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.weather.WeatherFeed;
import com.sailboats.simulation.websocket.SimulationWebSocketHandler;
import com.sailboats.simulation.world.TerrainGrid;
import com.sailboats.simulation.world.WorldMap;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/** Crew: asking to come aboard, the captain's answer, riding along, manning the guns, getting off. */
class CrewTest {

    private static final long SEED = 7L;
    private static final TerrainGrid KEEL = WorldMap.generate(SEED, LakeSize.LARGE).keelTerrain();

    private LakeWorld world;
    private Crew crew;
    private long now = 1_000_000L;
    // Open water with plenty of room around it.
    private double cx;
    private double cy;

    @BeforeEach
    void setUp() {
        world = new LakeWorld("lake", "Test", LakeSize.LARGE, SEED, 90.0, false);
        crew = world.crew();
        double[] open = openWater(KEEL);
        cx = open[0];
        cy = open[1];
        add("cap", "Kapitan", VesselClass.SCHOONER, 0);
        add("ala", "Ala", VesselClass.JETSKI, 3.5); // hulls ~1.9 apart
        tick();
    }

    static double[] openWater(TerrainGrid keel) {
        for (double y = 30; y < 130; y += 2) {
            for (double x = 30; x < 250; x += 2) {
                if (keel.sdfAt(x, y) >= 12) {
                    return new double[] {x, y};
                }
            }
        }
        throw new AssertionError("no open water");
    }

    private BoatState add(String id, String name, VesselClass vessel, double north) {
        world.addBoat(id, name, vessel);
        BoatState b = world.boatForTest(id);
        b.setVessel(vessel);
        b.setX(cx);
        b.setY(cy + north);
        b.setHeading(0);
        b.setSpeed(0);
        b.setAnchored(true);
        return b;
    }

    private SimulationSnapshotDto tick() {
        now += 50;
        return world.tick(now);
    }

    private void board(String requester, String captain) {
        crew.request(requester, captain);
        tick();
        crew.answer(captain, requester, true);
        tick();
        assertThat(crew.carrierOf(requester)).isEqualTo(captain);
    }

    private String notice(String player) {
        CrewView view = crew.viewOf(player);
        return view == null || view.notice() == null ? null : view.notice().code();
    }

    private static BoatStateDto dto(SimulationSnapshotDto snap, String id) {
        return snap.boats().stream().filter(b -> b.boatId().equals(id)).findFirst().orElse(null);
    }

    @Test
    void askAcceptRideAlongAndGetOffAlongside() {
        crew.request("ala", "cap");
        tick();
        assertThat(crew.viewOf("cap").requests()).singleElement().satisfies(r -> {
            assertThat(r.id()).isEqualTo("ala");
            assertThat(r.name()).isEqualTo("Ala");
            assertThat(r.expiresInMs()).isBetween(19_000L, 20_000L);
        });
        assertThat(crew.viewOf("ala").outgoing().id()).isEqualTo("cap");

        crew.answer("cap", "ala", true);
        SimulationSnapshotDto snap = tick();
        assertThat(world.boatForTest("ala")).as("the own boat is out of the water").isNull();
        assertThat(dto(snap, "ala")).isNull();
        assertThat(dto(snap, "cap").crew()).extracting(CrewMemberDto::id, CrewMemberDto::name)
            .containsExactly(org.assertj.core.groups.Tuple.tuple("ala", "Ala"));
        assertThat(world.humanCount()).as("crew still count as players").isEqualTo(2);
        assertThat(snap.lakeBoats()).isEqualTo(2);
        assertThat(notice("ala")).isEqualTo("welcome");
        assertThat(notice("cap")).isEqualTo("joined");
        assertThat(crew.viewOf("cap").requests()).isEmpty();

        crew.disembark("ala");
        snap = tick();
        BoatState ala = world.boatForTest("ala");
        BoatState cap = world.boatForTest("cap");
        assertThat(ala).isNotNull();
        assertThat(ala.getVessel()).isEqualTo(VesselClass.JETSKI);
        assertThat(ala.getSpeed()).isZero();
        assertThat(ala.isAnchored()).as("at rest").isTrue();
        double hulls = Math.hypot(ala.getX() - cap.getX(), ala.getY() - cap.getY())
            - VesselClass.SCHOONER.collisionRadius() - VesselClass.JETSKI.collisionRadius();
        assertThat(hulls).as("alongside, clear of the hull").isBetween(0.2, 3.0);
        assertThat(world.isLandForTest(ala.getX(), ala.getY())).isFalse();
        assertThat(dto(snap, "cap").crew()).isNull();
        assertThat(notice("cap")).isEqualTo("left");
    }

    @Test
    void refusesWhatCannotBe() {
        BoatState ala = world.boatForTest("ala");
        ala.setY(cy + 8); // hulls ~6.4 apart
        crew.request("ala", "cap");
        tick();
        assertThat(notice("ala")).isEqualTo("far");
        assertThat(crew.viewOf("cap")).isNull();

        ala.setY(cy + 3.5);
        ala.setAnchored(false);
        ala.setSpeed(2.0);
        crew.request("ala", "cap");
        tick();
        assertThat(notice("ala")).isEqualTo("fast");

        ala.setSpeed(0);
        ala.setAnchored(true);
        ala.setLastDamagedAt(now);
        crew.request("ala", "cap");
        tick();
        assertThat(notice("ala")).as("in a fight: the vessel-switch lock").isEqualTo("combat");

        ala.setLastDamagedAt(0);

        // A jet ski takes one pillion: the second is refused.
        add("ski", "Skuter", VesselClass.JETSKI, -3.5);
        add("bob", "Bob", VesselClass.SLOOP, -6.5);
        board("bob", "ski");
        add("cid", "Cid", VesselClass.WINDSURF, -9.0);
        crew.request("cid", "ski");
        tick();
        assertThat(notice("cid")).isEqualTo("full");
        crew.request("ala", "cid");
        tick();
        assertThat(notice("ala")).as("a board takes nobody").isEqualTo("noPlaces");

        // Crew cannot ask another boat; a captain with crew cannot leave them.
        crew.request("bob", "cap");
        tick();
        assertThat(notice("bob")).isEqualTo("alreadyCrew");
        crew.request("ski", "cap");
        tick();
        assertThat(notice("ski")).isEqualTo("hasCrew");
        assertThat(crew.viewOf("cap")).isNull();

        // Bots take no crew (the world drops this stray "bot" right after).
        world.boatForTest("cap").setBot(true);
        crew.request("ala", "cap");
        tick();
        assertThat(notice("ala")).isEqualTo("bot");
    }

    @Test
    void oneRequestAtATimeAndSilenceIsANo() {
        add("dan", "Dan", VesselClass.SLOOP, 3.5).setX(cx + 2.5); // beside Ala
        crew.request("ala", "dan");
        crew.request("ala", "cap"); // asking another boat withdraws the first request
        tick();
        assertThat(crew.viewOf("dan")).isNull();
        assertThat(crew.viewOf("cap").requests()).hasSize(1);

        now += Crew.ANSWER_MS;
        tick();
        assertThat(crew.viewOf("cap")).as("the prompt is gone").isNull();
        assertThat(notice("ala")).isEqualTo("timeout");
        crew.answer("cap", "ala", true); // too late
        tick();
        assertThat(world.boatForTest("ala")).isNotNull();

        crew.request("ala", "cap");
        tick();
        crew.answer("cap", "ala", false);
        tick();
        assertThat(notice("ala")).isEqualTo("declined");
        crew.request("ala", "cap");
        tick();
        assertThat(notice("ala")).as("no pestering right after a no").isEqualTo("cooldown");
    }

    @Test
    void theCrewCannotSteer() {
        board("ala", "cap");
        BoatState cap = world.boatForTest("cap");
        world.updateControls(new ControlInput("ala", 1.0, 1.0, 1.0, false));
        tick();
        assertThat(cap.getRudder()).isZero();
        assertThat(cap.getSailTrim()).isZero();
        assertThat(cap.isAnchored()).isTrue();
    }

    @Test
    void aSinkingBoatsCrewRelaunchesFromAHarbourWithIt() {
        board("ala", "cap");
        BoatState cap = world.boatForTest("cap");
        cap.setSunk(true);
        cap.setSunkAt(now);
        tick();
        assertThat(crew.isAboard("ala")).as("down with the ship until it goes").isTrue();
        now += LakeWorld.RESPAWN_MS;
        tick();
        BoatState ala = world.boatForTest("ala");
        assertThat(ala).isNotNull();
        assertThat(ala.isSunk()).isFalse();
        assertThat(ala.getHealth()).isEqualTo(100);
        assertThat(notice("ala")).isEqualTo("sunk");
        List<double[]> docks = world.docksForTest();
        if (!docks.isEmpty()) {
            double nearest = docks.stream().mapToDouble(d -> Math.hypot(d[0] - ala.getX(), d[1] - ala.getY())).min()
                .orElseThrow();
            assertThat(nearest).isLessThan(3.0);
        }
    }

    @Test
    void aCaptainLeavingOrDownsizingPutsTheCrewOff() {
        add("bob", "Bob", VesselClass.OMEGA, -3.5);
        add("cid", "Cid", VesselClass.KITE, 4.5);
        board("ala", "cap");
        board("bob", "cap");
        board("cid", "cap");

        world.chooseVessel("cap", VesselClass.OMEGA); // two places: the last aboard goes
        tick();
        assertThat(crew.isAboard("cid")).isFalse();
        assertThat(world.boatForTest("cid").getVessel()).isEqualTo(VesselClass.KITE);
        assertThat(notice("cid")).isEqualTo("noRoom");
        assertThat(crew.handsOn("cap")).isEqualTo(2);

        BoatState cap = world.boatForTest("cap");
        double x = cap.getX();
        double y = cap.getY();
        world.removeBoat("cap");
        tick();
        for (String id : List.of("ala", "bob")) {
            BoatState b = world.boatForTest(id);
            assertThat(b).as(id).isNotNull();
            assertThat(Math.hypot(b.getX() - x, b.getY() - y)).as(id + " near where the captain was").isLessThan(6);
            assertThat(notice(id)).isEqualTo("captainLeft");
        }
        assertThat(world.humanCount()).isEqualTo(3);
    }

    @Test
    void aCrewMemberLeavingTheLakeTakesTheirBoatAlong() {
        board("ala", "cap");
        world.removeBoat("ala");
        tick();
        assertThat(crew.isAboard("ala")).isFalse();
        assertThat(world.boatForTest("ala")).isNull();
        assertThat(world.humanCount()).isEqualTo(1);
    }

    @Test
    void theCrewMansTheGunsOfTheBoat() {
        board("ala", "cap");
        BoatState cap = world.boatForTest("cap");
        world.fire("ala", "port", 1.0);
        SimulationSnapshotDto snap = tick();
        assertThat(snap.projectiles()).as("the schooner's broadside").hasSize(VesselClass.SCHOONER.gunsPerSide())
            .allSatisfy(p -> assertThat(p.ownerId()).isEqualTo("cap"));
        long firedAt = cap.getLastFireAt();
        assertThat(firedAt).isPositive();
        assertThat(dto(snap, "cap").reloadMs()).isBetween(1L, 1800L);

        // One reload for the boat, whoever is at the guns.
        world.fire("cap", "starboard", 1.0);
        tick();
        assertThat(cap.getLastFireAt()).isEqualTo(firedAt);

        // One hand aboard: 10% faster (1.8 s instead of 2 s). Compared with the
        // reload start set here, not with firedAt: on a fast machine the whole
        // test runs within one millisecond of the wall clock the guns keep.
        long reloadingSince = System.currentTimeMillis() - 1850;
        cap.setLastFireAt(reloadingSince);
        world.fire("cap", "starboard", 1.0);
        tick();
        assertThat(cap.getLastFireAt()).as("fired again").isGreaterThanOrEqualTo(reloadingSince + 1850);
    }

    @Test
    void aMannedBatteryReloadsFasterUpToTheCap() {
        assertThat(Crew.reloadFactor(0)).isEqualTo(1.0);
        assertThat(Crew.reloadFactor(1)).isCloseTo(0.9, org.assertj.core.data.Offset.offset(1e-9));
        assertThat(Crew.reloadFactor(3)).isCloseTo(0.7, org.assertj.core.data.Offset.offset(1e-9));
        assertThat(Crew.reloadFactor(5)).as("capped at -30%").isCloseTo(0.7, org.assertj.core.data.Offset.offset(1e-9));

        BoatState cap = world.boatForTest("cap");
        cap.setLastFireAt(System.currentTimeMillis() - 1850);
        world.fire("cap", "port", 1.0);
        tick();
        assertThat(cap.getLastFireAt()).as("alone: still reloading at 1.85 s").isLessThan(System.currentTimeMillis() - 1000);
    }

    @Test
    void crewOnAGunlessBoatHasNothingToFire() {
        add("ski", "Skuter", VesselClass.JETSKI, 7.0); // beside Ala
        board("ala", "ski");
        world.fire("ala", "port", 1.0);
        assertThat(tick().projectiles()).isEmpty();
    }

    private final Map<String, WebSocketSession> sessions = new HashMap<>();

    private SimulationEngine handlerEngine;

    /** A browser tab: a mocked session that records the frames sent to it. */
    private List<String> connect(SimulationWebSocketHandler handler, String sessionId, String userId)
        throws Exception {
        WebSocketSession session = mock(WebSocketSession.class);
        Map<String, Object> attributes = new HashMap<>();
        attributes.put("userId", userId);
        attributes.put("userName", "P" + userId);
        when(session.getId()).thenReturn(sessionId);
        when(session.isOpen()).thenReturn(true);
        when(session.getAttributes()).thenReturn(attributes);
        List<String> frames = new ArrayList<>();
        doAnswer(inv -> frames.add(((TextMessage) inv.getArgument(0)).getPayload())).when(session).sendMessage(any());
        handler.afterConnectionEstablished(session);
        // Out of the lobby onto the shared small lake (the browser and the picker would do it).
        handlerEngine.assignBoat("user-" + userId, "P" + userId);
        sessions.put(sessionId, session);
        return frames;
    }

    @Test
    void boardingGoesOverTheSocketOnlyToThePlayersConcerned() throws Exception {
        ObjectMapper mapper = new ObjectMapper().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        SimulationWebSocketHandler handler = new SimulationWebSocketHandler(mapper, engine, 3, 15_000);
        EngineTicks ticks = new EngineTicks(engine);
        handlerEngine = engine;
        List<String> cap = connect(handler, "s1", "1");
        List<String> ala = connect(handler, "s2", "2");
        List<String> bob = connect(handler, "s3", "3");
        LakeWorld lake = engine.worldForTest(engine.lakeOf("user-1"));
        ticks.step();
        // Two of them side by side on open water, the third far off.
        TerrainGrid keel = WorldMap.generate(lake.weatherRequest().seed(), LakeSize.SMALL).keelTerrain();
        double[] spot = null;
        for (double y = 2; y < 14 && spot == null; y += 0.5) {
            for (double x = 2; x < 26 && spot == null; x += 0.5) {
                if (keel.sdfAt(x, y) >= 1.5 && keel.sdfAt(x, y + 2) >= 1.5) {
                    spot = new double[] {x, y};
                }
            }
        }
        assertThat(spot).as("open water on the small lake").isNotNull();
        for (String id : List.of("user-1", "user-2", "user-3")) {
            BoatState b = lake.boatForTest(id);
            b.setVessel(VesselClass.SLOOP);
            b.setX(id.equals("user-3") ? (spot[0] > 14 ? 2 : 26) : spot[0]);
            b.setY(id.equals("user-2") ? spot[1] + 2 : spot[1]);
            b.setSpeed(0);
            b.setAnchored(true);
        }
        handler.handleMessage(sessions.get("s2"), new TextMessage("{\"type\":\"boardRequest\",\"id\":\"user-1\"}"));
        ticks.step();
        JsonNode captain = mapper.readTree(cap.get(cap.size() - 1)).get("crew");
        assertThat(captain.get("requests")).singleElement()
            .satisfies(r -> assertThat(r.get("id").asText()).isEqualTo("user-2"));
        assertThat(mapper.readTree(ala.get(ala.size() - 1)).get("crew").get("outgoing").get("id").asText())
            .isEqualTo("user-1");
        assertThat(mapper.readTree(bob.get(bob.size() - 1)).has("crew")).as("nobody else's business").isFalse();

        handler.handleMessage(sessions.get("s1"),
            new TextMessage("{\"type\":\"boardAnswer\",\"id\":\"user-2\",\"accept\":true}"));
        ticks.step();
        JsonNode frame = mapper.readTree(bob.get(bob.size() - 1));
        JsonNode host = null;
        for (JsonNode b : frame.get("boats")) {
            if (b.get("boatId").asText().equals("user-1")) {
                host = b;
            }
        }
        assertThat(host).isNotNull();
        assertThat(host.get("crew").get(0).get("name").asText()).isEqualTo("P2");
        assertThat(frame.get("lakeBoats").asInt()).isEqualTo(3);

        handler.handleMessage(sessions.get("s2"), new TextMessage("{\"type\":\"disembark\"}"));
        ticks.step();
        assertThat(lake.boatForTest("user-2")).isNotNull();
    }
}
