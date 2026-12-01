package com.sailboats.simulation.config;

import com.sailboats.simulation.security.AuthHandshakeInterceptor;
import com.sailboats.simulation.websocket.SimulationWebSocketHandler;
import java.util.Arrays;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer, WebMvcConfigurer {

    private final SimulationWebSocketHandler simulationWebSocketHandler;
    private final AuthHandshakeInterceptor authHandshakeInterceptor;
    private final String[] allowedOrigins;

    public WebSocketConfig(SimulationWebSocketHandler simulationWebSocketHandler,
                           AuthHandshakeInterceptor authHandshakeInterceptor,
                           @Value("${app.cors.allowed-origins:http://localhost:4200}") String allowedOrigins) {
        this.simulationWebSocketHandler = simulationWebSocketHandler;
        this.authHandshakeInterceptor = authHandshakeInterceptor;
        this.allowedOrigins = parseOrigins(allowedOrigins);
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        // Same-origin requests (behind the Caddy edge) are always accepted; the
        // list only matters for cross-origin clients such as `ng serve` in dev.
        registry.addHandler(simulationWebSocketHandler, "/ws/simulation")
            .addInterceptors(authHandshakeInterceptor)
            .setAllowedOriginPatterns(allowedOrigins);
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/simulation/public/**")
            .allowedOriginPatterns(allowedOrigins)
            .allowedMethods("GET");
    }

    /** Caps inbound frame size and closes dead (silent) connections. */
    @Bean
    public ServletServerContainerFactoryBean webSocketContainer(
            @Value("${app.ws.max-text-message-bytes:8192}") int maxTextMessageBytes,
            @Value("${app.ws.idle-timeout-ms:120000}") long idleTimeoutMs) {
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(maxTextMessageBytes);
        container.setMaxBinaryMessageBufferSize(1024);
        container.setMaxSessionIdleTimeout(idleTimeoutMs);
        return container;
    }

    static String[] parseOrigins(String allowedOrigins) {
        if (allowedOrigins == null || allowedOrigins.isBlank()) {
            return new String[0];
        }
        return Arrays.stream(allowedOrigins.split(","))
            .map(String::trim)
            .filter(origin -> !origin.isEmpty())
            .toArray(String[]::new);
    }
}
