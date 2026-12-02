import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { Subject } from 'rxjs';
import { SimulationWsService } from '../../core/services/simulation-ws.service';
import { SimulationActions } from './simulation.actions';
import { SimulationEffects } from './simulation.effects';

describe('SimulationEffects: player marks', () => {
  let actions$: Subject<Action>;
  let ws: Record<
    | 'sendPlaceMark'
    | 'sendRemoveMark'
    | 'sendClearMarks'
    | 'sendBoardRequest'
    | 'sendBoardCancel'
    | 'sendBoardAnswer'
    | 'sendDisembark'
    | 'sendPutOff',
    jest.Mock
  >;
  let effects: SimulationEffects;

  beforeEach(() => {
    actions$ = new Subject<Action>();
    ws = {
      sendPlaceMark: jest.fn(),
      sendRemoveMark: jest.fn(),
      sendClearMarks: jest.fn(),
      sendBoardRequest: jest.fn(),
      sendBoardCancel: jest.fn(),
      sendBoardAnswer: jest.fn(),
      sendDisembark: jest.fn(),
      sendPutOff: jest.fn(),
    };
    TestBed.configureTestingModule({
      providers: [SimulationEffects, provideMockActions(() => actions$), { provide: SimulationWsService, useValue: ws }],
    });
    effects = TestBed.inject(SimulationEffects);
    effects.placeMark$.subscribe();
    effects.removeMark$.subscribe();
    effects.clearMarks$.subscribe();
    effects.crew$.subscribe();
  });

  it('hands the boarding flow to the socket: ask, answer, withdraw, get off, put off', () => {
    actions$.next(SimulationActions.requestBoarding({ boatId: 'user-1' }));
    actions$.next(SimulationActions.answerBoarding({ boatId: 'user-2', accept: true }));
    actions$.next(SimulationActions.answerBoarding({ boatId: 'user-3', accept: false }));
    actions$.next(SimulationActions.cancelBoarding());
    actions$.next(SimulationActions.disembark());
    actions$.next(SimulationActions.putOffCrew({ boatId: 'user-4' }));
    expect(ws.sendBoardRequest).toHaveBeenCalledWith('user-1');
    expect(ws.sendBoardAnswer.mock.calls).toEqual([
      ['user-2', true],
      ['user-3', false],
    ]);
    expect(ws.sendBoardCancel).toHaveBeenCalledTimes(1);
    expect(ws.sendDisembark).toHaveBeenCalledTimes(1);
    expect(ws.sendPutOff).toHaveBeenCalledWith('user-4');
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
