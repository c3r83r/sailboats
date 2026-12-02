package com.sailboats.simulation.world;

import com.sailboats.common.dto.SurfSpotDto;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;

/**
 * Surf spots: round reefs and sand bars in open water a little off the coast,
 * away from the harbours, where the swell breaks cleanly (the wave side is in
 * service/SeaState). Deterministic from the lake's seed.
 */
final class SurfSpots {

    private static final String[] NAMES = {
        "Rafa Rekina", "Przylądek Fal", "Łamacz Północny", "Rafa Burzowa", "Zatoka Surferów", "Biała Rafa",
        "Mielizna Grzywaczy", "Rafa Pod Wiatr", "Piaszczysta Ławica", "Grzbiet Rybitw",
    };
    private static final String[] KINDS = {"reef", "point", "beach"};

    private SurfSpots() {
    }

    static double radiusFor(double width) {
        return Math.max(5, Math.min(14, width * 0.05));
    }

    static List<SurfSpotDto> plan(long seed, TerrainGrid grid, List<HarborPlanner.Port> ports, double width,
                                  double height, boolean archipelago) {
        double r = radiusFor(width);
        int count = archipelago ? 5 : width < 50 ? 1 : width < 150 ? 2 : 3;
        double step = Math.max(grid.cell(), r / 2);
        List<double[]> near = new ArrayList<>();
        List<double[]> far = new ArrayList<>();
        for (double y = r + 3; y <= height - r - 3; y += step) {
            for (double x = r + 3; x <= width - r - 3; x += step) {
                double sdf = grid.sdfAt(x, y);
                if (sdf < r + 1.5 || portGap(ports, x, y) < r + 8) {
                    continue;
                }
                (sdf <= r + 12 ? near : far).add(new double[] {x, y, sdf});
            }
        }
        Random random = new Random(seed ^ 0x5F0B5L);
        Collections.shuffle(near, random);
        Collections.shuffle(far, random);
        List<double[]> pool = new ArrayList<>(near);
        pool.addAll(far);
        List<String> names = new ArrayList<>(List.of(NAMES));
        Collections.shuffle(names, random);
        List<SurfSpotDto> out = new ArrayList<>();
        for (double[] c : pool) {
            if (out.size() >= count) {
                break;
            }
            boolean apart = true;
            for (SurfSpotDto o : out) {
                apart &= Math.hypot(o.x() - c[0], o.y() - c[1]) >= 4 * r;
            }
            if (apart) {
                int n = out.size();
                out.add(new SurfSpotDto("surf-" + (n + 1), names.get(n % names.size()), KINDS[random.nextInt(KINDS.length)],
                    HarborPlanner.round2(c[0]), HarborPlanner.round2(c[1]), HarborPlanner.round2(r)));
            }
        }
        return List.copyOf(out);
    }

    private static double portGap(List<HarborPlanner.Port> ports, double x, double y) {
        double best = Double.MAX_VALUE;
        for (HarborPlanner.Port p : ports) {
            best = Math.min(best, Math.hypot(p.x() - x, p.y() - y));
        }
        return best;
    }
}
