import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PumpDeck } from '../../helm/pump-rhythm';
import { VESSELS } from '../../vessels/vessel-catalog';
import { PumpBeatComponent, topArc } from './pump-beat.component';

describe('PumpBeatComponent', () => {
  const windfoil: PumpDeck = { rhythm: VESSELS.windfoil.pump!, key: 'Shift', strokes: 0, verdict: null };
  let fixture: ComponentFixture<PumpBeatComponent>;

  const el = () => fixture.nativeElement as HTMLElement;
  const text = (selector: string) => (el().querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const show = (pump: PumpDeck | null) => {
    fixture.componentRef.setInput('pump', pump);
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [PumpBeatComponent] });
    fixture = TestBed.createComponent(PumpBeatComponent);
  });

  it('shows the key and the beat, and how to start before the first stroke', () => {
    show(windfoil);
    expect(text('.cue')).toBe('Shift co 0,75 s');
    expect(text('.verdict')).toBe('naciskaj, gdy wskazówka mija zielone');
    expect(el().querySelector('.pump')!.getAttribute('aria-label')).toBe('Rytm pompowania: Shift co 0,75 s');
    expect(el().querySelectorAll('.hand').length).toBe(1);
    show(null);
    expect(el().querySelector('.pump')).toBeNull();
  });

  it('says how the last stroke landed, coloured by how close to the beat', () => {
    show({ ...windfoil, strokes: 1, verdict: 'ideal' });
    expect(text('.verdict')).toBe('idealnie!');
    expect(el().querySelector('.verdict')!.classList).toContain('good');
    show({ ...windfoil, strokes: 2, verdict: 'bitSlow' });
    expect(text('.verdict')).toBe('trochę za wolno');
    expect(el().querySelector('.verdict')!.classList).toContain('near');
    show({ ...windfoil, strokes: 3, verdict: 'fast' });
    expect(text('.verdict')).toBe('za szybko');
    expect(el().querySelector('.verdict')!.classList).toContain('off');
  });

  it('starts the hand again at the top with every stroke, and only then', () => {
    show({ ...windfoil, strokes: 4 });
    const hand = el().querySelector('.hand');
    show({ ...windfoil, strokes: 4, verdict: 'ideal' });
    expect(el().querySelector('.hand')).toBe(hand);
    show({ ...windfoil, strokes: 5, verdict: 'ideal' });
    expect(el().querySelector('.hand')).not.toBe(hand);
    expect(el().querySelectorAll('.hand').length).toBe(1);
  });

  it('draws the green arc inside the amber one, centred on the top of the dial', () => {
    show(windfoil);
    const ideal = el().querySelector('path.ideal')!.getAttribute('d')!;
    const near = el().querySelector('path.near')!.getAttribute('d')!;
    expect(ideal).toMatch(/^M -\d/);
    expect(near).not.toBe(ideal);
    // Symmetric about the top: the end is the start mirrored.
    const [x1, y1, x2, y2] = (ideal.match(/-?\d+\.\d+/g) ?? []).map(Number);
    expect(x1).toBeCloseTo(-x2, 6);
    expect(y1).toBeCloseTo(y2, 6);
    expect(topArc(60)).toContain(' 0 0 1 ');
    expect(topArc(120)).toContain(' 0 1 1 ');
  });

  it('has a compact form for the surfer\'s deck', () => {
    fixture.componentRef.setInput('compact', true);
    show({ rhythm: VESSELS.foilsurfing.pump!, key: 'Shift', strokes: 0, verdict: null });
    expect(el().querySelector('.pump.compact')).not.toBeNull();
    expect(text('.cue')).toBe('Shift co 0,8 s');
  });
});
