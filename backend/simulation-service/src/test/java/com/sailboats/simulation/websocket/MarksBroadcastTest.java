package com.sailboats.simulation.websocket;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sailboats.simulation.service.EngineTicks;
import com.sailboats.simulation.service.SimulationEngine;
import com.sailboats.simulation.weather.WeatherFeed;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * Player marks over the wire: requests are rate limited, marks go out only to
 * clients that have not seen them yet (a private one only to its owner), and
 * never in the base snapshot every client shares.
 */
class MarksBroadcastTest {

    // Spring Boot's mapper ignores unknown fields; so does this one.
    private final ObjectMapper mapper = new ObjectMapper()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
    private SimulationEngine engine;
    private SimulationWebSocketHandler handler;
    private EngineTicks ticks;
    private Client ala;
    private Client ola;

    /** A browser tab: a mocked session that records every frame sent to it. */
    private static final class Client {
        final WebSocketSession session = mock(WebSocketSession.class);
        final List<String> frames = new ArrayList<>();
        int framesToDrop;

        Client(String sessionId, String userId, String name) throws IOException {
            Map<String, Object> attributes = new HashMap<>();
            attributes.put("userId", userId);
            attributes.put("userName", name);
            when(session.getId()).thenReturn(sessionId);
            when(session.isOpen()).thenReturn(true);
            when(session.getAttributes()).thenReturn(attributes);
            doAnswer(inv -> {
                if (framesToDrop > 0) {
                    framesToDrop--;
                    throw new IOException("frame not accepted");
                }
                frames.add(((TextMessage) inv.getArgument(0)).getPayload());
                return null;
            }).when(session).sendMessage(any());
        }

        String boatId() {
            return "user-" + session.getAttributes().get("userId");
        }
    }

    @BeforeEach
    void setUp() throws Exception {
        engine = new SimulationEngine(WeatherFeed.NONE);
        handler = new SimulationWebSocketHandler(mapper, engine, 3, 15_000);
        ticks = new EngineTicks(engine);
        ala = new Client("s1", "1", "Ala");
        ola = new Client("s2", "2", "Ola");
        handler.afterConnectionEstablished(ala.session);
        handler.afterConnectionEstablished(ola.session);
        // Out of the lobby onto the shared small lake (the browser and the picker would do it).
        engine.assignBoat(ala.boatId(), "Ala");
        engine.assignBoat(ola.boatId(), "Ola");
        assertThat(engine.lakeOf(ala.boatId())).isEqualTo(engine.lakeOf(ola.boatId()));
    }

    private void send(Client client, String json) throws Exception {
        handler.handleMessage(client.session, new TextMessage(json));
    }

    private JsonNode last(Client client) throws Exception {
        return mapper.readTree(client.frames.get(client.frames.size() - 1));
    }

    private static List<String> ids(JsonNode marks) {
        List<String> out = new ArrayList<>();
        marks.forEach(m -> out.add(m.get("id").asText()));
        return out;
    }

    @Test
    void theMarksGoOutOnJoiningThenOnlyAfterAChange() throws Exception {
        ticks.step();
        JsonNode first = last(ala);
        assertThat(first.has("marks")).as("first frame on the lake").isTrue();
        assertThat(first.get("marks").get("shared")).isEmpty();
        assertThat(first.get("marks").get("mine")).isEmpty();

        ticks.steps(3);
        assertThat(ala.frames).hasSize(4);
        for (String frame : ala.frames.subList(1, 4)) {
            assertThat(mapper.readTree(frame).has("marks")).as("nothing changed").isFalse();
        }

        send(ala, "{\"type\":\"placeMark\",\"shared\":true}");
        ticks.step();
        JsonNode changed = last(ala);
        assertThat(changed.get("marks").get("shared")).singleElement().satisfies(m -> {
            assertThat(m.get("number").asInt()).isEqualTo(1);
            assertThat(m.get("ownerName").asText()).isEqualTo("Ala");
            assertThat(m.get("ownerId").asText()).isEqualTo(ala.boatId());
            assertThat(m.get("shared").asBoolean()).isTrue();
        });
        assertThat(last(ola).get("marks").get("shared")).as("everyone sees a shared mark").hasSize(1);

        ticks.step();
        assertThat(last(ala).has("marks")).isFalse();
        assertThat(last(ola).has("marks")).isFalse();
    }

