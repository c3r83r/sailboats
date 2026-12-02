import { TestBed } from '@angular/core/testing';
import { WeatherState } from '../../../../store/simulation/simulation.models';
import { MOON_CYCLE_DAYS, moonPhase } from '../../render/moon';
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

describe('WeatherPanelComponent sky', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [WeatherPanelComponent] }));

  function skyRow(w: WeatherState): HTMLElement | null {
    const fixture = TestBed.createComponent(WeatherPanelComponent);
    fixture.componentInstance.weather = w;
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.wx-sky');
  }

  it('names the most telling clouds the server sees, in Polish', () => {
    const row = skyRow({ ...weather(-6), sky: ['cirrostratus', 'cumulus', 'stratus'] });
    const lines = Array.from(row?.querySelectorAll('span') ?? []).map((s) => s.textContent?.trim());
    expect(lines).toEqual(['Cirrostratus (halo) — ciepły front coraz bliżej', 'Cumulusy — chmury dobrej pogody']);
    expect(row?.previousElementSibling?.textContent).toBe('Niebo');
  });

  it('says so under a clear sky and stays silent when an older server names nothing', () => {
    expect(skyRow({ ...weather(0), sky: [] })?.textContent?.trim()).toBe('Bezchmurnie');
    expect(skyRow(weather(0))).toBeNull();
  });
});

describe('WeatherPanelComponent moon', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [WeatherPanelComponent] }));

  function moonLine(seed: number | null, gameMinutes: number): HTMLElement | null {
    const fixture = TestBed.createComponent(WeatherPanelComponent);
    fixture.componentInstance.weather = { ...weather(0), gameMinutes };
    fixture.componentInstance.seed = seed;
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.wx-moon');
  }

  it('shows the phase of the lake moon next to the clock', () => {
    // Pick the game minute at which the lake (seed 7) shows a waxing gibbous, phase 0.32.
    const cycle = MOON_CYCLE_DAYS * 24 * 60;
    const minutes = ((((0.32 - moonPhase(0, 7)) % 1) + 1) % 1) * cycle;
    const line = moonLine(7, minutes);
    expect(line?.textContent?.trim()).toBe('🌔 przybywający garb · pełnia za 1,5 dnia');
    // Four game days later the moon has waned past full.
    expect(moonLine(7, minutes + 4 * 24 * 60)?.textContent).toContain('ubywający sierp');
  });

  it('waits for the lake before naming the moon', () => {
    expect(moonLine(null, 600)).toBeNull();
  });
});
