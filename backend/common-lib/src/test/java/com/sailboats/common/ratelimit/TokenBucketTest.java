package com.sailboats.common.ratelimit;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class TokenBucketTest {

    @Test
    void allowsBurstUpToCapacityThenThrottles() {
        TokenBucket bucket = new TokenBucket(3, 1, 0);
        long t = 0;
        assertThat(bucket.tryConsume(t)).isTrue();
        assertThat(bucket.tryConsume(t)).isTrue();
        assertThat(bucket.tryConsume(t)).isTrue();
        assertThat(bucket.tryConsume(t)).isFalse();
    }

    @Test
    void refillsOverTime() {
        TokenBucket bucket = new TokenBucket(1, 2, 0); // 2 tokens per second
        long t = 0;
        assertThat(bucket.tryConsume(t)).isTrue();
        assertThat(bucket.tryConsume(t + 100_000_000L)).isFalse(); // 0.1 s -> 0.2 token
        assertThat(bucket.tryConsume(t + 600_000_000L)).isTrue(); // 0.6 s -> 1.2 tokens
    }

    @Test
    void keyedLimiterIsolatesKeys() {
        KeyedRateLimiter limiter = new KeyedRateLimiter(1, 0.01);
        assertThat(limiter.tryConsume("a")).isTrue();
        assertThat(limiter.tryConsume("a")).isFalse();
        assertThat(limiter.tryConsume("b")).isTrue();
        assertThat(limiter.retryAfterSeconds("a")).isPositive();
    }
}
