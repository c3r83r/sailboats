import { TestBed } from '@angular/core/testing';
import { surfHud } from '../../helm/surf-helm';
import { VESSELS } from '../../vessels/vessel-catalog';
import { SurfPanelComponent } from './surf-panel.component';

describe('SurfPanelComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [SurfPanelComponent] }));

  it('riding the foil board, shows the compact pump metronome at the board\'s beat', () => {
    const fixture = TestBed.createComponent(SurfPanelComponent);
    fixture.componentRef.setInput('hud', surfHud('riding', 1.2, 0.5, 0, 0.5, undefined, true, 0));
    fixture.componentRef.setInput('pump', { rhythm: VESSELS.foilsurfing.pump!, key: 'Shift', strokes: 1, verdict: 'ideal' });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-pump-beat .pump.compact')).not.toBeNull();
    expect(el.querySelector('app-pump-beat')!.textContent).toContain('idealnie!');
    fixture.componentRef.setInput('pump', null);
    fixture.detectChanges();
    expect(el.querySelector('app-pump-beat')).toBeNull();
  });
});
