package com.sailboats.simulation.service;

import com.sailboats.common.dto.CrewMemberDto;
import com.sailboats.simulation.model.BoatState;
import com.sailboats.simulation.model.VesselClass;
import com.sailboats.simulation.world.TerrainGrid;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.Consumer;

/**
 * Players sailing as crew aboard other players' boats on one lake.
 *
 * <p>A player close to another player's boat (from any vessel, both going
 * slowly) asks to come aboard; the captain says yes or no within
 * {@link #ANSWER_MS} (silence is a no). Aboard, the player's own boat is out of
 * the water - it waits here with its class, hull and score - and they ride the
 * captain's boat: no helm, but a hand on the guns, and a manned battery
 * reloads faster ({@link #reloadFactor}). Getting off puts the own boat back
 * alongside, at rest, on the side with more open water (at the nearest harbour
 * when there is no water for it alongside). The crew is put off by itself when
 * the captain leaves the lake, changes to a boat with fewer places (the last
 * aboard go first) or sinks - then, like the wreck, they relaunch from the
 * nearest harbour once it goes down.
 *
 * <p>Orders come from the WebSocket threads and queue up; everything else runs
 * on the tick thread. Who is aboard is also read from other threads (player
 * counts, the fire guard), hence the concurrent map.
 */
final class Crew {

    // Places for crew besides the captain. Outside the vessel table on purpose:
    // a class not listed here takes nobody.
    private static final Map<VesselClass, Integer> PLACES = new EnumMap<>(Map.of(
        VesselClass.SCHOONER, 5,
        VesselClass.SLOOP, 3,
        VesselClass.OMEGA, 2,
        VesselClass.JETSKI, 1, // the pillion seat
        VesselClass.CATAMARAN, 1, // a two-hander
        VesselClass.LUXCAT, 6,
        VesselClass.TRIMARAN, 8,
        VesselClass.MOTORYACHT, 6,
        VesselClass.ICEBOAT_DUO, 1, // the iceboats seat as many as their models show aboard
        VesselClass.ICEBOAT_CLASSIC, 4));

    /** Boarding range, hull to hull (world units; 1 ~ 5 m): about 20 m. */
    static final double BOARD_RANGE = 4.0;
    /** When the captain says yes the two may have drifted apart this far (~30 m). */
    static final double KEEP_RANGE = 6.0;
    /** Nobody steps across at speed: each boat at most 1.5 units/s (6 kn on the HUD)... */
    static final double BOARD_MAX_SPEED = 1.5;
    /** ...and the two moving together, within 0.75 units/s (3 kn) of each other. */
    static final double BOARD_MAX_RELATIVE_SPEED = 0.75;
    /** The captain has this long to answer; then the request lapses (a no). */
    static final long ANSWER_MS = 20_000;
    /** After a no, the same player may ask the same captain again only after this. */
    static final long REASK_MS = 10_000;
    /** Requests a captain can have waiting at once (more would only flood the prompt). */
    static final int MAX_REQUESTS = 4;
    /** An outcome stays in the player's view this long (the client shows it once). */
    static final long NOTICE_MS = 4_000;
    /** Each crew member at the guns cuts the reload by this share, at most by the cap. */
    static final double RELOAD_CUT_PER_HAND = 0.10;
    static final double RELOAD_CUT_MAX = 0.30;
    // Putting off: water between the two hulls, and the depth a boat needs
    // around it beyond its own radius (alongside / at a quay).
    private static final double ALONGSIDE_GAP = 0.5;
    private static final double ALONGSIDE_WATER = 0.25;
    private static final double QUAY_WATER = 0.6;

    private enum Op { REQUEST, ANSWER, CANCEL, DISEMBARK, PUT_OFF, LEFT }

    private record Order(Op op, String player, String other, boolean accept, BoatState gone) {
    }

    /** A crew member: whose boat they sail on, their own boat (out of the water), boarding order. */
    private record Aboard(String captainId, BoatState boat, long seq) {
    }

    private record Request(String requesterId, String captainId, long expiresAt) {
    }

    private record Notice(long seq, String code, String name, long until) {
    }

