import { SimulationActions } from './simulation.actions';
import { Mark, SimulationSnapshot, SimulationState } from './simulation.models';
import { simulationReducer } from './simulation.reducer';

const mark = (id: string, shared: boolean, number: number, ownerId = 'user-1'): Mark => ({
  id,
  ownerId,
  ownerName: 'Ala',
  x: 3,
  y: 4,
  number,
  shared,
});

const snapshot = (extra: Partial<SimulationSnapshot> = {}): SimulationSnapshot => ({
  serverTime: 1,
  windDirection: 90,
  windStrength: 5,
  boats: [],
  ...extra,
});

describe('simulationReducer: player marks', () => {
  const initial = (): SimulationState => simulationReducer(undefined, { type: '@@init' });
  const received = (state: SimulationState, s: SimulationSnapshot) =>
    simulationReducer(state, SimulationActions.snapshotReceived({ snapshot: s }));

  it('starts without marks', () => {
    expect(initial().sharedMarks).toEqual([]);
    expect(initial().myMarks).toEqual([]);
  });

  it('takes the marks from a snapshot that carries them and keeps them through the ones that do not', () => {
    const shared = [mark('m1', true, 1), mark('m2', true, 1, 'user-2')];
    const mine = [mark('m3', false, 1)];
    let state = received(initial(), snapshot({ marks: { shared, mine } }));
    expect(state.sharedMarks).toEqual(shared);
    expect(state.myMarks).toEqual(mine);

    for (let t = 2; t < 5; t++) {
      state = received(state, snapshot({ serverTime: t }));
    }
    expect(state.sharedMarks).toBe(shared);
    expect(state.myMarks).toBe(mine);

    // The next update replaces both lists (an empty one clears them).
    state = received(state, snapshot({ marks: { shared: [], mine: [mark('m4', false, 2)] } }));
    expect(state.sharedMarks).toEqual([]);
    expect(state.myMarks.map((m) => m.id)).toEqual(['m4']);
  });

  it('keeps the boarding view while frames carry it and drops it when they stop', () => {
    const crew = { requests: [{ id: 'user-2', name: 'Ala', expiresInMs: 20_000 }], notice: { seq: 3, code: 'joined', name: 'Ola' } };
    let state = received(initial(), snapshot({ crew }));
    expect(state.crew).toEqual(crew);
    state = received(state, snapshot({ serverTime: 2 }));
    expect(state.crew).toBeNull();
  });

  it('copes with a marks fragment missing one of its lists', () => {
    const state = received(
      received(initial(), snapshot({ marks: { shared: [mark('m1', true, 1)], mine: [mark('m2', false, 1)] } })),
      snapshot({ marks: { shared: [mark('m5', true, 2)] } as never }),
    );
    expect(state.sharedMarks.map((m) => m.id)).toEqual(['m5']);
    expect(state.myMarks).toEqual([]);
  });
});
