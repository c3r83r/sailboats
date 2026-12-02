import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { distinctUntilChanged, map } from 'rxjs';
import { Forecast, ForecastEntry, WeatherState } from '../../../../store/simulation/simulation.models';
import { selectWorldMap } from '../../../../store/simulation/simulation.selectors';
import { moonPhase } from '../../render/moon';
import {
  PressureTendency,
  TENDENCY_ARROWS,
  TENDENCY_LABELS,
  WARNING_LABELS,
  beaufort,
  clock,
  displayKnots,
  isSnow,
  moonPhaseText,
  pressureTendency,
  regimeIcon,
  regimeLabel,
  skyLabels,
  windFromName,
} from '../../weather/weather-format';

interface ForecastRow {
  time: string;
  icon: string;
  label: string;
  wind: string;
  windFrom: string;
  rain: number;
  /** The precipitation is snow (a winter lake). */
  snow: boolean;
  storm: number;
  confidence: number;
}

/**
 * Weather HUD: current conditions at the player's boat, the moon's phase,
 * barometer with trend (a falling barometer warns of a front before the sky
 * changes), warnings and the latest issued forecast.
 */
@Component({
  selector: 'app-weather-panel',
  standalone: true,
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (weather; as w) {
      <section class="wx" [class.alert]="w.warnings.length > 0">
        <header class="wx-head">
          <span class="wx-icon">{{ icon(w.regime, snow(w)) }}</span>
          <div class="wx-title">
            <b>{{ label(w.regime, snow(w)) }}</b>
            <span class="wx-clock">{{ time(w.timeOfDay) }} · {{ w.temperature | number: '1.0-0' }}°C</span>
            @if (moonText(w); as moon) {
              <span class="wx-moon" title="Faza księżyca">{{ moon }}</span>
            }
          </div>
        </header>

        @for (warning of w.warnings; track warning) {
          <p class="wx-warning">⚠ {{ warningLabel(warning) }}</p>
        }

        <dl class="wx-grid">
          <dt>Wiatr</dt>
          <dd>
            {{ windKnotsDisplay | number: '1.0-0' }} kn ({{ windBeaufort }}°B) z {{ windFrom }}
            <small>porywy {{ gustDisplay(w) | number: '1.0-0' }} kn</small>
          </dd>
          <dt>Ciśnienie</dt>
          <dd
            [class.falling]="tendency(w.pressureTrend) === 'fast_fall'"
            [attr.title]="tendency(w.pressureTrend) === 'fast_fall' ? 'Szybki spadek ciśnienia zapowiada front: szkwały, burzę albo sztorm' : null"
          >
            {{ w.pressure | number: '1.0-0' }} hPa
            <small>
              {{ trendArrow(w.pressureTrend) }} {{ tendencyLabel(w.pressureTrend) }}
              ({{ w.pressureTrend | number: '1.0-0' }} hPa/h)
            </small>
          </dd>
          @if (skyText(w).length) {
            <dt>Niebo</dt>
            <dd class="wx-sky">
              @for (line of skyText(w); track line) {
                <span>{{ line }}</span>
              }
            </dd>
          }
          @if (snow(w)) {
            <dt>Jezioro</dt>
            <dd>skute lodem · gładka tafla</dd>
          } @else {
            <dt>Fala</dt>
            <dd>{{ w.waveHeight | number: '1.1-1' }} m · okres {{ w.wavePeriod | number: '1.0-0' }} s</dd>
          }
          @if (w.fog > 0.3 || w.rain > 0.3) {
            <dt>Widoczność</dt>
            <dd>{{ visibilityLabel(w.visibility) }}</dd>
          }
        </dl>

        @if (rows.length) {
          <button type="button" class="wx-toggle" (click)="showForecast = !showForecast">
            {{ showForecast ? '▾' : '▸' }} Prognoza z {{ issuedAt }} <small>(wiatr w kn)</small>
          </button>
          @if (showForecast) {
            <table class="wx-forecast">
              <tbody>
                @for (row of rows; track row.time) {
                  <tr [title]="row.label + ', pewność ' + (row.confidence * 100 | number: '1.0-0') + '%'">
                    <td class="t">{{ row.time }}</td>
                    <td>{{ row.icon }}</td>
                    <td class="w">{{ row.wind }}</td>
                    @if (row.storm >= 0.3) {
                      <td class="p hi" title="Szansa burzy">⚡{{ row.storm * 100 | number: '1.0-0' }}%</td>
                    } @else {
                      <td class="p" [class.hi]="row.rain >= 0.5" [title]="row.snow ? 'Szansa opadu śniegu' : 'Szansa opadu'">{{ row.snow ? '❄️' : '💧' }}{{ row.rain * 100 | number: '1.0-0' }}%</td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          }
        }
      </section>
    } @else {
      <section class="wx muted">Pogoda: brak danych z serwisu pogody</section>
    }
  `,
  styles: [
    `
      .wx {
        display: grid;
        gap: 8px;
        min-width: 0;
        font-size: 0.8rem;
        color: #d8f4ff;
        overflow-wrap: anywhere;
      }
      .wx.muted {
        opacity: 0.6;
      }
      .wx.alert {
        border-left: 3px solid #ffb703;
        padding-left: 8px;
      }
      .wx-head {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .wx-icon {
        font-size: 1.7rem;
        line-height: 1;
      }
      .wx-title {
        display: grid;
      }
      .wx-title b {
        font-size: 0.95rem;
      }
      .wx-clock {
        opacity: 0.75;
      }
      .wx-moon {
        opacity: 0.75;
        font-size: 0.75rem;
      }
      .wx-warning {
        margin: 0;
        font-size: 0.75rem;
        padding: 5px 8px;
        border-radius: 8px;
        background: rgba(255, 183, 3, 0.18);
        color: #ffd166;
        font-weight: 700;
      }
      .wx-grid {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 3px 8px;
        margin: 0;
      }
      .wx-grid dt {
        opacity: 0.65;
      }
      .wx-grid dd {
        margin: 0;
      }
      .wx-grid small {
        display: block;
        opacity: 0.7;
      }
      .wx-sky span {
        display: block;
      }
      .falling {
        color: #ffb3a7;
      }
      .wx-toggle {
        justify-self: start;
        background: none;
        border: none;
        color: #8fe3ff;
        cursor: pointer;
        padding: 0;
        font-size: 0.8rem;
      }
      .wx-forecast {
        border-collapse: collapse;
        width: 100%;
        table-layout: fixed;
        font-size: 0.72rem;
      }
      .wx-forecast td {
        padding: 2px 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .wx-forecast td:nth-child(1) {
        width: 3.2em;
      }
      .wx-forecast td:nth-child(2) {
        width: 1.5em;
      }
      .wx-forecast td:nth-child(4) {
        width: 5em;
        text-align: right;
      }
      .wx-forecast .t {
        opacity: 0.75;
      }
      .wx-forecast .p {
        opacity: 0.7;
      }
      .wx-forecast .p.hi {
        opacity: 1;
        color: #ffd166;
      }
    `,
  ],
})
export class WeatherPanelComponent {
  @Input() set weather(value: WeatherState | null) {
    const hadClock = !!this.weatherValue;
    this.weatherValue = value;
    if (!hadClock && value) {
      this.rebuildRows(); // forecast times need the game clock
    }
  }
  get weather(): WeatherState | null {
    return this.weatherValue;
  }
  @Input() set forecast(value: Forecast | null) {
    this.forecastValue = value;
    this.rebuildRows();
  }
  /** True wind at the player's boat (game knots / blows-toward heading); falls back to the lake wind. */
  @Input() localWindKnots: number | null = null;
  @Input() localWindDir: number | null = null;
  /**
   * Lake seed for the moon phase (the same moon as the 2D/3D sky). Without it
   * the panel reads the seed of the world map from the store, if there is one.
   */
  @Input() seed: number | null = null;

  showForecast = true;
  rows: ForecastRow[] = [];
  issuedAt = '';
  private forecastValue: Forecast | null = null;
  private weatherValue: WeatherState | null = null;
  private mapSeed: number | null = null;

  constructor() {
    const store = inject(Store, { optional: true });
    const cdr = inject(ChangeDetectorRef);
    store
      ?.select(selectWorldMap)
      .pipe(
        map((m) => m?.seed ?? null),
        distinctUntilChanged(),
        takeUntilDestroyed(),
      )
      .subscribe((seed) => {
        this.mapSeed = seed;
        cdr.markForCheck();
      });
  }

  /** Moon phase line, e.g. "🌔 przybywający garb · pełnia za 1,5 dnia" ('' until the lake is known). */
  moonText(w: WeatherState): string {
    const seed = this.seed ?? this.mapSeed;
    return seed === null ? '' : moonPhaseText(moonPhase(w.gameMinutes, seed));
  }

  get windKnotsDisplay(): number {
    return displayKnots(this.localWindKnots ?? this.weather?.windKnots ?? 0);
  }

  get windBeaufort(): number {
    return beaufort(this.windKnotsDisplay);
  }

  get windFrom(): string {
    return windFromName(this.localWindDir ?? this.weather?.windDirection ?? 0);
  }

  gustDisplay(w: WeatherState): number {
    return displayKnots(w.gustKnots);
  }

  icon(regime: WeatherState['regime'], snow = false): string {
    return regimeIcon(regime, snow) || '❔';
  }

  label(regime: WeatherState['regime'], snow = false): string {
    return regimeLabel(regime, snow);
  }

  /** A winter lake: the precipitation is snow and the lake is frozen. */
  snow(w: WeatherState): boolean {
    return isSnow(w);
  }

  time(hour: number): string {
    return clock(hour);
  }

  warningLabel(warning: string): string {
    return WARNING_LABELS[warning] ?? warning;
  }

  /** The clouds in the sky (the most telling first), or nothing when the server does not name them. */
  skyText(w: WeatherState): string[] {
    return skyLabels(w);
  }

  /** Barometer tendency on the game scale (fronts pass in minutes of game time). */
  tendency(trend: number): PressureTendency {
    return pressureTendency(trend);
  }

  trendArrow(trend: number): string {
    return TENDENCY_ARROWS[pressureTendency(trend)];
  }

  tendencyLabel(trend: number): string {
    return TENDENCY_LABELS[pressureTendency(trend)];
  }

  visibilityLabel(visibility: number): string {
    if (visibility < 8) return 'bardzo słaba';
    if (visibility < 20) return 'ograniczona';
    return 'dobra';
  }

  private rebuildRows(): void {
    const f = this.forecastValue;
    const w = this.weather;
    if (!f || !f.entries?.length) {
      this.rows = [];
      return;
    }
    // Forecast blocks are in game minutes; map them onto the game clock.
    const hourAt = (minutes: number) =>
      w ? w.timeOfDay + (minutes - w.gameMinutes) / 60 : minutes / 60;
    this.issuedAt = clock(hourAt(f.issuedAtMinutes));
    const snow = isSnow(w);
    this.rows = f.entries.map((e: ForecastEntry) => {
      const knots = displayKnots(e.windKnots);
      return {
        time: clock(hourAt(e.fromMinutes)),
        icon: regimeIcon(e.regime, snow) || '❔',
        label: regimeLabel(e.regime, snow),
        wind: `${Math.round(knots)}–${Math.round(displayKnots(e.gustKnots))} ${windFromName(e.windDirection)}`,
        windFrom: windFromName(e.windDirection),
        rain: e.precipProbability,
        snow,
        storm: e.stormProbability,
        confidence: e.confidence,
      };
    });
  }
}