    private final Map<String, BoatState> boats;
    private final TerrainGrid terrain;
    private final TerrainGrid keelTerrain;
    private final List<double[]> docks;
    private final double worldWidth;
    private final double worldHeight;
    private final Consumer<BoatState> relaunch;
    private final long sinkMs;

    private final Queue<Order> orders = new ConcurrentLinkedQueue<>();
    private final Map<String, Aboard> aboard = new ConcurrentHashMap<>();
    private final List<Request> requests = new ArrayList<>();
    private final Map<String, Long> declinedAt = new HashMap<>();
    private final Map<String, Notice> notices = new HashMap<>();
    private long boardSeq;
    private long noticeSeq;
    private Map<String, CrewView> views = Map.of();
    private Map<String, List<CrewMemberDto>> lists = Map.of();

    /**
     * @param boats    the lake's boats (a crew member's leaves it while aboard)
     * @param relaunch puts a boat back afloat at rest from a harbour, full hull (a sunk boat's relaunch)
     * @param sinkMs   how long a wreck takes before it relaunches
     */
    Crew(Map<String, BoatState> boats, TerrainGrid terrain, TerrainGrid keelTerrain, List<double[]> docks,
         double worldWidth, double worldHeight, Consumer<BoatState> relaunch, long sinkMs) {
        this.boats = boats;
        this.terrain = terrain;
        this.keelTerrain = keelTerrain;
        this.docks = docks;
        this.worldWidth = worldWidth;
        this.worldHeight = worldHeight;
        this.relaunch = relaunch;
        this.sinkMs = sinkMs;
    }

    /** Places for crew besides the captain (0 = takes nobody). */
    static int places(VesselClass vessel) {
        return vessel == null ? 0 : PLACES.getOrDefault(vessel, 0);
    }

    /** Reload time factor of a battery manned by {@code hands} crew (1 = the captain alone). */
    static double reloadFactor(int hands) {
        return 1.0 - Math.min(RELOAD_CUT_MAX, RELOAD_CUT_PER_HAND * Math.max(0, hands));
    }

    // ---- Orders (any thread) ----------------------------------------------------

    void request(String requesterId, String captainId) {
        queue(Op.REQUEST, requesterId, captainId, false, null);
    }

    void answer(String captainId, String requesterId, boolean accept) {
        queue(Op.ANSWER, captainId, requesterId, accept, null);
    }

    void cancel(String requesterId) {
        queue(Op.CANCEL, requesterId, null, false, null);
    }

    void disembark(String crewId) {
        queue(Op.DISEMBARK, crewId, null, false, null);
    }

    void putOff(String captainId, String crewId) {
        queue(Op.PUT_OFF, captainId, crewId, false, null);
    }

    /** The player left the lake; {@code gone} is their boat as it was (null for a crew member). */
    void left(String playerId, BoatState gone) {
        queue(Op.LEFT, playerId, null, false, gone);
    }

    private void queue(Op op, String player, String other, boolean accept, BoatState gone) {
        if (player != null) {
            orders.add(new Order(op, player, other, accept, gone));
        }
    }

    // ---- Reads (any thread) -----------------------------------------------------

    boolean isAboard(String playerId) {
        return playerId != null && aboard.containsKey(playerId);
    }

    /** The boat a crew member sails on, or null. */
    String carrierOf(String playerId) {
        Aboard a = playerId == null ? null : aboard.get(playerId);
        return a == null ? null : a.captainId();
    }

    int aboardCount() {
        return aboard.size();
    }

    /** Crew aboard this captain's boat. */
    int handsOn(String captainId) {
        int n = 0;
        for (Aboard a : aboard.values()) {
            if (a.captainId().equals(captainId)) {
                n++;
            }
        }
        return n;
    }

    // ---- Tick thread ------------------------------------------------------------

    /** The crew aboard a boat as of the last tick (null when nobody is aboard). */
    List<CrewMemberDto> membersOf(String captainId) {
        return lists.get(captainId);
    }

    /** What the player sees as of the last tick (null when there is nothing). */
    CrewView viewOf(String playerId) {
        return views.get(playerId);
    }

