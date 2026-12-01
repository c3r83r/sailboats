package com.sailboats.simulation.service;

/**
 * Drives a {@link SimulationEngine} by hand from tests in other packages (the
 * engine's clocked tick is package-private): one call = one 50 ms step.
 */
public final class EngineTicks {

    private final SimulationEngine engine;
    private long nanos = 1_000_000_000L;
    private long wallMs = 1_700_000_000_000L;

    public EngineTicks(SimulationEngine engine) {
        this.engine = engine;
    }

    /** Advances both clocks by one step and runs the scheduler once. */
    public void step() {
        nanos += SimulationEngine.TICK_MS * 1_000_000L;
        wallMs += SimulationEngine.TICK_MS;
        engine.tick(nanos, wallMs);
    }

    public void steps(int count) {
        for (int i = 0; i < count; i++) {
            step();
        }
    }
}
