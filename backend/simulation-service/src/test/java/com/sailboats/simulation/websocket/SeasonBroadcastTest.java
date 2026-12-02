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
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/** A lake created in winter says so in every frame and in the lake list; a summer lake's frames stay as they were. */
class SeasonBroadcastTest {

    private final ObjectMapper mapper = new ObjectMapper()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);

    @Test
    void aWinterLakeIsAnnouncedInEveryFrameAndInTheLakeList() throws Exception {
        SimulationEngine engine = new SimulationEngine(WeatherFeed.NONE);
        SimulationWebSocketHandler handler = new SimulationWebSocketHandler(mapper, engine, 3, 15_000);
        EngineTicks ticks = new EngineTicks(engine);
        WebSocketSession session = mock(WebSocketSession.class);
        List<String> frames = new ArrayList<>();
        Map<String, Object> attributes = new HashMap<>();
        attributes.put("userId", "1");
        attributes.put("userName", "Ala");
        when(session.getId()).thenReturn("s1");
        when(session.isOpen()).thenReturn(true);
        when(session.getAttributes()).thenReturn(attributes);
        doAnswer(inv -> frames.add(((TextMessage) inv.getArgument(0)).getPayload())).when(session).sendMessage(any());
        handler.afterConnectionEstablished(session);

        // In the lobby first: no boat, the lake list to choose from.
        ticks.step();
        JsonNode lobby = mapper.readTree(frames.get(frames.size() - 1));
        assertThat(lobby.path("lobby").asBoolean()).isTrue();
        assertThat(lobby.has("lakes")).isTrue();
        assertThat(lobby.path("boats").size()).isZero();
        assertThat(engine.isAssigned("user-1")).as("no boat launched before a lake and a craft are chosen").isFalse();

        // A craft first (only remembered), then a lake: the boat is launched there with it.
        handler.handleMessage(session, new TextMessage("{\"type\":\"chooseVessel\",\"vessel\":\"schooner\"}"));
        handler.handleMessage(session, new TextMessage(
            "{\"type\":\"createLake\",\"size\":\"SMALL\",\"bots\":false,\"name\":\"Letni\"}"));
        ticks.step();
        JsonNode summer = mapper.readTree(frames.get(frames.size() - 1));
        assertThat(summer.has("lobby")).isFalse();
        assertThat(summer.has("season")).as("summer: nothing extra").isFalse();
        assertThat(summer.path("boats").get(0).path("vessel").asText()).isEqualTo("schooner");
        // Back to the yacht for the rest (its ice counterpart is the two-seat iceboat).
        handler.handleMessage(session, new TextMessage("{\"type\":\"chooseVessel\",\"vessel\":\"sloop\"}"));

        handler.handleMessage(session, new TextMessage(
            "{\"type\":\"createLake\",\"size\":\"SMALL\",\"bots\":false,\"name\":\"Mroźny\",\"season\":\"winter\"}"));
        frames.clear();
        ticks.steps(25); // the lake list goes out about once a second
        JsonNode withLakes = null;
        for (String frame : frames) {
            JsonNode node = mapper.readTree(frame);
            assertThat(node.path("season").asText()).isEqualTo("winter");
            if (node.has("lakes")) {
                withLakes = node;
            }
        }
        assertThat(withLakes).isNotNull();
        JsonNode lake = null;
        for (JsonNode l : withLakes.get("lakes")) {
            if ("Mroźny".equals(l.get("name").asText())) {
                lake = l;
            }
        }
        assertThat(lake).isNotNull();
        assertThat(lake.get("season").asText()).isEqualTo("winter");
        JsonNode boat = withLakes.get("boats").get(0);
        assertThat(boat.get("vessel").asText()).as("arrived with the yacht: on skates now").isEqualTo("iceboat_duo");

        // An unknown season is summer.
        handler.handleMessage(session, new TextMessage(
            "{\"type\":\"createLake\",\"size\":\"SMALL\",\"bots\":false,\"name\":\"Ciepły\",\"season\":\"monsoon\"}"));
        frames.clear();
        ticks.steps(2);
        JsonNode last = mapper.readTree(frames.get(frames.size() - 1));
        assertThat(last.get("lakeName").asText()).isEqualTo("Ciepły");
        assertThat(last.has("season")).isFalse();
        assertThat(last.get("boats").get(0).get("vessel").asText()).isEqualTo("sloop");
    }
}
