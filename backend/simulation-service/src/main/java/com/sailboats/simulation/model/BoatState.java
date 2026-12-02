package com.sailboats.simulation.model;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@AllArgsConstructor
@NoArgsConstructor
public class BoatState {
    private String boatId;
    private String name;
    private double x;
    private double y;
    private double heading;
    private double speed;
    private double rudder;
    private double sailTrim;
    private boolean anchored;
    // Combat state: hull integrity 0..100, sinking flag and timers.
    private double health;
    private boolean sunk;
    private long sunkAt;
    private long lastFireAt;
    // Throttles grounding damage so running aground grinds the hull gradually.
    private long lastGroundAt;
    // Scoreboard: confirmed sinks of other boats and times sunk.
    private int kills;
    private int deaths;
    // AI boat flag: true for server-controlled bots, false for human players.
    private boolean bot;
    // True once a human has actually HIT this bot with cannon fire; bots stay
    // peaceful until struck this way (merely firing at/missing them never
    // provokes retaliation).
    private boolean provoked;
    // Heel angle in degrees (signed: + = leaning to starboard, - = to port),
    // driven by the lateral rig force. Integrated smoothly each tick.
    private double heel;
    // How hard the sails are sheeted/loaded (0..1), sent by the client. Drives
    // the heeling force independently of forward drive, so over-sheeting heels
    // (and can capsize) the boat even when it kills the drive.
    private double heelLoad;
    // The headsail set (the client's choice, from the class's wardrobe) and whether
    // the jib is poled out wing on wing; the sail caps how much drive counts.
    private Foresail foresail = Foresail.JIB;
    private boolean winged;
    // Kite: riding switch (toeside, back to the kite) instead of the usual heelside.
    private boolean switchStance;
    // Gear: index into the kite / sail size table of the rig (-1 = none picked yet) and the rig kind it was picked for.
    private int gearIdx = -1;
    private int gearKind;
    // Capsize (knockdown): true while the boat is laid flat by an over-heel; it
    // lies dead in the water until it rights itself after CAPSIZE_RECOVER_MS.
    private boolean capsized;
    private long capsizedAt;
    // True wind at the boat this tick (direction it blows toward, knots).
    private double windDir;
    private double windKnots;
    // Anchored at a harbour quay and being repaired this tick.
    private boolean repairing;
    // Vessel class (handling, guns, size) and its transient visual states.
    private VesselClass vessel = VesselClass.SLOOP;
    private boolean planing;
    private boolean kiteUp;
    // Last time the hull took damage (switching vessel is locked for a while).
    private long lastDamagedAt;
    // Boards. Windsurf rig rake (-1 bow .. +1 stern). Kite position on its wind
    // window (quarter sphere): azimuth vs. downwind and elevation, in degrees,
    // plus the rider's target across the window and the zenith park.
    private double rake;
    private double kitePosTarget;
    private double kiteAngle;
    private double kiteElevation = 35;
    private boolean zenith;
    // Rig / kite actually in the water vs. what the rider wants; raising the rig
    // (uphaul) or relaunching the kite takes a moment.
    private boolean rigDown = true;
    private boolean rigWantedUp;
    private long rigUpAt;
    // Jumps (boards): height above the water (m), vertical speed (m/s), board
    // pitch in the air (deg, + nose up), the jump key and its short latch.
    private boolean airborne;
    private double jumpZ;
    private double jumpVz;
    private double jumpPitch;
    private double jumpPeak;
    private long jumpStartAt;
    private boolean jumpHeld;
    private int jumpLatch;
    // Kite: the send toward 12 in progress, how well it started, edge tension.
    private boolean kiteSending;
    private double sendQuality;
    private double edge;
    // Windsurf: wave face ahead (0..1), for timing the pop.
    private double ramp;
    // Last jump: landing verdict (shown briefly), height, airtime; best landed jump.
    private String lastLanding;
    private long landingAt;
    private double lastJumpHeight;
    private double lastJumpAir;
    private double bestJump;
    // On foot (boards): standing in the shallows or on a beach with the rig
    // down, the rider walks the board (walkInput -1 back .. +1 forward).
    private boolean walking;
    private boolean ashore;
    private boolean swimming;
    // Keelboats: which side the wind was on last tick (+1 / -1), to catch a gybe.
    private int windSide;
    // Kite: since when the wind has been too light to keep it flying (0 = fine).
    private long lowWindSince;
    private double walkInput;
    // Kite flight: where its leading edge points in the kite's own frame (deg,
    // 0 = up toward the zenith, +90 = toward a larger azimuth, 180 = down), the
    // rider's bar tilt, autopilot, and how far the apparent wind has turned the
    // window (deg, + = to the right).
    private double kiteHeading;
    private double kiteSteer;
    private boolean kiteAuto;
    private double kiteShift;
    // Kite: its speed along the nose (deg of the window per second), how fast it
    // is turning (deg/s), the bar tilt actually flying it (the rider's or the
    // autopilot's), the half-width of the window where it parks (deg around the
    // apparent downwind), its pull (smoothed), and the climb from the water to
    // its riding spot right after a (re)launch, which the autopilot flies.
    private double kiteSpeed;
    private double kiteTurnRate;
    private double kiteBarTilt;
    private double kiteEdge = 72;
    private double kitePull;
    private boolean kiteLaunching;
    // Going astern, stern first (jet ski; keelboats under the outboard): the
    // speed itself stays non-negative, this flag flips the direction of motion.
    private boolean reversing;
    // Outboard (keelboats): lowered into the water, running, throttle -1 (full
    // astern) .. 0 (neutral) .. 1 (full ahead).
    private boolean engineDown;
    private boolean engineOn;
    private double throttle;
    // Aircraft (service/Aircraft): altitude above the lake's surface level (m),
    // vertical speed (m/s, + = up), airspeed along the nose (units/s, - = flying
    // backwards), in the air / on the water (on the floats), the up/down control
    // (-1..1: collective, elevator, burner / vent, big ears; the paramotor's
    // throttle lever 0..1), rotor / engine / burner power (0..1), the nose pitch
    // for the models (deg, + = up), the balloon envelope's heat (0..1), the
    // paraglider wing's inflation (0..1), a stalled wing, the velocity over the
    // ground (units/s) and since when the helicopter's rotor has been idle.
    private double altitude;
    private double climb;
    private double airspeed;
    private boolean flying;
    private boolean onWater;
    private double airLift;
    private double power;
    private double pitch;
    private double heat;
    private double wing;
    private boolean stalled;
    private double groundVx;
    private double groundVy;
    private long idleSince;
    // Surfers (service/Surfing): paddle / riding / wipeout, since when, the wave
    // window position (0 crest .. 1 trough, NaN = no swell), the swell's height
    // (m), the foil's lift (0..1), the last pop-up verdict and when, the pump key
    // and its last stroke, a pop-up retry lock.
    private String surfState = "paddle";
    private long surfSince;
    private double surfWave = Double.NaN;
    private double surfHeightM;
    private double surfCatch;
    private double foilLift;
    private String surfNote;
    private long surfNoteAt;
    private boolean pumpHeld;
    private long pumpAt;
    private double pumpEfficiency;
    private long surfLockUntil;
    // Where the swell travels relative to the board's nose (deg, + = right; NaN = no swell).
    private double surfDir = Double.NaN;
    // The last craft change asked for "here": launched in place ("here") or sent
    // to port as it did not fit there ("harbour"), and when.
    private String vesselNote;
    private long vesselNoteAt;
    // Foiling craft (service/Foils): up on the foil, the hull's / board's height
    // above the water (m), the speed the flight control (rider, wand) is trimmed
    // for (units/s), still climbing out after the take-off, how far a hard turn
    // has ventilated the foil (0..1) and the last splash-down (what ended the
    // flight, and when). The last pump stroke is the surfers' pumpAt above: a
    // boat is either a surfer or a foiling craft, and both reset it at spawn.
    private boolean foiling;
    private double rideHeight;
    private double foilTrimSpeed;
    private boolean foilClimbing;
    private double foilVent;
    private String splashdown;
    private long splashdownAt;
    // Wingfoil: the wing the rider has in hand (m2, 3..7; 0 = not chosen yet).
    private double wingSize;
}
