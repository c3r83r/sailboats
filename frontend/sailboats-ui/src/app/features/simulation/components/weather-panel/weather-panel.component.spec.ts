import { TestBed } from '@angular/core/testing';
import { WeatherState } from '../../../../store/simulation/simulation.models';
import { WeatherPanelComponent } from './weather-panel.component';

function weather(pressureTrend: number): WeatherState {
  return {
    gameMinutes: 30,
    timeOfDay: 13,
    regime: 'breezy',
    windDirection: 90,
    windKnots: 9,
    gustKnots: 12,
    pressure: 1010,
    pressureTrend,
    temperature: 18,
    cloudCover: 0.35,
    rain: 0,
    fog: 0,
    visibility: 40,
    waveHeight: 0.6,
    wavePeriod: 3.5,
    layers: { stratus: 0.05, altostratus: 0.15, cirrus: 0.45 },
    clouds: [],
    warnings: [],
  };
}

function barometer(trend: number): HTMLElement {
  const fixture = TestBed.createComponent(WeatherPanelComponent);
  fixture.componentInstance.weather = weather(trend);
  fixture.detectChanges();
  const rows = Array.from(fixture.nativeElement.querySelectorAll('dd')) as HTMLElement[];
  const row = rows.find((dd) => dd.textContent?.includes('hPa/h'));
  if (!row) throw new Error('no barometer row');
  return row;
}

describe('WeatherPanelComponent barometer', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [WeatherPanelComponent] }));

  it('does not raise the alarm on an ordinary change of weather', () => {
    const row = barometer(-6);
    expect(row.classList.contains('falling')).toBe(false);
    expect(row.textContent).toContain('spada');
    expect(row.textContent).not.toContain('szybko');
  });

  it('flags a fast fall, the sign of an approaching gale', () => {
    const row = barometer(-18);
    expect(row.classList.contains('falling')).toBe(true);
    expect(row.textContent).toContain('spada szybko');
    expect(row.getAttribute('title')).toContain('sztorm');
  });

  it('reads a steady barometer as steady', () => {
    const row = barometer(-1.5);
    expect(row.classList.contains('falling')).toBe(false);
    expect(row.textContent).toContain('stałe');
  });
});
