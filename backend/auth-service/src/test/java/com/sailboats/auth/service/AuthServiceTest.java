package com.sailboats.auth.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.sailboats.auth.domain.RefreshTokenEntity;
import com.sailboats.auth.domain.UserEntity;
import com.sailboats.auth.repo.RefreshTokenRepository;
import com.sailboats.auth.repo.UserRepository;
import com.sailboats.auth.security.JwtService;
import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.server.ResponseStatusException;

@ExtendWith(MockitoExtension.class)
class AuthServiceTest {

    @Mock
    private UserRepository userRepository;
    @Mock
    private RefreshTokenRepository refreshTokenRepository;

    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder(4);
    private AuthService service;

    @BeforeEach
    void setUp() {
        JwtService jwt = new JwtService("test-secret-that-is-long-enough-for-hs256-0123456789", 900);
        service = new AuthService(userRepository, refreshTokenRepository, encoder, jwt, 30, 60);
    }

    @Test
    void concurrentRegistrationOfSameEmailMapsTo409() {
        when(userRepository.existsByEmail("a@b.pl")).thenReturn(false);
        when(userRepository.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException("dup"));

        assertThatThrownBy(() -> service.register(" A@b.pl ", "password1", "Ala"))
            .isInstanceOfSatisfying(ResponseStatusException.class,
                ex -> assertThat(ex.getStatusCode()).isEqualTo(HttpStatus.CONFLICT));
    }

    @Test
    void passwordsLongerThan72BytesAreRejected() {
        String tooLong = "ą".repeat(37); // 74 bytes in UTF-8, only 37 characters
        assertThat(AuthService.tooLong(tooLong)).isTrue();
        assertThatThrownBy(() -> service.register("a@b.pl", tooLong, "Ala"))
            .isInstanceOfSatisfying(ResponseStatusException.class,
                ex -> assertThat(ex.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    @Test
    void unknownEmailFailsLikeAWrongPassword() {
        when(userRepository.findByEmail("nobody@b.pl")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.login("nobody@b.pl", "password1"))
            .isInstanceOfSatisfying(ResponseStatusException.class,
                ex -> assertThat(ex.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED));
    }

    @Test
    void loginWithCorrectPasswordIssuesTokens() {
        UserEntity user = user();
        user.setPasswordHash(encoder.encode("password1"));
        when(userRepository.findByEmail("ala@b.pl")).thenReturn(Optional.of(user));

        AuthService.AuthResult result = service.login("Ala@B.pl", "password1");

        assertThat(result.response().accessToken()).isNotBlank();
        assertThat(result.refreshToken()).isNotBlank();
    }

    @Test
    void reusingALongRotatedTokenRevokesAllSessions() {
        RefreshTokenEntity stolen = token(true, OffsetDateTime.now().minusMinutes(10));
        when(refreshTokenRepository.findByTokenHash(anyString())).thenReturn(Optional.of(stolen));

        assertThatThrownBy(() -> service.refresh("raw-token"))
            .isInstanceOf(ResponseStatusException.class);
        verify(refreshTokenRepository).revokeAllForUser(eq(stolen.getUserId()), any());
    }

    @Test
    void parallelRefreshWithinGraceDoesNotRevokeEverything() {
        RefreshTokenEntity justRotated = token(true, OffsetDateTime.now().minusSeconds(2));
        when(refreshTokenRepository.findByTokenHash(anyString())).thenReturn(Optional.of(justRotated));

        assertThatThrownBy(() -> service.refresh("raw-token"))
            .isInstanceOf(ResponseStatusException.class);
        verify(refreshTokenRepository, never()).revokeAllForUser(any(), any());
    }

    private static UserEntity user() {
        UserEntity user = new UserEntity();
        user.setId(UUID.randomUUID());
        user.setEmail("ala@b.pl");
        user.setDisplayName("Ala");
        user.setCreatedAt(OffsetDateTime.now());
        return user;
    }

    private static RefreshTokenEntity token(boolean revoked, OffsetDateTime revokedAt) {
        RefreshTokenEntity token = new RefreshTokenEntity();
        token.setId(UUID.randomUUID());
        token.setUserId(UUID.randomUUID());
        token.setTokenHash("h");
        token.setExpiresAt(OffsetDateTime.now().plusDays(1));
        token.setRevoked(revoked);
        token.setRevokedAt(revokedAt);
        token.setCreatedAt(OffsetDateTime.now().minusDays(1));
        return token;
    }
}
