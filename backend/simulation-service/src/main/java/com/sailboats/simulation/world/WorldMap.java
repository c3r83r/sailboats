package com.sailboats.simulation.world;

import com.sailboats.common.dto.AirfieldDto;
import com.sailboats.common.dto.IslandDto;
import com.sailboats.common.dto.LagoonDto;
import com.sailboats.common.dto.LandmarkDto;
import com.sailboats.common.dto.PointDto;
import com.sailboats.common.dto.PortDto;
import com.sailboats.common.dto.TerrainGridDto;
import com.sailboats.common.dto.WaterwayDto;
import com.sailboats.common.dto.WaterwayMarkDto;
import com.sailboats.common.dto.WorldMapDto;
import com.sailboats.simulation.model.LakeSize;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Random;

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
    private final List<TerrainGenerator.Lagoon> lagoons;
    private final List<Airfields.Site> airfields;
    private final List<com.sailboats.common.dto.SurfSpotDto> surfSpots;

    private static final String[] LAGOON_NAMES = {
        "Laguna Mewia", "Płycizna Kormoranów", "Laguna Bursztynowa", "Zalew Trzcinowy", "Laguna Rybitw",
        "Piaszczysta Laguna", "Laguna pod Mierzeją", "Zalew Czapli", "Laguna Łabędzia", "Płytka Zatoka",
        "Laguna Sielawy", "Zalew Perkozów", "Laguna Wiatraków", "Ciepła Płycizna",
    };

    private WorldMap(TerrainGrid terrain, List<IslandDto> islands, WorldMapDto dto,
                     List<HarborPlanner.Port> ports, List<HarborPlanner.Waterway> waterways,
                     List<TerrainGenerator.Lagoon> lagoons, List<Airfields.Site> airfields,
                     List<com.sailboats.common.dto.SurfSpotDto> surfSpots) {
        this.terrain = terrain;
        this.islands = islands;
        this.dto = dto;
        this.ports = ports;
        this.waterways = waterways;
        this.lagoons = lagoons;
        this.airfields = airfields;
        this.surfSpots = surfSpots;
    }

    public static WorldMap generate(long seed, LakeSize size) {
        double width = size.getWorldWidth();
        double height = size.getWorldHeight();
        TerrainGenerator.Result terrain = TerrainGenerator.generate(seed, width, height, params(size));
        HarborPlanner.Plan plan = HarborPlanner.plan(seed, terrain, width, height, size.isArchipelago());
        TerrainGrid grid = terrain.grid();

        // Coastline polygons for clients: simplified, largest first. The coarse
        // grids of the archipelago lakes keep the outline within an absolute
        // tolerance, so the 2D coast stays where the physics has it.
        double tolerance = size.isArchipelago() ? Math.min(grid.cell() * 0.3, ARCHIPELAGO_COAST_TOLERANCE)
            : grid.cell() * 0.3;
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
        List<String> names = new ArrayList<>(List.of(LAGOON_NAMES));
        Collections.shuffle(names, new Random(seed ^ 0x1A600L));
        List<LagoonDto> lagoonDtos = new ArrayList<>();
        for (TerrainGenerator.Lagoon l : terrain.lagoons()) {
            int n = lagoonDtos.size();
            lagoonDtos.add(new LagoonDto("lagoon-" + (n + 1), names.get(n % names.size()), l.x(), l.y(), l.radius()));
        }
        List<Airfields.Site> airfields = Airfields.plan(grid, plan.ports(), plan.landmarks(), width, height,
            size.isArchipelago());
        List<AirfieldDto> airfieldDtos = airfields.stream()
            .map(a -> new AirfieldDto(a.id(), a.kind(), a.x(), a.y(), a.heading(), a.size()))
            .toList();
        List<com.sailboats.common.dto.SurfSpotDto> surfSpots = SurfSpots.plan(seed, grid, plan.ports(), width, height,
            size.isArchipelago());
        WorldMapDto dto = new WorldMapDto(seed,
            new TerrainGridDto(grid.cols(), grid.rows(), grid.cell(), grid.encodeHeights()),
            portDtos, waterwayDtos, landmarkDtos, List.copyOf(lagoonDtos), airfieldDtos, surfSpots);
        return new WorldMap(grid, List.copyOf(islands), dto, plan.ports(), plan.waterways(), terrain.lagoons(),
            airfields, surfSpots);
    }

    /**
     * Grid resolution and terrain knobs per size. The fBm lakes grow their cell
     * with the lake (~180-220 nodes across). The archipelago lakes keep the grid
     * bounded instead (480 / 600 nodes across: 130k / 204k nodes) - their coasts
     * are smooth by construction, so a coarser cell still traces them cleanly,
     * and memory, generation time and the geography payload stay in check.
     */
    static TerrainGenerator.Params params(LakeSize size) {
        return switch (size) {
            case SMALL -> new TerrainGenerator.Params(size.getWorldWidth() / 180, 7, 0.10, 3.0, 1.2);
            case MEDIUM -> new TerrainGenerator.Params(size.getWorldWidth() / 200, 14, 0.13, 5.0, 3.0);
            case LARGE -> new TerrainGenerator.Params(size.getWorldWidth() / 220, 26, 0.14, 10.0, 12.0);
            case MEGA -> new TerrainGenerator.Params(size.getWorldWidth() / 480, 0, 0.08, 30.0, 12.0,
                new Archipelago.Spec(3, 4, 2, 4, 12.0));
            case GIGA -> new TerrainGenerator.Params(size.getWorldWidth() / 600, 0, 0.075, 60.0, 60.0,
                new Archipelago.Spec(5, 6, 3, 5, 25.0));
        };
    }

    /** Most the client's coastline polygon may deviate from the traced one on the archipelago lakes. */
    static final double ARCHIPELAGO_COAST_TOLERANCE = 0.25;

    public TerrainGrid terrain() {
        return terrain;
    }

    /** The terrain as a keelboat sees it (lagoon shoals count as shore). */
    public TerrainGrid keelTerrain() {
        return terrain.keelView();
    }

    /** Surf spots {x, y, radius}: reefs the swell breaks on. */
    public List<double[]> surfSpots() {
        List<double[]> out = new ArrayList<>(surfSpots.size());
        for (com.sailboats.common.dto.SurfSpotDto s : surfSpots) {
            out.add(new double[] {s.x(), s.y(), s.radius()});
        }
        return out;
    }

    /** Lagoons {x, y, radius}: shallow board spots. */
    public List<double[]> lagoons() {
        List<double[]> out = new ArrayList<>(lagoons.size());
        for (TerrainGenerator.Lagoon l : lagoons) {
            out.add(new double[] {l.x(), l.y(), l.radius()});
        }
        return out;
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

    /** The aircraft's landing sites (helipad, grass field, hill launches, seaplane slipway). */
    public List<Airfields.Site> airfields() {
        return airfields;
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
