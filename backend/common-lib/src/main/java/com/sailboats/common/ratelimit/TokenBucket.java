package com.sailboats.common.ratelimit;

/**
 * Classic token bucket: holds up to {@code capacity} tokens and refills
 * continuously at {@code refillPerSecond}. Thread-safe; cheap enough to keep one
 * per WebSocket session or per client IP.
 */
public final class TokenBucket {

    private final double capacity;
    private final double refillPerNano;
    private double tokens;
    private long lastRefillNanos;
    private long lastUsedNanos;

    public TokenBucket(double capacity, double refillPerSecond) {
        this(capacity, refillPerSecond, System.nanoTime());
    }

    TokenBucket(double capacity, double refillPerSecond, long nowNanos) {
        if (capacity <= 0 || refillPerSecond <= 0) {
            throw new IllegalArgumentException("capacity and refill rate must be positive");
        }
        this.capacity = capacity;
        this.refillPerNano = refillPerSecond / 1_000_000_000.0;
        this.tokens = capacity;
        this.lastRefillNanos = nowNanos;
        this.lastUsedNanos = lastRefillNanos;
    }

    /** Takes one token if available. */
    public boolean tryConsume() {
        return tryConsume(System.nanoTime());
    }

    synchronized boolean tryConsume(long nowNanos) {
        refill(nowNanos);
        lastUsedNanos = nowNanos;
        if (tokens >= 1.0) {
            tokens -= 1.0;
            return true;
        }
        return false;
    }

    /** Seconds until the next token is available (0 when one is available now). */
    public synchronized long secondsUntilNextToken() {
        refill(System.nanoTime());
        if (tokens >= 1.0) {
            return 0;
        }
        double missingNanos = (1.0 - tokens) / refillPerNano;
        return Math.max(1, (long) Math.ceil(missingNanos / 1_000_000_000.0));
    }

    synchronized long lastUsedNanos() {
        return lastUsedNanos;
    }

    private void refill(long nowNanos) {
        long elapsed = nowNanos - lastRefillNanos;
        if (elapsed > 0) {
            tokens = Math.min(capacity, tokens + elapsed * refillPerNano);
            lastRefillNanos = nowNanos;
        }
    }
}
