package com.sailboats.common.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import lombok.Builder;

/**
 * One boat in a snapshot (20 Hz). Fields that only matter for some vessels
 * (board, kite, windsurf, outboard) are null - and left out of the JSON - for
 * the others, which keeps a keelboat at its old size.
 */
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public record BoatStateDto(
    String boatId,
    String name,
    double x,
    double y,
    double heading,
    double speed,
    double rudder,
    double sailTrim,
    boolean anchored,
    double health,
    boolean sunk,
    int kills,
    int deaths,
    boolean bot,
    double heel,
    boolean capsized,
    double windDir,
    double windKnots,
    // True only while repairing at a quay (else omitted).
    Boolean repairing,
    String vessel,
    // True only while planing (else omitted).
    Boolean planing,
    // Kite only: kite in the air.
    Boolean kiteUp,
    // Milliseconds until this boat may switch vessel (omitted when allowed).
    Long vesselLockMs,
    // Kite only: on its quarter-sphere wind window, azimuth vs. true downwind and elevation (deg).
    Double kiteAngle,
    Double kiteElevation,
    Boolean kiteZenith,
    // Boards: rig / kite in the water. Windsurf: rig rake (-1 bow .. +1 stern).
    Boolean rigDown,
    Double rake,
    // Boards: in the air, height (m); windsurf board pitch (deg, + nose up) while airborne.
    Boolean airborne,
    Double jumpHeight,
    Double jumpPitch,
    // Timing aids: windsurf wave face ahead (0..1), kite edge tension (0..1).
    Double ramp,
    Double edge,
    // Landing verdict for a few seconds after touchdown (clean, stall, flat, hard,
    // crash, catapult); last jump height (m) and airtime (s); best landed jump (m).
    String landing,
    Double lastJumpHeight,
    Double lastJumpAir,
    Double bestJump,
    // Boards on foot (shallows or beach); ashore = on the sand; swimming = in deep water, rig down.
    Boolean walking,
    Boolean ashore,
    Boolean swimming,
    // Kite only: heading on the window (deg, 0 = up, +90 = right as the rider sees it),
    // bar tilt (-1 pull left .. +1 pull right), window turned by the apparent wind (deg).
    Double kiteHeading,
    Double kiteSteer,
    Double kiteWindowShift,
    // Keelboats with an outboard: lowered, running, throttle (-1 full astern .. 0 neutral .. 1 full ahead).
    Boolean engineDown,
    Boolean engineOn,
    Double throttle,
    // True only while going astern (outboard, jet ski): the hull moves stern first,
    // the speed above stays positive (else omitted).
    Boolean reversing,
    // Players aboard as crew (besides the captain), in boarding order; omitted when none.
    List<CrewMemberDto> crew,
    // Milliseconds until the guns can fire again: one reload for the boat, shared by
    // everyone aboard (omitted when ready or unarmed).
    Long reloadMs,
    // The headsail set when it is not the working jib: genoa, code0, gennaker, spinnaker.
    String foresail,
    // Wing-on-wing: the jib poled out on the side opposite the main (omitted when not).
    Boolean winged,
    // Kite: riding switch (toeside), omitted when heelside.
    Boolean switchStance,
    // Aircraft only: height above the ground or water below (m), vertical speed (m/s,
    // + = climbing), airspeed along the nose (units/s, x10 = HUD knots like the wind),
    // in the air, sitting on the water (on its floats), rotor / engine / burner power
    // (0..1), nose pitch (deg, + = up), a stalled wing (only while stalled), the
    // balloon's envelope heat (0..1) and the paraglider wing's inflation (0..1).
    Double altitude,
    Double climb,
    Double airspeed,
    Boolean flying,
    Boolean onWater,
    Double power,
    Double pitch,
    Boolean stalled,
    Double heat,
    Double wing,
    // Kites and windsurf rigs: the size picked (Gear table index, area in m2) and whether the
    // kite is a ram-air foil kite (omitted otherwise).
    Integer gearIdx,
    Double gearSize,
    Boolean gearFoil,
    // Surfers only: paddle, riding or wipeout; the position on the wave face (0 crest .. 1 trough,
    // omitted without a swell); the swell's height (m); how ready the pop-up is (0..1); the foil's
    // ride height (m); the last pop-up verdict (small, early, late, slow, wipeout) for a moment;
    // the last pump stroke's quality (0..1, for a moment).
    String surf,
    Double surfWave,
    Double surfHeight,
    Double surfCatch,
    Double foilHeight,
    String surfNote,
    Double surfPump,
    // Foiling craft only: up on the foil (omitted when not), the hull's / board's
    // height above the water (m, omitted at 0), the splash-down that just ended a
    // flight while it is shown ("breach": too high, "ventilated": too hard a turn,
    // "grounded": the foil struck the bottom, "nosedive": the big trimaran's bows
    // dug in) and a pump stroke in progress (every foil but the big trimaran).
    Boolean foiling,
    Double rideHeight,
    String splashdown,
    Boolean pumping,
    // Wingfoil only: the size of the hand-held wing (m2, 3..7), picked for the wind.
    Double wingSize,
    // Surfers only: where the swell travels, relative to the board's nose (deg,
    // -180..180, + = to the right; 0 = the wave comes from behind, as it should
    // when paddling for it). Omitted without a swell.
    Double surfDir,
    // For a few seconds after a craft change asked for in place: "here" (launched
    // where the player was) or "harbour" (it did not fit there: launched from port).
    String vesselNote
) {
}
