package com.sailboats.simulation.world;

import java.util.ArrayList;
import java.util.List;

/**
 * Landing sites of the aircraft (service/Aircraft), placed once per lake from
 * the terrain like the harbours:
 *
 * <ul>
 *   <li>{@link #HELIPAD}: a pad on flat lowland a little way from a harbour town
 *       (the helicopter starts on it, rotor still);</li>
 *   <li>{@link #FIELD}: a flat grass field away from the towns (the balloon is
 *       laid out in the middle, the paramotor at its downwind edge);</li>
 *   <li>{@link #LAUNCH}: a hill launch for the paraglider high on a hill, facing
 *       down a slope that ends at the water - two on the hill, facing different
 *       ways, so one of them faces the day's wind;</li>
 *   <li>{@link #SEAPLANE}: a slipway on a stretch of coast with a long run of
 *       open water in front (the floatplane waits on the water at its foot).</li>
 * </ul>
 *
 * A kind with no suitable spot is left out: its aircraft then starts on the
 * water off a harbour (they all have floats). Also the ground height the
 * aircraft fly over, in metres, matching the 3D relief the clients draw.
 */
public final class Airfields {

    /** One landing site: heading in degrees (see AirfieldDto), size in world units. */
    public record Site(String id, String kind, double x, double y, double heading, double size) {
    }

    public static final String HELIPAD = "helipad";
    public static final String FIELD = "field";
    public static final String LAUNCH = "launch";
    public static final String SEAPLANE = "seaplane";

    /** Pad and field radii, the launch's run and the slipway's longest ramp (world units). */
    static final double PAD_RADIUS = 1.6;
    static final double FIELD_RADIUS = 3.0;
    static final double SMALL_FIELD_RADIUS = 2.2;
    static final double LAUNCH_LENGTH = 2.0;
    /** The floatplane waits this far off the coast (world units). */
    static final double SEAPLANE_MIN_SDF = 0.9;
    static final double SEAPLANE_MAX_SDF = 1.9;

    /** World units are 5 m; the 3D relief's peak per lake (clients: TerrainRelief). */
    public static final double METRES_PER_UNIT = 5.0;
    private static final double PEAK_AT_MEDIUM = 2.6;
    private static final double MEDIUM_CELL = 0.42;
    private static final double MIN_PEAK = 1.2;
    private static final double MAX_PEAK = 4.6;
    private static final double LAND_CURVE = 1.25;
    private static final double BERM_Y = 0.035;
    private static final double BERM_SPAN = 0.025;

    /** Town radius around a harbour's town centre by its size (clients: town-layout). */
    private static final double[] TOWN_RADIUS = {2.8, 2.8, 4.0, 5.4};
    private static final double EDGE_MARGIN = 3.0;
    private static final int RING = 8;
    private static final int LAUNCH_DIRECTIONS = 16;

    private Airfields() {
    }

    /** Height of the highest land on this grid (m). */
    public static double peakMetres(double cell) {
        return METRES_PER_UNIT * Math.max(MIN_PEAK, Math.min(MAX_PEAK, PEAK_AT_MEDIUM * Math.sqrt(cell / MEDIUM_CELL)));
    }

    /**
     * Ground height (m) at (x, y): the lake's surface (0) over water, the hills
     * as the clients raise them in 3D over land.
     */
    public static double groundMetres(TerrainGrid grid, double x, double y) {
        if (grid.sdfAt(x, y) >= 0) {
            return 0;
        }
        double h = grid.heightAt(x, y);
        if (!(h > 0)) {
            return 0;
        }
        double t = Math.min(1, h / BERM_SPAN);
        return METRES_PER_UNIT * BERM_Y * t * t * (3 - 2 * t) + peakMetres(grid.cell()) * Math.pow(h, LAND_CURVE);
    }

    private record Spot(double x, double y, double ground, double padSpread, double fieldSpread, double smallSpread,
                        double townGap, double inland) {
    }

