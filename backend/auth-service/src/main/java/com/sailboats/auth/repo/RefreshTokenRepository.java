package com.sailboats.auth.repo;

import com.sailboats.auth.domain.RefreshTokenEntity;
import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RefreshTokenRepository extends JpaRepository<RefreshTokenEntity, UUID> {

    Optional<RefreshTokenEntity> findByTokenHash(String tokenHash);

    /** Revokes every still-active refresh token of a user (suspected token theft). */
    @Modifying
    @Query("update RefreshTokenEntity t set t.revoked = true, t.revokedAt = :now "
        + "where t.userId = :userId and t.revoked = false")
    int revokeAllForUser(@Param("userId") UUID userId, @Param("now") OffsetDateTime now);

    /** Deletes expired tokens and tokens revoked before the cutoff. */
    @Modifying
    @Query("delete from RefreshTokenEntity t where t.expiresAt < :now "
        + "or (t.revoked = true and t.revokedAt < :revokedBefore) "
        + "or (t.revoked = true and t.revokedAt is null and t.createdAt < :revokedBefore)")
    int deleteStale(@Param("now") OffsetDateTime now, @Param("revokedBefore") OffsetDateTime revokedBefore);
}
