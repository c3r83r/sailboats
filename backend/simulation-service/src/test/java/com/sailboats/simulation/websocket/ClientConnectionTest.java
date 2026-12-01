package com.sailboats.simulation.websocket;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

class ClientConnectionTest {

    private static final long SECOND = 1_000_000_000L;

    private static WebSocketSession openSession() {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.isOpen()).thenReturn(true);
        when(session.getId()).thenReturn("s1");
        return session;
    }

    @Test
    void theOddBurstOverALongGameNeverAddsUpToAKick() throws Exception {
        WebSocketSession session = openSession();
        ClientConnection c = new ClientConnection(session, "user-1", "1", "\"user-1\"", 15_000);
        long now = System.nanoTime();
        // An hour of play with a burst of 50 throttled messages every 30 seconds.
        for (int burst = 0; burst < 120; burst++) {
            for (int i = 0; i < 50; i++) {
                c.recordDroppedMessage(now);
            }
            now += 30 * SECOND;
        }
        verify(session, never()).close(any(CloseStatus.class));
    }

    @Test
    void aClientThatKeepsFloodingIsClosed() throws Exception {
        WebSocketSession session = openSession();
        ClientConnection c = new ClientConnection(session, "user-1", "1", "\"user-1\"", 15_000);
        long now = System.nanoTime();
        for (int i = 0; i < 250; i++) {
            c.recordDroppedMessage(now + i * (SECOND / 50)); // 50 throttled messages a second
        }
        verify(session, atLeastOnce()).close(any(CloseStatus.class));
    }
}