    @Test
    void privateMarksNeverReachAnotherPlayer() throws Exception {
        ticks.step();
        send(ala, "{\"type\":\"placeMark\",\"shared\":false}");
        send(ala, "{\"type\":\"placeMark\"}");
        ticks.step();
        JsonNode alas = last(ala).get("marks");
        assertThat(alas.get("mine")).hasSize(2);
        assertThat(alas.get("shared")).isEmpty();
        List<String> privateIds = ids(alas.get("mine"));

        // Ola saw no change at all: she gets no marks fragment for Ala's private buoys.
        assertThat(last(ola).has("marks")).isFalse();
        send(ola, "{\"type\":\"placeMark\",\"shared\":true}");
        ticks.steps(3);
        for (String frame : ola.frames) {
            JsonNode node = mapper.readTree(frame);
            for (String id : privateIds) {
                assertThat(frame).as("Ala's private mark in Ola's frame").doesNotContain("\"" + id + "\"");
            }
            if (node.has("marks")) {
                assertThat(node.get("marks").get("mine")).as("Ola has none of her own").isEmpty();
            }
        }
        // Ala gets Ola's shared mark next to her own private ones.
        JsonNode update = mapper.readTree(ala.frames.get(2)).get("marks");
        assertThat(update.get("shared")).hasSize(1);
        assertThat(ids(update.get("mine"))).containsExactlyElementsOf(privateIds);
    }

    @Test
    void aFrameThatWasNotAcceptedIsFollowedByTheMarksAgain() throws Exception {
        ticks.step();
        send(ala, "{\"type\":\"placeMark\",\"x\":1.0,\"y\":0.8}");
        ala.framesToDrop = 1;
        ticks.step();
        int received = ala.frames.size();
        ticks.step();
        assertThat(ala.frames).hasSize(received + 1);
        JsonNode marks = last(ala).get("marks");
        assertThat(marks).as("the dropped update is sent again").isNotNull();
        assertThat(marks.get("mine")).singleElement().satisfies(m -> {
            assertThat(m.get("x").asDouble()).isEqualTo(1.0);
            assertThat(m.get("y").asDouble()).isEqualTo(0.8);
            assertThat(m.get("number").asInt()).isEqualTo(1);
        });
        ticks.step();
        assertThat(last(ala).has("marks")).as("and then only once").isFalse();
    }

    @Test
    void theBaseSnapshotCarriesNoMarks() throws Exception {
        send(ala, "{\"type\":\"placeMark\",\"shared\":true}");
        ticks.step();
        String alas = ala.frames.get(0);
        String olas = ola.frames.get(0);
        // The frames differ only by the per-client fields placed before the shared base.
        int baseAt = alas.indexOf("\"serverTime\"");
        assertThat(baseAt).isPositive();
        String base = alas.substring(baseAt);
        assertThat(olas).endsWith(base);
        assertThat(base).doesNotContain("\"marks\"", "ownerName");
    }

    @Test
    void markRequestsAreRateLimited() throws Exception {
        ticks.step();
        for (int i = 0; i < 8; i++) {
            send(ala, "{\"type\":\"placeMark\",\"x\":" + (1.0 + i * 0.5) + ",\"y\":0.8}");
        }
        send(ala, "{\"type\":\"clearMarks\",\"shared\":false}"); // over the budget as well
        ticks.step();
        JsonNode mine = last(ala).get("marks").get("mine");
        assertThat(mine).as("a burst of %s, then the bucket is empty", ClientConnection.MARK_OP_BURST)
            .hasSize((int) ClientConnection.MARK_OP_BURST);
        // Other input is not held up by it.
        send(ala, "{\"type\":\"controls\",\"rudder\":0.5,\"anchored\":false}");
        ticks.step();
        JsonNode boat = null;
        for (JsonNode b : last(ala).get("boats")) {
            if (b.get("boatId").asText().equals(ala.boatId())) {
                boat = b;
            }
        }
        assertThat(boat).isNotNull();
        assertThat(boat.get("rudder").asDouble()).isEqualTo(0.5);
    }

    @Test
    void removingAndClearingGoOutToo() throws Exception {
        ticks.step();
        send(ala, "{\"type\":\"placeMark\",\"x\":1.0,\"y\":0.8}");
        send(ala, "{\"type\":\"placeMark\",\"x\":2.0,\"y\":0.8}");
        send(ala, "{\"type\":\"placeMark\",\"shared\":true,\"x\":3.0,\"y\":0.8}");
        ticks.step();
        JsonNode marks = last(ala).get("marks");
        String first = marks.get("mine").get(0).get("id").asText();
        String shared = marks.get("shared").get(0).get("id").asText();

        send(ala, "{\"type\":\"removeMark\",\"id\":\"" + first + "\"}");
        ticks.step();
        assertThat(last(ala).get("marks").get("mine")).hasSize(1);

        send(ola, "{\"type\":\"removeMark\",\"id\":\"" + shared + "\"}"); // not hers
        ticks.step();
        assertThat(last(ola).has("marks")).isFalse();

        send(ala, "{\"type\":\"clearMarks\",\"shared\":true}");
        ticks.step();
        assertThat(last(ala).get("marks").get("shared")).isEmpty();
        assertThat(last(ala).get("marks").get("mine")).hasSize(1);
        assertThat(last(ola).get("marks").get("shared")).isEmpty();
    }
}
