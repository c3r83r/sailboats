package com.sailboats.auth.service;

import com.sailboats.auth.domain.RefreshTokenEntity;
import com.sailboats.auth.domain.UserEntity;
import com.sailboats.auth.repo.RefreshTokenRepository;
import com.sailboats.auth.repo.UserRepository;
import com.sailboats.auth.security.JwtService;
import com.sailboats.auth.web.dto.AuthResponse;
import com.sailboats.auth.web.dto.UserDto;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class AuthService {

    private static final Logger log = LoggerFactory.getLogger(AuthService.class);

    /** BCrypt only looks at the first 72 bytes of a password. */
    static final int MAX_PASSWORD_BYTES = 72;
    private static final long REVOKED_RETENTION_DAYS = 7;

    private final UserRepository userRepository;
    private final RefreshTokenRepository refreshTokenRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;
    private final long refreshTtlSeconds;
    private final long reuseGraceSeconds;
    private final SecureRandom secureRandom = new SecureRandom();
    // Compared against when the email is unknown, so a login takes the same time
    // whether or not the account exists (no account enumeration by timing).
    private final String dummyPasswordHash;

    public AuthService(UserRepository userRepository,
                       RefreshTokenRepository refreshTokenRepository,
                       PasswordEncoder passwordEncoder,
                       JwtService jwtService,
                       @Value("${app.refresh.ttl-days}") long refreshTtlDays,
                       @Value("${app.refresh.reuse-grace-seconds:60}") long reuseGraceSeconds) {
        this.userRepository = userRepository;
        this.refreshTokenRepository = refreshTokenRepository;
        this.passwordEncoder = passwordEncoder;
        this.jwtService = jwtService;
        this.refreshTtlSeconds = refreshTtlDays * 24 * 3600;
        this.reuseGraceSeconds = reuseGraceSeconds;
        this.dummyPasswordHash = passwordEncoder.encode("dummy-password-for-timing-" + UUID.randomUUID());
    }

    /** Access token + raw (un-hashed) refresh token to hand back to the client. */
    public record AuthResult(AuthResponse response, String refreshToken) {
    }

    @Transactional
    public AuthResult register(String email, String rawPassword, String displayName) {
        if (tooLong(rawPassword)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Password too long");
        }
        String normalizedEmail = normalizeEmail(email);
        if (userRepository.existsByEmail(normalizedEmail)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Email already in use");
        }
        UserEntity user = new UserEntity();
        user.setId(UUID.randomUUID());
        user.setEmail(normalizedEmail);
        user.setPasswordHash(passwordEncoder.encode(rawPassword));
        user.setDisplayName(displayName.trim());
        user.setCreatedAt(OffsetDateTime.now());
        user.setLastActiveAt(user.getCreatedAt());
        try {
            // Flush now so a concurrent registration of the same email surfaces
            // here (unique constraint) and maps to 409 instead of a 500 at commit.
            userRepository.saveAndFlush(user);
        } catch (DataIntegrityViolationException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Email already in use");
        }
        return issueTokens(user);
    }

    @Transactional
    public AuthResult login(String email, String rawPassword) {
        Optional<UserEntity> found = userRepository.findByEmail(normalizeEmail(email));
        boolean ok;
        if (found.isEmpty() || tooLong(rawPassword)) {
            passwordEncoder.matches(truncate(rawPassword), dummyPasswordHash);
            ok = false;
        } else {
            ok = passwordEncoder.matches(rawPassword, found.get().getPasswordHash());
        }
        if (!ok) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid credentials");
        }
        UserEntity user = found.get();
        user.setLastActiveAt(OffsetDateTime.now());
        userRepository.save(user);
        return issueTokens(user);
    }

    @Transactional(noRollbackFor = ResponseStatusException.class)
    public AuthResult refresh(String rawRefreshToken) {
        if (rawRefreshToken == null || rawRefreshToken.isBlank()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Missing refresh token");
        }
        RefreshTokenEntity stored = refreshTokenRepository.findByTokenHash(hash(rawRefreshToken))
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid refresh token"));
        OffsetDateTime now = OffsetDateTime.now();
        if (stored.isRevoked()) {
            OffsetDateTime revokedAt = stored.getRevokedAt();
            if (revokedAt == null || revokedAt.plusSeconds(reuseGraceSeconds).isBefore(now)) {
                // A long-rotated token came back: someone else may hold a copy.
                // Revoke every session of the user (noRollbackFor keeps this write).
                int revoked = refreshTokenRepository.revokeAllForUser(stored.getUserId(), now);
                log.warn("Refresh token reuse detected for user {}; revoked {} active token(s)",
                    stored.getUserId(), revoked);
            }
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Revoked refresh token");
        }
        if (stored.getExpiresAt().isBefore(now)) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Expired refresh token");
        }
        // Rotate: the old token can never be used for a new session again.
        stored.setRevoked(true);
        stored.setRevokedAt(now);
        refreshTokenRepository.save(stored);
        UserEntity user = userRepository.findById(stored.getUserId())
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Unknown user"));
        user.setLastActiveAt(now);
        userRepository.save(user);
        return issueTokens(user);
    }

    @Transactional
    public void logout(String rawRefreshToken) {
        if (rawRefreshToken == null || rawRefreshToken.isBlank()) {
            return;
        }
        refreshTokenRepository.findByTokenHash(hash(rawRefreshToken)).ifPresent(token -> {
            if (!token.isRevoked()) {
                token.setRevoked(true);
                token.setRevokedAt(OffsetDateTime.now());
                refreshTokenRepository.save(token);
            }
        });
    }

    /** Housekeeping: drop expired and long-revoked refresh tokens every 6 hours. */
    @Scheduled(fixedDelayString = "PT6H", initialDelayString = "PT5M")
    @Transactional
    public void purgeStaleRefreshTokens() {
        OffsetDateTime now = OffsetDateTime.now();
        int deleted = refreshTokenRepository.deleteStale(now, now.minusDays(REVOKED_RETENTION_DAYS));
        if (deleted > 0) {
            log.info("Purged {} stale refresh token(s)", deleted);
        }
    }

    private AuthResult issueTokens(UserEntity user) {
        String accessToken = jwtService.issueAccessToken(user);
        String rawRefresh = generateRefreshToken();

        RefreshTokenEntity entity = new RefreshTokenEntity();
        entity.setId(UUID.randomUUID());
        entity.setUserId(user.getId());
        entity.setTokenHash(hash(rawRefresh));
        entity.setExpiresAt(OffsetDateTime.now().plusSeconds(refreshTtlSeconds));
        entity.setRevoked(false);
        entity.setCreatedAt(OffsetDateTime.now());
        refreshTokenRepository.save(entity);

        UserDto userDto = new UserDto(user.getId().toString(), user.getEmail(), user.getDisplayName());
        AuthResponse response = new AuthResponse(accessToken, jwtService.getAccessTtlSeconds(), userDto);
        return new AuthResult(response, rawRefresh);
    }

    public long getRefreshTtlSeconds() {
        return refreshTtlSeconds;
    }

    static boolean tooLong(String rawPassword) {
        return rawPassword != null && rawPassword.getBytes(StandardCharsets.UTF_8).length > MAX_PASSWORD_BYTES;
    }

    private static String truncate(String rawPassword) {
        if (rawPassword == null) {
            return "";
        }
        return rawPassword.length() > MAX_PASSWORD_BYTES / 4 ? rawPassword.substring(0, MAX_PASSWORD_BYTES / 4) : rawPassword;
    }

    private static String normalizeEmail(String email) {
        return email.trim().toLowerCase(java.util.Locale.ROOT);
    }

    private String generateRefreshToken() {
        byte[] bytes = new byte[32];
        secureRandom.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String hash(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 not available", ex);
        }
    }
}
