import { createActionGroup, emptyProps, props } from '@ngrx/store';
import { FireSide, HelmControlState, LakeSize, Season, SimulationSnapshot, VesselClass, WeatherSettings } from './simulation.models';

export const SimulationActions = createActionGroup({
  source: 'Simulation',
  events: {
    Connect: props<{ token: string }>(),
    Connected: emptyProps(),
    Disconnected: emptyProps(),
    'Snapshot Received': props<{ snapshot: SimulationSnapshot }>(),
    'Controls Changed': props<{ controls: HelmControlState }>(),
    Fire: props<{ side: FireSide; power: number }>(),
    'Join Lake': props<{ lakeId: string }>(),
    // here: launch it where the player is now (else from the harbour / its own site).
    'Choose Vessel': props<{ vessel: VesselClass; here?: boolean }>(),
    /** Drop a mark at (x, y), or over the side of the boat without them. */
    'Place Mark': props<{ shared: boolean; x?: number; y?: number }>(),
    'Remove Mark': props<{ id: string }>(),
    /** Remove all of our private (or all our shared) marks. */
    'Clear Marks': props<{ shared: boolean }>(),
    /** Crew: ask to come aboard a boat, withdraw it, answer one (captain), get off, put one off (captain). */
    'Request Boarding': props<{ boatId: string }>(),
    'Cancel Boarding': emptyProps(),
    'Answer Boarding': props<{ boatId: string; accept: boolean }>(),
    Disembark: emptyProps(),
    'Put Off Crew': props<{ boatId: string }>(),
    'Create Lake': props<{
      size: LakeSize;
      bots: boolean;
      windDirection: number | null;
      name: string;
      weather: WeatherSettings;
      /** Missing = summer. */
      season?: Season;
    }>(),
  },
});