    static List<Site> plan(TerrainGrid grid, List<HarborPlanner.Port> ports, List<HarborPlanner.Landmark> landmarks,
                           double width, double height, boolean archipelago) {
        int perKind = archipelago ? 3 : 1;
        double spacing = archipelago ? Math.max(width, height) / 5 : 0;
        double step = Math.max(grid.cell(), 0.5);
        List<Spot> land = new ArrayList<>();
        List<double[]> shore = new ArrayList<>();
        for (double y = EDGE_MARGIN; y <= height - EDGE_MARGIN; y += step) {
            for (double x = EDGE_MARGIN; x <= width - EDGE_MARGIN; x += step) {
                double sdf = grid.sdfAt(x, y);
                if (sdf >= SEAPLANE_MIN_SDF && sdf <= SEAPLANE_MAX_SDF) {
                    shore.add(new double[] {x, y, sdf});
                }
                if (sdf > -1.0) {
                    continue;
                }
                double townGap = townGap(ports, landmarks, x, y);
                if (townGap < 1.0) {
                    continue;
                }
                land.add(new Spot(x, y, groundMetres(grid, x, y), spread(grid, x, y, PAD_RADIUS),
                    spread(grid, x, y, FIELD_RADIUS), spread(grid, x, y, SMALL_FIELD_RADIUS), townGap, -sdf));
            }
        }
        List<Site> sites = new ArrayList<>();
        // Thresholds by the hills this lake really has (small lakes have low islands).
        double peak = 0;
        for (Spot s : land) {
            peak = Math.max(peak, s.ground());
        }
        // The field needs the most room: it goes first, then the pad finds its own corner.
        placeFields(sites, land, peak, perKind, spacing);
        placePads(sites, land, peak, perKind, spacing);
        placeLaunches(sites, grid, land, peak, perKind, spacing);
        placeSlipways(sites, grid, shore, ports, landmarks, width, height, perKind, spacing);
        return List.copyOf(sites);
    }

    // ---- Helipad ----------------------------------------------------------------

    private static void placePads(List<Site> sites, List<Spot> land, double peak, int count, double spacing) {
        List<Spot> picked = new ArrayList<>();
        for (int n = 0; n < count; n++) {
            Spot best = null;
            // Flat lowland if there is any; else land a pad can be levelled on; else a raised
            // pad on any patch of land (at the edge of a town if need be).
            for (int pass = 0; pass < 3 && best == null; pass++) {
                double bestScore = Double.NEGATIVE_INFINITY;
                for (Spot s : land) {
                    boolean flatEnough = pass == 2 || s.padSpread() <= (pass == 0 ? 0.9 : 2.5);
                    if (!flatEnough || (pass == 0 && s.ground() > 0.5 * peak)
                        || s.townGap() < (pass == 2 ? 1.0 : PAD_RADIUS + 0.6)
                        || !apart(picked, s, spacing) || !clearOf(sites, s.x(), s.y(), PAD_RADIUS + 1.0)) {
                        continue;
                    }
                    // Flat, low and near a town (the town's heliport), but clear of its houses.
                    double near = s.townGap() < 10 ? 1.5 - 0.08 * Math.abs(s.townGap() - 4) : 0;
                    double flat = Double.isFinite(s.padSpread()) ? s.padSpread() : 3 - Math.min(2, s.inland());
                    double score = near - 2 * flat - 0.04 * s.ground();
                    if (score > bestScore) {
                        bestScore = score;
                        best = s;
                    }
                }
            }
            if (best == null) {
                return;
            }
            picked.add(best);
            sites.add(new Site("heli-" + (n + 1), HELIPAD, round2(best.x()), round2(best.y()), 0, PAD_RADIUS));
        }
    }

    // ---- Grass field ------------------------------------------------------------

    private static void placeFields(List<Site> sites, List<Spot> land, double peak, int count, double spacing) {
        List<Spot> picked = new ArrayList<>();
        for (int n = 0; n < count; n++) {
            // A full-size meadow if the land has room for one, else a smaller one.
            for (double radius : new double[] {FIELD_RADIUS, SMALL_FIELD_RADIUS, PAD_RADIUS}) {
                Spot best = null;
                double bestScore = Double.NEGATIVE_INFINITY;
                for (Spot s : land) {
                    double spread = radius == FIELD_RADIUS ? s.fieldSpread()
                        : radius == SMALL_FIELD_RADIUS ? s.smallSpread() : s.padSpread();
                    if (spread > 1.6 || s.townGap() < radius + 1.0 || s.ground() > 0.6 * peak
                        || !apart(picked, s, spacing) || !clearOf(sites, s.x(), s.y(), radius + 2.0)) {
                        continue;
                    }
                    double score = -spread - 0.05 * s.ground() - 0.01 * Math.max(0, s.townGap() - 15);
                    if (score > bestScore) {
                        bestScore = score;
                        best = s;
                    }
                }
                if (best != null) {
                    picked.add(best);
                    sites.add(new Site("field-" + (n + 1), FIELD, round2(best.x()), round2(best.y()), 0, radius));
                    break;
                }
            }
            if (picked.size() <= n) {
                return;
            }
        }
    }

    // ---- Hill launch ------------------------------------------------------------