    /** Applies the queued orders, lapses old requests, puts crew off where it must go, rebuilds the views. */
    void tick(long now) {
        Order order;
        while ((order = orders.poll()) != null) {
            apply(order, now);
        }
        for (Iterator<Request> it = requests.iterator(); it.hasNext(); ) {
            Request r = it.next();
            if (now >= r.expiresAt()) {
                it.remove();
                notice(r.requesterId(), "timeout", nameOf(r.captainId()), now);
            }
        }
        watchCaptains(now);
        rebuild(now);
    }

    private void apply(Order o, long now) {
        switch (o.op()) {
            case REQUEST -> request(o.player(), o.other(), now);
            case ANSWER -> answer(o.player(), o.other(), o.accept(), now);
            case CANCEL -> requests.removeIf(r -> r.requesterId().equals(o.player()));
            case DISEMBARK -> {
                Aboard a = aboard.get(o.player());
                if (a != null) {
                    putOff(o.player(), a, boats.get(a.captainId()), false);
                    notice(a.captainId(), "left", a.boat().getName(), now);
                }
            }
            case PUT_OFF -> {
                Aboard a = o.other() == null ? null : aboard.get(o.other());
                if (a != null && a.captainId().equals(o.player())) {
                    putOff(o.other(), a, boats.get(o.player()), false);
                    notice(o.other(), "putOff", nameOf(o.player()), now);
                }
            }
            case LEFT -> leave(o.player(), o.gone(), now);
        }
    }

    private void request(String requesterId, String captainId, long now) {
        if (captainId == null || captainId.equals(requesterId)) {
            return;
        }
        if (aboard.containsKey(requesterId)) {
            notice(requesterId, "alreadyCrew", nameOf(carrierOf(requesterId)), now);
            return;
        }
        BoatState me = boats.get(requesterId);
        if (me == null || me.isBot()) {
            return;
        }
        BoatState host = boats.get(captainId);
        String refusal = refusal(me, host, BOARD_RANGE, now);
        if (refusal == null && !moving(me, host)) {
            refusal = "fast";
        }
        Long declined = declinedAt.get(requesterId + '>' + captainId);
        if (refusal == null && declined != null && now - declined < REASK_MS) {
            refusal = "cooldown";
        }
        if (refusal == null && requests.stream().filter(r -> r.captainId().equals(captainId)
            && !r.requesterId().equals(requesterId)).count() >= MAX_REQUESTS) {
            refusal = "busy";
        }
        if (refusal != null) {
            notice(requesterId, refusal, host == null ? null : host.getName(), now);
            return;
        }
        // One request at a time: asking another boat withdraws the previous one.
        requests.removeIf(r -> r.requesterId().equals(requesterId));
        requests.add(new Request(requesterId, captainId, now + ANSWER_MS));
    }

    private void answer(String captainId, String requesterId, boolean accept, long now) {
        Request request = null;
        for (Request r : requests) {
            if (r.captainId().equals(captainId) && r.requesterId().equals(requesterId)) {
                request = r;
            }
        }
        if (request == null) {
            return; // lapsed, withdrawn, or not addressed to this captain
        }
        requests.remove(request);
        String captainName = nameOf(captainId);
        if (!accept) {
            declinedAt.put(requesterId + '>' + captainId, now);
            notice(requesterId, "declined", captainName, now);
            return;
        }
        BoatState me = boats.get(requesterId);
        BoatState host = boats.get(captainId);
        String refusal = me == null ? "gone" : refusal(me, host, KEEP_RANGE, now);
        if (refusal != null) {
            notice(requesterId, refusal, captainName, now);
            notice(captainId, "failed", nameOf(requesterId), now);
            return;
        }
        board(requesterId, me, captainId, host, now);
    }

