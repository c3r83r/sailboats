package com.sailboats.simulation.model;

/**
 * Helm input of one boat. Keelboats use rudder / sailTrim / heelLoad / anchored.
 * Boards add: windsurf {@code rake} (-1 bow .. +1 stern), kite {@code kitePos}
 * (target across the wind window, -1 left .. +1 right seen downwind) with the
 * bar in {@code sailTrim}; {@code rigDown} = rider wants the rig / kite in the
 * water, {@code zenith} = park the kite overhead, {@code jump} = held jump key
 * (kite: send the kite up to 12 and hold it there; windsurf: pop off a wave),
 * {@code walk} = rider on foot (shallows, beach): -1 back .. +1 forward,
 * {@code kiteSteer} = bar tilt (-1 pull left .. +1 pull right) turning the kite,
 * {@code kiteAuto} = autopilot flies the kite to {@code kitePos} instead.
 * Keelboats with an outboard: {@code engineDown} (lowered into the water),
 * {@code engineOn} (running) and {@code throttle} -1 (full astern) .. 0
 * (neutral) .. 1 (full ahead).
 * Jet ski: {@code rudder} is the handlebar and {@code throttle} runs from -1
 * (full astern) over 0 (idle) to 1 (full ahead); nothing else applies.
 * Keelboats and big multihulls: {@code foresail} = the headsail set (Foresail
 * id, null = the working jib), {@code winged} = the jib poled out wing on wing.
 */
public record ControlInput(
    String boatId,
    double rudder,
    double sailTrim,
    double heelLoad,
    boolean anchored,
    double rake,
    double kitePos,
    boolean rigDown,
    boolean zenith,
    boolean jump,
    double walk,
    double kiteSteer,
    boolean kiteAuto,
    boolean engineDown,
    boolean engineOn,
    double throttle,
    String foresail,
    boolean winged
) {
    /** Input with the outboard, without a headsail choice (the working jib). */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, null, false);
    }

    /** Keelboat-only input (tests, bots). */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, 0, 0, false, false, false, 0, 0, false);
    }

    /** Input without the outboard (boards, tests). */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, false, false, 0);
    }
}