    private record Launch(double x, double y, double dir, double score) {
    }

    private static void placeLaunches(List<Site> sites, TerrainGrid grid, List<Spot> land, double peak, int hills,
                                      double spacing) {
        // Every high spot's best way off, worked out once (a slope worth the name for this lake's hills).
        double minDrop = Math.max(0.8, 0.15 * peak);
        List<Spot> spots = new ArrayList<>();
        List<Launch> ways = new ArrayList<>();
        for (Spot s : land) {
            if (s.ground() >= 0.4 * peak) {
                Launch l = bestLaunch(grid, s, Double.NaN, minDrop);
                if (l != null) {
                    spots.add(s);
                    ways.add(l);
                }
            }
        }
        List<Spot> picked = new ArrayList<>();
        int id = 1;
        for (int n = 0; n < hills; n++) {
            Launch best = null;
            Spot bestSpot = null;
            for (int k = 0; k < spots.size(); k++) {
                Spot s = spots.get(k);
                Launch l = ways.get(k);
                if ((best == null || l.score() > best.score()) && apart(picked, s, Math.max(spacing, 8))
                    && clearOf(sites, s.x(), s.y(), 3)) {
                    best = l;
                    bestSpot = s;
                }
            }
            if (best == null) {
                return;
            }
            picked.add(bestSpot);
            sites.add(launchSite(id++, best));
            // A second launch on the same hill for another wind (a different slope).
            Launch other = null;
            for (Spot s : land) {
                if (Math.hypot(s.x() - bestSpot.x(), s.y() - bestSpot.y()) > 8 || s.ground() < 0.3 * peak) {
                    continue;
                }
                Launch l = bestLaunch(grid, s, best.dir(), minDrop);
                if (l != null && (other == null || l.score() > other.score())) {
                    other = l;
                }
            }
            if (other != null) {
                sites.add(launchSite(id++, other));
            }
        }
    }

    private static Site launchSite(int id, Launch l) {
        double rad = Math.toRadians(l.dir());
        // The pilot lays the wing out just below the top and runs off down the slope.
        return new Site("launch-" + id, LAUNCH, round2(l.x() + Math.cos(rad) * 0.4),
            round2(l.y() + Math.sin(rad) * 0.4), Math.round(l.dir() * 10) / 10.0, LAUNCH_LENGTH);
    }

    /**
     * The best way off the hill at {@code s}: ground for the run, a slope that
     * drops away and water within a glide to land on. {@code avoid}: a direction
     * already taken (deg), the new one at least 110 deg away from it.
     */
    private static Launch bestLaunch(TerrainGrid grid, Spot s, double avoid, double minDrop) {
        Launch best = null;
        for (int k = 0; k < LAUNCH_DIRECTIONS; k++) {
            double dir = 360.0 * k / LAUNCH_DIRECTIONS;
            if (!Double.isNaN(avoid) && Math.abs(signedDelta(avoid, dir)) < 110) {
                continue;
            }
            double rad = Math.toRadians(dir);
            double cx = Math.cos(rad);
            double cy = Math.sin(rad);
            if (grid.sdfAt(s.x() + cx * LAUNCH_LENGTH, s.y() + cy * LAUNCH_LENGTH) > -0.3) {
                continue; // no ground to run on
            }
            double drop = s.ground() - groundMetres(grid, s.x() + cx * 6, s.y() + cy * 6);
            if (drop < minDrop) {
                continue;
            }
            double run = waterAlong(grid, s.x(), s.y(), cx, cy, 30);
            if (run < 0) {
                continue; // nowhere to glide down to
            }
            // High, a slope that falls away, the water (a landing) not far below.
            double score = s.ground() + 1.5 * Math.min(drop, 12) - 0.1 * run;
            if (best == null || score > best.score()) {
                best = new Launch(s.x(), s.y(), dir, score);
            }
        }
        return best;
    }

    /** How far along (dx, dy) from (x, y) the water starts, within {@code max}; -1 if not. */
    private static double waterAlong(TerrainGrid grid, double x, double y, double dx, double dy, double max) {
        double step = Math.max(0.4, grid.cell() * 0.5);
        for (double t = step; t <= max; t += step) {
            if (grid.sdfAt(x + dx * t, y + dy * t) > 0.3) {
                return t;
            }
        }
        return -1;
    }

    // ---- Seaplane slipway -------------------------------------------------------

