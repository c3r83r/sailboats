package com.sailboats.common.dto;

/**
 * A player sailing as crew aboard another player's boat (see {@link BoatStateDto#crew()}).
 * Their own boat is out of the water meanwhile, so their score rides along here.
 */
public record CrewMemberDto(String id, String name, int kills, int deaths) {
}
