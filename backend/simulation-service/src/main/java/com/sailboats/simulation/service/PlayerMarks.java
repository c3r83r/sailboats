package com.sailboats.simulation.service;

import com.sailboats.common.dto.MarkDto;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The buoys the players of one lake dropped: navigation aids only (no physics,
 * no collisions, bots ignore them), separate from the health buoys.
 *
 * <ul>
 *   <li>private: up to {@value #PRIVATE_MAX} per player, seen only by their
 *       owner, numbered 1..10 (lowest free number); an 11th replaces the
 *       player's oldest private mark;</li>
 *   <li>shared: up to {@value #SHARED_MAX} per player, seen by everyone with the
 *       owner's name, numbered 1..3 (shown as I, II, III; lowest free number);
 *       a 4th moves the player's oldest shared mark, which keeps its number and
 *       its id.</li>
 * </ul>
 *
 * <p>Positions arrive validated (on water, inside the lake) from
 * {@link LakeWorld}. Tick thread only: the world queues the requests and
 * applies them with the rest of the player input.
 */
final class PlayerMarks {

    static final int PRIVATE_MAX = 10;
    static final int SHARED_MAX = 3;

    private static final Comparator<MarkDto> BY_NUMBER = Comparator.comparingInt(MarkDto::number);

    /** A player's marks, oldest first (a moved shared mark counts as new). */
    private static final class Owner {
        final List<MarkDto> privates = new ArrayList<>();
        final List<MarkDto> shared = new ArrayList<>();
        long privateVersion;
    }

    // Insertion order: the shared list goes out grouped by player, in a stable order.
    private final Map<String, Owner> owners = new LinkedHashMap<>();
    private long idSeq;
    private long versionSeq;
    private long sharedVersion;
    private MarkBoard board = MarkBoard.EMPTY;
    private boolean dirty;

    /** Drops a mark for {@code ownerId} at (x, y); returns the mark placed or moved. */
    MarkDto place(String ownerId, String ownerName, boolean shared, double x, double y) {
        Owner owner = owners.computeIfAbsent(ownerId, id -> new Owner());
        List<MarkDto> list = shared ? owner.shared : owner.privates;
        int max = shared ? SHARED_MAX : PRIVATE_MAX;
        MarkDto mark;
        if (list.size() >= max && shared) {
            // Out of shared marks: the oldest one is moved here (same id, same numeral).
            MarkDto oldest = list.remove(0);
            mark = new MarkDto(oldest.id(), ownerId, ownerName, x, y, oldest.number(), true);
        } else {
            if (list.size() >= max) {
                list.remove(0); // out of private marks: the oldest one makes room
            }
            mark = new MarkDto("mark-" + ++idSeq, ownerId, ownerName, x, y, lowestFreeNumber(list, max), shared);
        }
        list.add(mark);
        changed(owner, shared);
        return mark;
    }

    /** Removes one of the owner's own marks; false if they have no mark with that id. */
    boolean remove(String ownerId, String markId) {
        Owner owner = owners.get(ownerId);
        if (owner == null || markId == null) {
            return false;
        }
        if (owner.privates.removeIf(m -> m.id().equals(markId))) {
            changed(owner, false);
            return true;
        }
        if (owner.shared.removeIf(m -> m.id().equals(markId))) {
            changed(owner, true);
            return true;
        }
        return false;
    }

    /** Removes all of the owner's private (or all their shared) marks. */
    boolean clear(String ownerId, boolean shared) {
        Owner owner = owners.get(ownerId);
        List<MarkDto> list = owner == null ? null : shared ? owner.shared : owner.privates;
        if (list == null || list.isEmpty()) {
            return false;
        }
        list.clear();
        changed(owner, shared);
        return true;
    }

    /** The player left the lake: every mark of theirs goes with them. */
    boolean forget(String ownerId) {
        Owner owner = owners.remove(ownerId);
        if (owner == null) {
            return false;
        }
        if (!owner.shared.isEmpty()) {
            sharedVersion = ++versionSeq;
        }
        dirty = true;
        return true;
    }

    /** The marks as of now (the same instance until the next change). */
    MarkBoard board() {
        if (dirty) {
            List<MarkDto> shared = new ArrayList<>();
            Map<String, MarkBoard.Mine> mine = new HashMap<>();
            for (Map.Entry<String, Owner> e : owners.entrySet()) {
                Owner owner = e.getValue();
                owner.shared.stream().sorted(BY_NUMBER).forEach(shared::add);
                if (owner.privateVersion != 0) {
                    mine.put(e.getKey(), new MarkBoard.Mine(owner.privateVersion,
                        owner.privates.stream().sorted(BY_NUMBER).toList()));
                }
            }
            board = new MarkBoard(sharedVersion, List.copyOf(shared), Map.copyOf(mine));
            dirty = false;
        }
        return board;
    }

    private void changed(Owner owner, boolean shared) {
        long version = ++versionSeq;
        if (shared) {
            sharedVersion = version;
        } else {
            owner.privateVersion = version;
        }
        dirty = true;
    }

    private static int lowestFreeNumber(List<MarkDto> marks, int max) {
        boolean[] used = new boolean[max + 1];
        for (MarkDto m : marks) {
            if (m.number() >= 1 && m.number() <= max) {
                used[m.number()] = true;
            }
        }
        for (int n = 1; n <= max; n++) {
            if (!used[n]) {
                return n;
            }
        }
        return max; // not reached: callers make room first
    }
}
