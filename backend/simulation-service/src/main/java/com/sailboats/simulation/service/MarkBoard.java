package com.sailboats.simulation.service;

import com.sailboats.common.dto.MarkDto;
import java.util.List;
import java.util.Map;

/**
 * What the players of one lake have marked, as of the end of a tick:
 * immutable, rebuilt only when a mark changes (see {@link PlayerMarks}).
 *
 * <p>Every change takes a new version from one counter per lake, so the
 * broadcast can tell what a client has not received yet: {@code sharedVersion}
 * covers the marks everyone sees, {@link Mine#version()} one player's own.
 *
 * @param shared every shared mark on the lake (everyone sees them)
 * @param mine   each player's private marks, by owner (boat) id
 */
public record MarkBoard(long sharedVersion, List<MarkDto> shared, Map<String, Mine> mine) {

    public static final MarkBoard EMPTY = new MarkBoard(0, List.of(), Map.of());

    /** One player's private marks and their version (0 = never had any). */
    public record Mine(long version, List<MarkDto> marks) {

        public static final Mine NONE = new Mine(0, List.of());
    }

    /** The private marks of {@code ownerId} (none for a player who never placed one). */
    public Mine mineOf(String ownerId) {
        Mine m = ownerId == null ? null : mine.get(ownerId);
        return m == null ? Mine.NONE : m;
    }
}