    private static void placeSlipways(List<Site> sites, TerrainGrid grid, List<double[]> shore,
                                      List<HarborPlanner.Port> ports, List<HarborPlanner.Landmark> landmarks,
                                      double width, double height, int count, double spacing) {
        double maxRun = Math.min(40, Math.max(8, 0.45 * Math.min(width, height)));
        List<double[]> picked = new ArrayList<>();
        for (int n = 0; n < count; n++) {
            double[] best = null;
            double bestScore = Double.NEGATIVE_INFINITY;
            for (double[] p : shore) {
                double x = p[0];
                double y = p[1];
                if (!apartXY(picked, x, y, spacing) || !clearOf(sites, x, y, 3)) {
                    continue;
                }
                double[] out = grid.awayFromLand(x, y);
                if (out[0] == 0 && out[1] == 0) {
                    continue;
                }
                // The ramp comes down from land: ground right behind the coast, and no town or lighthouse on it.
                double bx = x - out[0] * (p[2] + 1.0);
                double by = y - out[1] * (p[2] + 1.0);
                if (grid.sdfAt(bx, by) > -0.2 || townGap(ports, landmarks, bx, by) < 1.0) {
                    continue;
                }
                double run = grid.distanceToLand(x, y, out[0], out[1], maxRun);
                double side = 0;
                for (double turn : new double[] {-12, 12}) {
                    double r = Math.toRadians(turn);
                    double sx = out[0] * Math.cos(r) - out[1] * Math.sin(r);
                    double sy = out[0] * Math.sin(r) + out[1] * Math.cos(r);
                    side += Math.min(maxRun, grid.distanceToLand(x, y, sx, sy, maxRun));
                }
                double score = run + 0.5 * side - 0.3 * Math.abs(p[2] - 1.3);
                if (score > bestScore) {
                    bestScore = score;
                    best = new double[] {x, y, p[2], Math.toDegrees(Math.atan2(out[1], out[0]))};
                }
            }
            if (best == null) {
                return;
            }
            picked.add(best);
            double heading = best[3] < 0 ? best[3] + 360 : best[3];
            sites.add(new Site("sea-" + (n + 1), SEAPLANE, round2(best[0]), round2(best[1]),
                Math.round(heading * 10) / 10.0, round2(best[2])));
        }
    }

    // ---- Helpers ----------------------------------------------------------------

    /** Highest minus lowest ground on a ring of radius r round (x, y), or +inf if part of it is water. */
    private static double spread(TerrainGrid grid, double x, double y, double r) {
        double lo = groundMetres(grid, x, y);
        double hi = lo;
        for (int k = 0; k < RING; k++) {
            double a = 2 * Math.PI * k / RING;
            double px = x + Math.cos(a) * r;
            double py = y + Math.sin(a) * r;
            if (grid.sdfAt(px, py) > -0.3) {
                return Double.POSITIVE_INFINITY;
            }
            double g = groundMetres(grid, px, py);
            lo = Math.min(lo, g);
            hi = Math.max(hi, g);
        }
        return hi - lo;
    }

    /** Distance from (x, y) to the edge of the nearest town or lighthouse (world units). */
    private static double townGap(List<HarborPlanner.Port> ports, List<HarborPlanner.Landmark> landmarks,
                                  double x, double y) {
        double gap = Double.POSITIVE_INFINITY;
        for (HarborPlanner.Port p : ports) {
            double r = TOWN_RADIUS[Math.max(0, Math.min(3, p.size()))];
            gap = Math.min(gap, Math.hypot(x - p.landX(), y - p.landY()) - r);
            gap = Math.min(gap, Math.hypot(x - p.x(), y - p.y()) - 1.5); // the quay
        }
        for (HarborPlanner.Landmark l : landmarks) {
            gap = Math.min(gap, Math.hypot(x - l.x(), y - l.y()) - 1.0);
        }
        return gap;
    }

    private static boolean apart(List<Spot> picked, Spot s, double spacing) {
        for (Spot p : picked) {
            if (Math.hypot(p.x() - s.x(), p.y() - s.y()) < spacing) {
                return false;
            }
        }
        return true;
    }

    private static boolean apartXY(List<double[]> picked, double x, double y, double spacing) {
        for (double[] p : picked) {
            if (Math.hypot(p[0] - x, p[1] - y) < spacing) {
                return false;
            }
        }
        return true;
    }

    private static boolean clearOf(List<Site> sites, double x, double y, double gap) {
        for (Site s : sites) {
            if (Math.hypot(s.x() - x, s.y() - y) < gap + s.size()) {
                return false;
            }
        }
        return true;
    }

    private static double signedDelta(double from, double to) {
        double d = (to - from) % 360;
        if (d > 180) {
            d -= 360;
        } else if (d < -180) {
            d += 360;
        }
        return d;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