    /**
     * Why {@code me} cannot board {@code host} now (null = it can): the host must
     * be a player's boat with a free place, neither boat in trouble or in a fight
     * (the vessel-switch lock), and the hulls within {@code range}.
     */
    private String refusal(BoatState me, BoatState host, double range, long now) {
        if (host == null) {
            return "gone";
        }
        if (host.isBot()) {
            return "bot";
        }
        int places = places(host.getVessel());
        if (places == 0) {
            return "noPlaces";
        }
        if (handsOn(host.getBoatId()) >= places) {
            return "full";
        }
        if (handsOn(me.getBoatId()) > 0) {
            return "hasCrew";
        }
        if (troubled(me) || troubled(host)) {
            return "notNow";
        }
        if (now - me.getLastDamagedAt() < LakeWorld.VESSEL_SWITCH_LOCK_MS
            || now - host.getLastDamagedAt() < LakeWorld.VESSEL_SWITCH_LOCK_MS) {
            return "combat";
        }
        double hulls = Math.hypot(host.getX() - me.getX(), host.getY() - me.getY())
            - host.getVessel().collisionRadius() - me.getVessel().collisionRadius();
        return hulls > range ? "far" : null;
    }

    private static boolean troubled(BoatState b) {
        // An aircraft's pilot stays at the controls: nobody steps across from (or into) one.
        return b.isSunk() || b.isCapsized() || b.isAirborne() || b.getVessel().aircraft();
    }

    // Both slow and moving together: no stepping across at speed.
    private static boolean moving(BoatState a, BoatState b) {
        if (a.getSpeed() > BOARD_MAX_SPEED || b.getSpeed() > BOARD_MAX_SPEED) {
            return false;
        }
        double ax = velocity(a, true);
        double ay = velocity(a, false);
        double bx = velocity(b, true);
        double by = velocity(b, false);
        return Math.hypot(ax - bx, ay - by) <= BOARD_MAX_RELATIVE_SPEED;
    }

    private static double velocity(BoatState b, boolean x) {
        double h = Math.toRadians(b.getHeading());
        double v = b.isReversing() ? -b.getSpeed() : b.getSpeed();
        return (x ? Math.cos(h) : Math.sin(h)) * v;
    }

    private void board(String id, BoatState boat, String captainId, BoatState host, long now) {
        // In the crew first, then out of the water: a reader counting players
        // in between sees one too many, never one too few.
        aboard.put(id, new Aboard(captainId, boat, ++boardSeq));
        boats.remove(id);
        String name = boat.getName();
        for (Iterator<Request> it = requests.iterator(); it.hasNext(); ) {
            Request r = it.next();
            if (r.requesterId().equals(id) || r.captainId().equals(id)) {
                it.remove();
                if (r.captainId().equals(id)) {
                    notice(r.requesterId(), "gone", name, now); // their captain went aboard another boat
                }
            }
        }
        notice(id, "welcome", host.getName(), now);
        notice(captainId, "joined", name, now);
        if (handsOn(captainId) >= places(host.getVessel())) {
            declineAll(captainId, "full", host.getName(), now);
        }
    }

    private void declineAll(String captainId, String code, String captainName, long now) {
        for (Iterator<Request> it = requests.iterator(); it.hasNext(); ) {
            Request r = it.next();
            if (r.captainId().equals(captainId)) {
                it.remove();
                notice(r.requesterId(), code, captainName, now);
            }
        }
    }

    private void leave(String playerId, BoatState gone, long now) {
        Aboard mine = aboard.remove(playerId); // a crew member's own boat leaves with them
        if (mine != null) {
            notice(mine.captainId(), "left", mine.boat().getName(), now);
        }
        String name = gone != null ? gone.getName() : mine != null ? mine.boat().getName() : null;
        requests.removeIf(r -> r.requesterId().equals(playerId));
        declineAll(playerId, "gone", name, now);
        for (Map.Entry<String, Aboard> e : crewOf(playerId)) {
            putOff(e.getKey(), e.getValue(), gone, false);
            notice(e.getKey(), "captainLeft", name, now);
        }
        notices.remove(playerId);
    }

