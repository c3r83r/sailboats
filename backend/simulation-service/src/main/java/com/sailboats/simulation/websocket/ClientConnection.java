package com.sailboats.simulation.websocket;

import com.sailboats.common.ratelimit.TokenBucket;
import java.io.IOException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.adapter.NativeWebSocketSession;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * One browser connection. Sending never blocks the simulation thread: frames go
 * out through the container's async API with at most one frame in flight. While
 * a frame is still being written, newer frames are simply dropped (game state is
 * "latest wins", the next snapshot follows 50 ms later). A client whose frame has
 * been stuck longer than the stall timeout is disconnected.
 */
final class ClientConnection {

    private static final Logger log = LoggerFactory.getLogger(ClientConnection.class);

    // Control traffic: the client helm loop sends at most ~25 msg/s.
    private static final double MESSAGE_BURST = 60;
    private static final double MESSAGES_PER_SECOND = 40;
    // Lake changes (join/create) rebuild worlds, so they are rate limited hard.
    private static final double LAKE_OP_BURST = 3;
    private static final double LAKE_OPS_PER_SECOND = 1.0 / 3.0;
    // A client is closed for flooding only when it keeps exceeding the rate:
    // this many throttled messages within one window. (The count used to run
    // for the whole session, so a long game with the odd burst - a held key
    // auto-repeating - eventually got an honest player kicked.)
    private static final int MAX_DROPPED_MESSAGES = 200;
    private static final long DROP_WINDOW_NANOS = 10_000_000_000L;

    final WebSocketSession session;
    final String boatId;
    final String userId;
    final String quotedBoatId;
    final TokenBucket messages = new TokenBucket(MESSAGE_BURST, MESSAGES_PER_SECOND);
    final TokenBucket lakeOps = new TokenBucket(LAKE_OP_BURST, LAKE_OPS_PER_SECOND);
    // Vessel switches have their own budget (they must not eat the lake-change one).
    final TokenBucket vesselOps = new TokenBucket(2, 0.5);
    // Placing / removing / clearing marks: a few clicks in a row, then 2 a second.
    static final double MARK_OP_BURST = 5;
    static final double MARK_OPS_PER_SECOND = 2;
    final TokenBucket markOps = new TokenBucket(MARK_OP_BURST, MARK_OPS_PER_SECOND);
    // Boarding requests / answers / getting off: a few clicks, then one a second.
    final TokenBucket crewOps = new TokenBucket(4, 1);

    private final long stallTimeoutMs;
    private final AtomicBoolean sending = new AtomicBoolean(false);
    private final jakarta.websocket.RemoteEndpoint.Async async;
    private volatile long sendStartedAt;
    private int droppedMessages;
    private long dropWindowStart = System.nanoTime();

    /** Lake whose (static) islands this client already received; tick thread only. */
    String islandsSentFor;
    /** In the lobby (no boat yet): the lake list went out at least once since it got there. */
    boolean lobbySent;

    /**
     * Lake and versions of the player marks this client already received
     * (see {@code MarkBoard}); tick thread only. A frame that was not accepted
     * does not count, so the marks go out again with the next one.
     */
    String marksSentFor;
    long sharedMarksSent = -1;
    long myMarksSent = -1;

    ClientConnection(WebSocketSession session, String boatId, String userId, String quotedBoatId, long stallTimeoutMs) {
        this.session = session;
        this.boatId = boatId;
        this.userId = userId;
        this.quotedBoatId = quotedBoatId;
        this.stallTimeoutMs = stallTimeoutMs;
        this.async = nativeAsync(session, stallTimeoutMs);
    }

    boolean isOpen() {
        return session.isOpen();
    }

    /**
     * Hands a frame to the transport without blocking.
     *
     * @return true if the frame was accepted for sending, false if it was dropped
     */
    boolean offer(String text) {
        if (!session.isOpen()) {
            return false;
        }
        long now = System.currentTimeMillis();
        if (!sending.compareAndSet(false, true)) {
            if (now - sendStartedAt > stallTimeoutMs) {
                close(CloseStatus.SESSION_NOT_RELIABLE);
            }
            return false;
        }
        sendStartedAt = now;
        try {
            if (async != null) {
                async.sendText(text, result -> {
                    sending.set(false);
                    if (!result.isOK()) {
                        close(CloseStatus.SESSION_NOT_RELIABLE);
                    }
                });
            } else {
                // Fallback for non-JSR-356 sessions (tests): synchronous send.
                session.sendMessage(new TextMessage(text));
                sending.set(false);
            }
            return true;
        } catch (IOException | RuntimeException ex) {
            sending.set(false);
            close(CloseStatus.SESSION_NOT_RELIABLE);
            return false;
        }
    }

    /** Counts a throttled inbound message; closes the session if the client keeps flooding. */
    void recordDroppedMessage() {
        recordDroppedMessage(System.nanoTime());
    }

    void recordDroppedMessage(long now) {
        if (now - dropWindowStart > DROP_WINDOW_NANOS) {
            dropWindowStart = now;
            droppedMessages = 0;
        }
        droppedMessages++;
        if (droppedMessages > MAX_DROPPED_MESSAGES) {
            close(CloseStatus.POLICY_VIOLATION.withReason("Too many messages"));
        }
    }

    void close(CloseStatus status) {
        try {
            if (session.isOpen()) {
                session.close(status);
            }
        } catch (IOException | RuntimeException ex) {
            log.debug("Closing session {} failed: {}", session.getId(), ex.toString());
        }
    }

    private static jakarta.websocket.RemoteEndpoint.Async nativeAsync(WebSocketSession session, long timeoutMs) {
        if (session instanceof NativeWebSocketSession nativeSession) {
            jakarta.websocket.Session ns = nativeSession.getNativeSession(jakarta.websocket.Session.class);
            if (ns != null) {
                jakarta.websocket.RemoteEndpoint.Async remote = ns.getAsyncRemote();
                remote.setSendTimeout(timeoutMs);
                return remote;
            }
        }
        return null;
    }
}
