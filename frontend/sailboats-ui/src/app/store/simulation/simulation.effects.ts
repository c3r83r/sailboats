import { Injectable } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { map, merge, switchMap, tap } from 'rxjs';
import { SimulationWsService } from '../../core/services/simulation-ws.service';
import { SimulationActions } from './simulation.actions';

@Injectable()
export class SimulationEffects {
  connect$ = createEffect(() =>
    this.actions$.pipe(
      ofType(SimulationActions.connect),
      switchMap(({ token }) =>
        merge(
          this.simulationWsService.connect(token).pipe(
            map((snapshot) => SimulationActions.snapshotReceived({ snapshot }))
          ),
          this.simulationWsService.status$().pipe(
            map((status) =>
              status === 'connected' ? SimulationActions.connected() : SimulationActions.disconnected()
            )
          )
        )
      )
    )
  );

  controlsChanged$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.controlsChanged),
        tap(({ controls }) => this.simulationWsService.sendControls(controls))
      ),
    { dispatch: false }
  );

  fire$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.fire),
        tap(({ side, power }) => this.simulationWsService.sendFire(side, power))
      ),
    { dispatch: false }
  );

  joinLake$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.joinLake),
        tap(({ lakeId }) => this.simulationWsService.sendJoinLake(lakeId))
      ),
    { dispatch: false }
  );

  createLake$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.createLake),
        tap(({ size, bots, windDirection, name, weather, season }) =>
          this.simulationWsService.sendCreateLake(size, bots, windDirection, name, weather, season ?? 'summer'),
        )
      ),
    { dispatch: false }
  );

  chooseVessel$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.chooseVessel),
        tap(({ vessel, here }) => this.simulationWsService.sendChooseVessel(vessel, here === true)),
      ),
    { dispatch: false },
  );

  placeMark$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.placeMark),
        tap(({ shared, x, y }) => this.simulationWsService.sendPlaceMark(shared, x, y)),
      ),
    { dispatch: false },
  );

  removeMark$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.removeMark),
        tap(({ id }) => this.simulationWsService.sendRemoveMark(id)),
      ),
    { dispatch: false },
  );

  clearMarks$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(SimulationActions.clearMarks),
        tap(({ shared }) => this.simulationWsService.sendClearMarks(shared)),
      ),
    { dispatch: false },
  );

  crew$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(
          SimulationActions.requestBoarding,
          SimulationActions.cancelBoarding,
          SimulationActions.answerBoarding,
          SimulationActions.disembark,
          SimulationActions.putOffCrew,
        ),
        tap((action) => {
          const ws = this.simulationWsService;
          switch (action.type) {
            case SimulationActions.requestBoarding.type:
              return ws.sendBoardRequest(action.boatId);
            case SimulationActions.cancelBoarding.type:
              return ws.sendBoardCancel();
            case SimulationActions.answerBoarding.type:
              return ws.sendBoardAnswer(action.boatId, action.accept);
            case SimulationActions.disembark.type:
              return ws.sendDisembark();
            default:
              return ws.sendPutOff(action.boatId);
          }
        }),
      ),
    { dispatch: false },
  );

  constructor(private actions$: Actions, private simulationWsService: SimulationWsService) {}
}
