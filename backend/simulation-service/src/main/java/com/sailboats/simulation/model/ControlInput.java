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
 * Aircraft (see service/Aircraft): {@code rudder} turns, {@code throttle} is
 * the W/S lever (helicopter: speed -1 back .. 1 ahead; floatplane: power 0..1;
 * paragliders: speed bar + / brakes -) and {@code lift} the up/down control
 * (helicopter: collective, floatplane: elevator, balloon: burner + / vent -,
 * paraglider: big ears -, paramotor: its throttle 0..1).
 * Keelboats and big multihulls: {@code foresail} = the headsail set (Foresail
 * id, null = the working jib), {@code winged} = the jib poled out wing on wing.
 * Kites and windsurfers: {@code gearIdx} = the wanted kite / sail size (Gear table index, -1 = keep).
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
    double lift,
    String foresail,
    boolean winged,
    boolean switchStance,
    int gearIdx
) {
    /** Everything but the gear size request (-1 = keep the size). */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle,
                        double lift, String foresail, boolean winged, boolean switchStance) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, lift, foresail, winged, switchStance, -1);
    }

    /** Everything but the kite's switch stance (ridden heelside). */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle,
                        double lift, String foresail, boolean winged) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, lift, foresail, winged, false, -1);
    }

    /** Input with the outboard, without the aircraft control or a headsail choice. */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, 0, null, false);
    }

    /** Aircraft input: with the up/down control, no headsail. */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle,
                        double lift) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, lift, null, false);
    }

    /** Keelboat input with the headsail set and the wing, no aircraft control. */
    public ControlInput(String boatId, double rudder, double sailTrim, double heelLoad, boolean anchored,
                        double rake, double kitePos, boolean rigDown, boolean zenith, boolean jump, double walk,
                        double kiteSteer, boolean kiteAuto, boolean engineDown, boolean engineOn, double throttle,
                        String foresail, boolean winged) {
        this(boatId, rudder, sailTrim, heelLoad, anchored, rake, kitePos, rigDown, zenith, jump, walk, kiteSteer,
            kiteAuto, engineDown, engineOn, throttle, 0, foresail, winged);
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

    /** Aircraft input (tests): turn, the W/S lever and the up/down control. */
    public static ControlInput flight(String boatId, double turn, double lever, double lift) {
        return new ControlInput(boatId, turn, 0, 0, false, 0, 0, false, false, false, 0, 0, false, false, false,
            lever, lift);
    }
}