    // Crew follow their captain's fortunes: off when the wreck goes down, the
    // last aboard off when a smaller boat has no place for them.
    private void watchCaptains(long now) {
        if (aboard.isEmpty()) {
            return;
        }
        Map<String, List<Map.Entry<String, Aboard>>> byCaptain = new HashMap<>();
        for (Map.Entry<String, Aboard> e : aboard.entrySet()) {
            byCaptain.computeIfAbsent(e.getValue().captainId(), k -> new ArrayList<>()).add(e);
        }
        for (Map.Entry<String, List<Map.Entry<String, Aboard>>> c : byCaptain.entrySet()) {
            BoatState host = boats.get(c.getKey());
            if (host == null) {
                continue; // left the lake: its LEFT order puts the crew off
            }
            List<Map.Entry<String, Aboard>> crew = c.getValue();
            if (host.isSunk()) {
                if (now - host.getSunkAt() >= sinkMs) {
                    for (Map.Entry<String, Aboard> e : crew) {
                        putOff(e.getKey(), e.getValue(), host, true);
                        notice(e.getKey(), "sunk", host.getName(), now);
                    }
                }
                continue;
            }
            int extra = crew.size() - places(host.getVessel());
            if (extra > 0) {
                crew.sort(Comparator.comparingLong((Map.Entry<String, Aboard> e) -> e.getValue().seq()).reversed());
                for (Map.Entry<String, Aboard> e : crew.subList(0, extra)) {
                    putOff(e.getKey(), e.getValue(), host, false);
                    notice(e.getKey(), "noRoom", host.getName(), now);
                }
            }
        }
    }

    private List<Map.Entry<String, Aboard>> crewOf(String captainId) {
        List<Map.Entry<String, Aboard>> out = new ArrayList<>();
        for (Map.Entry<String, Aboard> e : aboard.entrySet()) {
            if (e.getValue().captainId().equals(captainId)) {
                out.add(e);
            }
        }
        return out;
    }

    /**
     * Puts a crew member's own boat back afloat at rest: alongside {@code host}
     * (null = gone without a trace), else at the harbour nearest to it. A
     * {@code wreck} relaunches from the harbour with a fresh hull, like the
     * captain's; otherwise the hull keeps what it had.
     */
    private void putOff(String id, Aboard a, BoatState host, boolean wreck) {
        BoatState boat = a.boat();
        double health = boat.getHealth();
        relaunch.accept(boat); // every helm / rig / engine state back to rest, a harbour spot
        VesselClass vessel = boat.getVessel();
        double[] spot = wreck || host == null ? null : alongside(host, vessel);
        if (spot != null) {
            boat.setHeading(host.getHeading());
        } else if (host != null) {
            spot = nearestQuay(host.getX(), host.getY(), vessel);
        }
        if (spot != null) {
            boat.setX(spot[0]);
            boat.setY(spot[1]);
        }
        if (!wreck) {
            boat.setHealth(health); // getting off is no repair
        }
        // Afloat first, then out of the crew (see board).
        boats.put(id, boat);
        aboard.remove(id);
    }

    /** A free spot beside the host, the beam with more open water first, then the quarters, further out. */
    private double[] alongside(BoatState host, VesselClass vessel) {
        double reach = host.getVessel().collisionRadius() + vessel.collisionRadius() + ALONGSIDE_GAP;
        double h = Math.toRadians(host.getHeading());
        double clearance = vessel.collisionRadius() + ALONGSIDE_WATER;
        double first = h + Math.PI / 2;
        double second = h - Math.PI / 2;
        if (depth(host.getX() + Math.cos(second) * reach, host.getY() + Math.sin(second) * reach, vessel)
            > depth(host.getX() + Math.cos(first) * reach, host.getY() + Math.sin(first) * reach, vessel)) {
            double t = first;
            first = second;
            second = t;
        }
        double[] turns = {0, Math.PI / 6, -Math.PI / 6, Math.PI / 3, -Math.PI / 3};
        for (double out : new double[] {0, 0.8, 1.8}) {
            for (double beam : new double[] {first, second}) {
                for (double turn : turns) {
                    double x = host.getX() + Math.cos(beam + turn) * (reach + out);
                    double y = host.getY() + Math.sin(beam + turn) * (reach + out);
                    if (fits(x, y, vessel, clearance)) {
                        return new double[] {x, y};
                    }
                }
            }
        }
        return null;
    }

