package com.sailboats.simulation.service;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/**
 * What one player sees of the boarding business, as of the last tick (see
 * {@link Crew}): sent only to that player, only while there is something.
 *
 * @param requests players asking to come aboard this player's boat, oldest first
 * @param outgoing this player's own request, waiting for the captain
 * @param notice   the latest outcome for this player (a few seconds; a new {@code seq} = a new one)
 */
@JsonInclude(JsonInclude.Include.NON_EMPTY)
public record CrewView(List<Request> requests, Request outgoing, Notice notice) {

    /** The other player (requester or captain) and the time left to answer. */
    public record Request(String id, String name, long expiresInMs) {
    }

    /** An outcome: {@code code} says what happened (the client words it), {@code name} with whom. */
    public record Notice(long seq, String code, String name) {
    }
}
