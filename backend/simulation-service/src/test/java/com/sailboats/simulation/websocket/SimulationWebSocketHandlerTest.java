package com.sailboats.simulation.websocket;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class SimulationWebSocketHandlerTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void composeProducesValidJsonWithAndWithoutIslands() throws Exception {
        String base = "{\"serverTime\":1,\"boats\":[]}";

        JsonNode withIslands = mapper.readTree(
            SimulationWebSocketHandler.compose("\"user-1\"", "\"islands\":[{\"id\":\"i1\"}],\"map\":{\"seed\":7}", base));
        assertThat(withIslands.get("yourBoatId").asText()).isEqualTo("user-1");
        assertThat(withIslands.get("islands").get(0).get("id").asText()).isEqualTo("i1");
        assertThat(withIslands.get("serverTime").asLong()).isEqualTo(1);
        assertThat(withIslands.get("map").get("seed").asLong()).isEqualTo(7);

        JsonNode withoutIslands = mapper.readTree(SimulationWebSocketHandler.compose("\"user-1\"", null, base));
        assertThat(withoutIslands.has("islands")).isFalse();
        assertThat(withoutIslands.get("boats").isArray()).isTrue();
    }

    @Test
    void composeHandlesAnEmptyBase() throws Exception {
        JsonNode node = mapper.readTree(SimulationWebSocketHandler.compose("\"b\"", null, "{}"));
        assertThat(node.get("yourBoatId").asText()).isEqualTo("b");
    }
}
