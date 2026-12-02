import { createFeatureSelector, createSelector } from '@ngrx/store';
import { SimulationState } from './simulation.models';
import { simulationFeatureKey } from './simulation.reducer';

const selectSimulationState = createFeatureSelector<SimulationState>(simulationFeatureKey);

// Primitive selectors first: derived objects below are memoized on them, so a
// snapshot that does not change e.g. the world size does not emit a new object.
const selectWindDirection = createSelector(selectSimulationState, (state) => state.windDirection);
const selectWindStrength = createSelector(selectSimulationState, (state) => state.windStrength);
const selectWorldWidth = createSelector(selectSimulationState, (state) => state.worldWidth);
const selectWorldHeight = createSelector(selectSimulationState, (state) => state.worldHeight);
const selectLakeId = createSelector(selectSimulationState, (state) => state.lakeId);
const selectLakeName = createSelector(selectSimulationState, (state) => state.lakeName);
const selectLakeBoats = createSelector(selectSimulationState, (state) => state.lakeBoats);
const selectLakeCapacity = createSelector(selectSimulationState, (state) => state.lakeCapacity);
const selectLakeTotal = createSelector(selectSimulationState, (state) => state.lakeTotal);

export const selectConnected = createSelector(selectSimulationState, (state) => state.connected);
export const selectBoats = createSelector(selectSimulationState, (state) => state.boats);
export const selectServerTime = createSelector(selectSimulationState, (state) => state.serverTime);
export const selectProjectiles = createSelector(selectSimulationState, (state) => state.projectiles);
export const selectBuoys = createSelector(selectSimulationState, (state) => state.buoys);
export const selectIslands = createSelector(selectSimulationState, (state) => state.islands);
export const selectWorldMap = createSelector(selectSimulationState, (state) => state.map);
export const selectWeather = createSelector(selectSimulationState, (state) => state.weather);
export const selectSea = createSelector(selectSimulationState, (state) => state.sea);
export const selectLobby = createSelector(selectSimulationState, (state) => state.lobby);
export const selectWeatherReceivedAt = createSelector(selectSimulationState, (state) => state.weatherReceivedAt);
export const selectForecast = createSelector(selectSimulationState, (state) => state.forecast);
export const selectLightning = createSelector(selectSimulationState, (state) => state.lightning);
export const selectSharedMarks = createSelector(selectSimulationState, (state) => state.sharedMarks);
export const selectMyMarks = createSelector(selectSimulationState, (state) => state.myMarks);
export const selectCrewView = createSelector(selectSimulationState, (state) => state.crew);
export const selectPlayerBoatId = createSelector(selectSimulationState, (state) => state.playerBoatId);
export const selectControls = createSelector(selectSimulationState, (state) => state.controls);
export const selectLakes = createSelector(selectSimulationState, (state) => state.lakes);
export const selectSeason = createSelector(selectSimulationState, (state) => state.season);

export const selectWind = createSelector(selectWindDirection, selectWindStrength, (direction, strength) => ({
  direction,
  strength,
}));

export const selectWorld = createSelector(selectWorldWidth, selectWorldHeight, (width, height) => ({
  width,
  height,
}));

const selectLakeSize = createSelector(
  selectLakes,
  selectLakeId,
  (lakes, id) => lakes.find((lake) => lake.id === id)?.size ?? 'SMALL',
);

export const selectLake = createSelector(
  selectLakeId,
  selectLakeName,
  selectLakeBoats,
  selectLakeCapacity,
  selectLakeTotal,
  selectLakeSize,
  (id, name, boats, capacity, total, size) => ({ id, name, boats, capacity, total, size }),
);
