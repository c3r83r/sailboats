package com.sailboats.auth.web;

import com.sailboats.common.ratelimit.KeyedRateLimiter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Per-IP throttling of the credential endpoints. BCrypt (cost 12) makes every
 * login/registration deliberately expensive, so without a limit a single client
 * could burn the CPU or brute-force passwords. Behind the Caddy edge the client
 * IP comes from X-Forwarded-For (server.forward-headers-strategy=native).
 */
@Component
public class AuthRateLimitFilter extends OncePerRequestFilter {

    private final Map<String, KeyedRateLimiter> limiters;

    public AuthRateLimitFilter(@Value("${app.rate-limit.login-burst:10}") double loginBurst,
                               @Value("${app.rate-limit.login-per-minute:10}") double loginPerMinute,
                               @Value("${app.rate-limit.register-burst:5}") double registerBurst,
                               @Value("${app.rate-limit.register-per-minute:3}") double registerPerMinute,
                               @Value("${app.rate-limit.refresh-burst:30}") double refreshBurst,
                               @Value("${app.rate-limit.refresh-per-minute:30}") double refreshPerMinute) {
        this.limiters = Map.of(
            "/api/auth/login", new KeyedRateLimiter(loginBurst, loginPerMinute / 60.0),
            "/api/auth/register", new KeyedRateLimiter(registerBurst, registerPerMinute / 60.0),
            "/api/auth/refresh", new KeyedRateLimiter(refreshBurst, refreshPerMinute / 60.0));
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !"POST".equals(request.getMethod()) || !limiters.containsKey(request.getRequestURI());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        KeyedRateLimiter limiter = limiters.get(request.getRequestURI());
        String clientIp = request.getRemoteAddr();
        if (limiter.tryConsume(clientIp)) {
            chain.doFilter(request, response);
            return;
        }
        response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
        response.setHeader(HttpHeaders.RETRY_AFTER, Long.toString(limiter.retryAfterSeconds(clientIp)));
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.getWriter().write("{\"error\":\"Too many requests\"}");
    }

    @Scheduled(fixedDelayString = "PT10M")
    void evictIdleBuckets() {
        limiters.values().forEach(KeyedRateLimiter::evictIdle);
    }
}
