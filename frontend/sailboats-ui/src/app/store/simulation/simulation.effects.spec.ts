import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { Subject } from 'rxjs';
import { SimulationWsService } from '../../core/services/simulation-ws.service';
import { SimulationActions } from './simulation.actions';
import { SimulationEffects } from './simulation.effects';

describe('SimulationEffects: player marks', () => {
  let actions$: Subject<Action>;
  let ws: { sendPlaceMark: jest.Mock; sendRemoveMark: jest.Mock; sendClearMarks: jest.Mock };
  let effects: SimulationEffects;

  beforeEach(() => {
    actions$ = new Subject<Action>();
    ws = { sendPlaceMark: jest.fn(), sendRemoveMark: jest.fn(), sendClearMarks: jest.fn() };
    TestBed.configureTestingModule({
      providers: [SimulationEffects, provideMockActions(() => actions$), { provide: SimulationWsService, useValue: ws }],
    });
    effects = TestBed.inject(SimulationEffects);
    effects.placeMark$.subscribe();
    effects.removeMark$.subscribe();
    effects.clearMarks$.subscribe();
  });

  it('hands every mark action to the socket', () => {
    actions$.next(SimulationActions.placeMark({ shared: true }));
    actions$.next(SimulationActions.placeMark({ shared: false, x: 4.5, y: 2 }));
    actions$.next(SimulationActions.removeMark({ id: 'mark-3' }));
    actions$.next(SimulationActions.clearMarks({ shared: false }));
    expect(ws.sendPlaceMark.mock.calls).toEqual([
      [true, undefined, undefined],
      [false, 4.5, 2],
    ]);
    expect(ws.sendRemoveMark).toHaveBeenCalledWith('mark-3');
    expect(ws.sendClearMarks).toHaveBeenCalledWith(false);
  });
});