    /** A free spot at the quay nearest to (x, y), or null (the relaunch keeps its own spot then). */
    private double[] nearestQuay(double x, double y, VesselClass vessel) {
        double[] dock = null;
        double best = Double.MAX_VALUE;
        for (double[] d : docks) {
            double dist = Math.hypot(d[0] - x, d[1] - y);
            if (dist < best) {
                best = dist;
                dock = d;
            }
        }
        if (dock == null) {
            return null;
        }
        for (int i = 0; i < 48; i++) {
            double a = i * 2.4; // golden-angle-ish spiral around the quay
            double d = 0.5 + 1.5 * i / 47.0;
            double px = dock[0] + Math.cos(a) * d;
            double py = dock[1] + Math.sin(a) * d;
            if (fits(px, py, vessel, QUAY_WATER)) {
                return new double[] {px, py};
            }
        }
        return null;
    }

    // Open water deep enough for this hull (a keel needs the lagoon bars too) and no boat in the way.
    private boolean fits(double x, double y, VesselClass vessel, double clearance) {
        if (x < 1 || y < 1 || x > worldWidth - 1 || y > worldHeight - 1 || depth(x, y, vessel) < clearance) {
            return false;
        }
        for (BoatState other : boats.values()) {
            double room = other.getVessel().collisionRadius() + vessel.collisionRadius() + 0.1;
            if (!other.isSunk() && Math.hypot(other.getX() - x, other.getY() - y) < room) {
                return false;
            }
        }
        return true;
    }

    private double depth(double x, double y, VesselClass vessel) {
        return (vessel.shallowDraft() ? terrain : keelTerrain).sdfAt(x, y);
    }

    private void notice(String playerId, String code, String name, long now) {
        if (playerId != null) {
            notices.put(playerId, new Notice(++noticeSeq, code, name, now + NOTICE_MS));
        }
    }

    private String nameOf(String playerId) {
        if (playerId == null) {
            return null;
        }
        BoatState b = boats.get(playerId);
        if (b != null) {
            return b.getName();
        }
        Aboard a = aboard.get(playerId);
        return a == null ? null : a.boat().getName();
    }

    private void rebuild(long now) {
        notices.values().removeIf(n -> n.until() <= now);
        declinedAt.values().removeIf(at -> now - at >= REASK_MS);
        if (requests.isEmpty() && notices.isEmpty()) {
            views = Map.of();
        } else {
            Map<String, List<CrewView.Request>> incoming = new HashMap<>();
            Map<String, CrewView.Request> outgoing = new HashMap<>();
            for (Request r : requests) {
                long left = Math.max(0, r.expiresAt() - now);
                incoming.computeIfAbsent(r.captainId(), k -> new ArrayList<>())
                    .add(new CrewView.Request(r.requesterId(), nameOf(r.requesterId()), left));
                outgoing.put(r.requesterId(), new CrewView.Request(r.captainId(), nameOf(r.captainId()), left));
            }
            Map<String, CrewView> next = new HashMap<>();
            for (String id : union(incoming.keySet(), outgoing.keySet(), notices.keySet())) {
                Notice n = notices.get(id);
                next.put(id, new CrewView(incoming.getOrDefault(id, List.of()), outgoing.get(id),
                    n == null ? null : new CrewView.Notice(n.seq(), n.code(), n.name())));
            }
            views = next;
        }
        if (aboard.isEmpty()) {
            lists = Map.of();
            return;
        }
        List<Map.Entry<String, Aboard>> all = new ArrayList<>(aboard.entrySet());
        all.sort(Comparator.comparingLong(e -> e.getValue().seq()));
        Map<String, List<CrewMemberDto>> next = new HashMap<>();
        for (Map.Entry<String, Aboard> e : all) {
            BoatState own = e.getValue().boat();
            next.computeIfAbsent(e.getValue().captainId(), k -> new ArrayList<>())
                .add(new CrewMemberDto(e.getKey(), own.getName(), own.getKills(), own.getDeaths()));
        }
        lists = next;
    }

    @SafeVarargs
    private static Set<String> union(Set<String>... sets) {
        Set<String> all = new LinkedHashSet<>();
        for (Set<String> s : sets) {
            all.addAll(s);
        }
        return all;
    }
}
