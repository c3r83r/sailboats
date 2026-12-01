package com.sailboats.common.ratelimit;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/**
 * One {@link TokenBucket} per key (e.g. client IP). Idle buckets are evicted so
 * the map cannot grow without bound when many distinct clients pass through.
 */
public final class KeyedRateLimiter {

    private static final int EVICTION_THRESHOLD = 10_000;

    private final double capacity;
    private final double refillPerSecond;
    private final long idleEvictNanos;
    private final Map<String, TokenBucket> buckets = new ConcurrentHashMap<>();

    public KeyedRateLimiter(double capacity, double refillPerSecond) {
        this.capacity = capacity;
        this.refillPerSecond = refillPerSecond;
        // A bucket idle long enough to have fully refilled carries no state.
        double secondsToFull = capacity / refillPerSecond;
        this.idleEvictNanos = TimeUnit.SECONDS.toNanos((long) Math.ceil(secondsToFull) + 60);
    }

    /** Takes one token for {@code key}; false means the caller should be throttled. */
    public boolean tryConsume(String key) {
        if (buckets.size() > EVICTION_THRESHOLD) {
            evictIdle();
        }
        return buckets.computeIfAbsent(key, k -> new TokenBucket(capacity, refillPerSecond)).tryConsume();
    }

    /** Suggested Retry-After in seconds for a throttled key. */
    public long retryAfterSeconds(String key) {
        TokenBucket bucket = buckets.get(key);
        return bucket == null ? 1 : bucket.secondsUntilNextToken();
    }

    public void evictIdle() {
        long now = System.nanoTime();
        buckets.entrySet().removeIf(e -> now - e.getValue().lastUsedNanos() > idleEvictNanos);
    }

    int size() {
        return buckets.size();
    }
}
