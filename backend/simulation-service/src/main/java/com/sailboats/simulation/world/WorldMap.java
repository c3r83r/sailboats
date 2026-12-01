package com.sailboats.simulation.world;

import com.sailboats.common.dto.IslandDto;
import com.sailboats.common.dto.LandmarkDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.common.dto.TerrainGridDto;
import com.sailboats.common.dto.WaterwayDto;
import com.sailboats.common.dto.WaterwayMarkDto;
import com.sailboats.common.dto.WorldMapDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Generated geography of one lake: terrain for the physics plus the immutable
 * DTOs sent to clients. Build with {@link #generate(long, LakeSize)}.
 */
public final class WorldMap {

    private final TerrainGrid terrain;
    private final List<IslandDto> islands;
    private final WorldMapDto dto;
    private final List<HarborPlanner.Port> ports;
    private final List<HarborPlanner.Waterway> waterways;

    private WorldMap(TerrainGrid terrain, List<IslandDto> islands, WorldMapDto dto,
                     List<HarborPlanner.Port> ports, List<HarborPlanner.Waterway> waterways) {
        this.terrain = terrain;
        this.islands = islands;
        this.dto = dto;
        this.ports = ports;
        this.waterways = waterways;
    }

    public static WorldMap generate(long seed, LakeSize size) {
        double width = size.getWorldWidth();
        double height = size.getWorldHeight();
        TerrainGenerator.Result terrain = TerrainGenerator.generate(seed, width, height, params(size));
        HarborPlanner.Plan plan = HarborPlanner.plan(seed, terrain, width, height);
        TerrainGrid grid = terrain.grid();

        // Coastline polygons for clients: simplified, largest first.
        double tolerance = grid.cell() * 0.3;
        List<List<double[]>> rings = new ArrayList<>(terrain.coastlines());
        rings.sort(Comparator.comparingDouble(Coastline::area).reversed());
        List<IslandDto> islands = new ArrayList<>(rings.size());
        for (List<double[]> ring : rings) {
            List<double[]> simple = Coastline.simplify(ring, tolerance);
            List<PointDto> points = new ArrayList<>(simple.size());
            for (double[] p : simple) {
                points.add(new PointDto(HarborPlanner.round2(p[0]), HarborPlanner.round2(p[1])));
            }
            islands.add(new IslandDto("island-" + (islands.size() + 1), points));
        }

        List<PortDto> portDtos = plan.ports().stream()
            .map(p -> new PortDto(p.id(), p.name(), p.kind(), p.x(), p.y(), p.landX(), p.landY(), p.facing(),
                p.size(), p.seed()))
            .toList();
        List<WaterwayDto> waterwayDtos = plan.waterways().stream()
            .map(w -> new WaterwayDto(w.id(), w.from(), w.to(),
                w.points().stream().map(p -> new PointDto(p[0], p[1])).toList(),
                w.marks().stream().map(m -> new WaterwayMarkDto(m.x(), m.y(), m.side())).toList()))
            .toList();
        List<LandmarkDto> landmarkDtos = plan.landmarks().stream()
            .map(l -> new LandmarkDto(l.id(), l.kind(), l.x(), l.y()))
            .toList();
        WorldMapDto dto = new WorldMapDto(seed,
            new TerrainGridDto(grid.cols(), grid.rows(), grid.cell(), grid.encodeHeights()),
            portDtos, waterwayDtos, landmarkDtos);
        return new WorldMap(grid, List.copyOf(islands), dto, plan.ports(), plan.waterways());
    }

    static TerrainGenerator.Params params(LakeSize size) {
        return switch (size) {
            case SMALL -> new TerrainGenerator.Params(size.getWorldWidth() / 180, 7, 0.10, 3.0, 1.2);
            case MEDIUM -> new TerrainGenerator.Params(size.getWorldWidth() / 200, 14, 0.13, 5.0, 3.0);
            case LARGE -> new TerrainGenerator.Params(size.getWorldWidth() / 220, 26, 0.14, 10.0, 12.0);
        };
    }

    public TerrainGrid terrain() {
        return terrain;
    }

    public List<IslandDto> islands() {
        return islands;
    }

    public WorldMapDto dto() {
        return dto;
    }

    public int portCount() {
        return ports.size();
    }

    /** Quay positions {x, y} of every harbour (repair and respawn points). */
    public List<double[]> docks() {
        List<double[]> out = new ArrayList<>(ports.size());
        for (HarborPlanner.Port p : ports) {
            out.add(new double[] {p.x(), p.y()});
        }
        return out;
    }

    /** Waypoint routes along the waterways (both directions usable), for bots. */
    public List<List<double[]>> routes() {
        List<List<double[]>> out = new ArrayList<>(waterways.size());
        for (HarborPlanner.Waterway w : waterways) {
            out.add(w.points());
        }
        return out;
    }
}
