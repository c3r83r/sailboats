import { TestBed } from '@angular/core/testing';
import { BoatState } from '../../../../store/simulation/simulation.models';
import { CrewDeckComponent, CrewPromptsComponent } from './crew-panel.component';

const text = (el: HTMLElement): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('CrewDeckComponent: riding another boat', () => {
  const carrier: BoatState = {
    boatId: 'user-1',
    name: 'Kapitan',
    vessel: 'schooner',
    x: 0,
    y: 0,
    heading: 0,
    speed: 1.5,
    rudder: 0,
    sailTrim: 0.5,
    health: 64,
    heel: -12,
    crew: [{ id: 'user-2', name: 'Ala' }, { id: 'user-3', name: 'Ola' }],
  };

  it('shows the boat read-only, the crew, the guns and the way off', () => {
    const fixture = TestBed.createComponent(CrewDeckComponent);
    Object.assign(fixture.componentInstance, { carrier, playerBoatId: 'user-2', windKnots: 14, cannonCooldown: 0.5 });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(text(el)).toContain('Jesteś załogą na łodzi Kapitan (Dwumasztowiec)'); // \s takes the nbsp too
    expect(text(el)).toContain('6.0kn'); // 1.5 units/s
    expect(text(el)).toContain('64%');
    expect(text(el)).toContain('Na pokładzie: Kapitan (kapitan), ty, Ola');
    expect(text(el)).toContain('przeładunek');
    expect(el.querySelector('input, select')).toBeNull(); // nothing to steer with

    let off = 0;
    fixture.componentInstance.disembark.subscribe(() => off++);
    (el.querySelector('button') as HTMLButtonElement).click();
    expect(off).toBe(1);
  });

  it('has no guns card on a gunless boat', () => {
    const fixture = TestBed.createComponent(CrewDeckComponent);
    Object.assign(fixture.componentInstance, { carrier: { ...carrier, vessel: 'jetski' } });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.guns')).toBeNull();
  });
});

describe('CrewPromptsComponent: the captain asked', () => {
  it('lists the requests and answers them', () => {
    const fixture = TestBed.createComponent(CrewPromptsComponent);
    Object.assign(fixture.componentInstance, {
      view: { requests: [{ id: 'user-2', name: 'Ala', expiresInMs: 14_200 }, { id: 'user-3', name: 'Ola', expiresInMs: 19_000 }] },
      crew: [{ id: 'user-4', name: 'Ewa' }],
      places: 5,
    });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(text(el)).toContain('Ala chce wejść na pokład');
    expect(text(el)).toContain('15 s');
    expect(text(el)).toContain('Załoga 1/5:Ewa');
    const answers: { id: string; accept: boolean }[] = [];
    const putOff: string[] = [];
    fixture.componentInstance.answer.subscribe((a) => answers.push(a));
    fixture.componentInstance.putOff.subscribe((id) => putOff.push(id));
    (el.querySelectorAll('button.yes')[0] as HTMLButtonElement).click();
    (el.querySelectorAll('button.no')[1] as HTMLButtonElement).click();
    (el.querySelector('button.off') as HTMLButtonElement).click();
    expect(answers).toEqual([{ id: 'user-2', accept: true }, { id: 'user-3', accept: false }]);
    expect(putOff).toEqual(['user-4']);
  });

  it('shows our own request waiting, and the hint line', () => {
    const fixture = TestBed.createComponent(CrewPromptsComponent);
    Object.assign(fixture.componentInstance, {
      view: { outgoing: { id: 'user-1', name: 'Kapitan', expiresInMs: 9_000 } },
      hint: 'Podpłyń bliżej (do ok. 20 m)',
    });
    fixture.detectChanges();
    expect(text(fixture.nativeElement)).toContain('Czekasz na zgodę kapitana Kapitan · 9 s');
    expect(text(fixture.nativeElement)).toContain('Podpłyń bliżej (do ok. 20 m)');
  });
});
