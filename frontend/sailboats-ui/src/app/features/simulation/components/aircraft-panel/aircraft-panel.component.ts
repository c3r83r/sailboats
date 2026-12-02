import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { AircraftHud, AircraftState } from '../../helm/aircraft-helm';

/**
 * The aircraft's deck (in place of the sailing control deck): height above
 * what is below, climb or sink, airspeed and speed over the ground (in knots
 * on the wind's scale, so they compare with the wind), the wind at its
 * height, the hull, then the craft's own controls (rotor / engine / burner,
 * the W / S lever, the Space / Shift control, the balloon's envelope heat or
 * the wing coming up) and the hint for what to do next.
 */
@Component({
  selector: 'app-aircraft-panel',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="air" *ngIf="hud as h" [class.overlay]="overlay" aria-label="Pulpit statku powietrznego">
      <header>
        <h2>{{ vesselName }}</h2>
        <span class="chip" [ngClass]="stateClass(h.state)">{{ h.stateText }}</span>
        <span class="chip green" *ngIf="repairing">&#128295; NAPRAWA</span>
      </header>
      <div class="tiles">
        <div class="tile alt">
          <span class="lbl">Wysokość</span>
          <span class="val">{{ h.altitude | number : '1.0-0' }}<i>m</i></span>
        </div>
        <div class="tile" [class.warn]="h.climb < -3.5">
          <span class="lbl">Prędkość pionowa</span>
          <span class="val small">{{ h.climbText }}</span>
        </div>
        <div class="tile">
          <span class="lbl">Prędkość powietrzna</span>
          <span class="val">{{ h.airspeed | number : '1.0-0' }}<i>kn</i></span>
        </div>
        <div class="tile">
          <span class="lbl">Nad ziemią</span>
          <span class="val">{{ h.groundSpeed | number : '1.0-0' }}<i>kn</i></span>
        </div>
        <div class="tile" title="Wiatr na wysokości lotu; strzałka: dokąd wieje">
          <span class="lbl">Wiatr</span>
          <span class="val">{{ windStrength | number : '1.0-0' }}<i>kn</i></span>
          <svg class="arrow" viewBox="0 0 16 16" aria-hidden="true" [style.transform]="'rotate(' + (windDirection - 90) + 'deg)'">
            <path d="M8 2.5v10M4 8.8l4 4 4-4" />
          </svg>
        </div>
        <div class="tile" [class.warn]="health <= 30">
          <span class="lbl">Kadłub</span>
          <span class="val">{{ health | number : '1.0-0' }}<i>%</i></span>
        </div>
      </div>
      <div class="meters">
        <div class="m" *ngIf="h.powerLabel">
          <span class="ml">{{ h.powerLabel }}</span>
          <span class="bar" role="meter" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="h.powerLabel" [attr.aria-valuenow]="pct(h.power)">
            <i class="fill" [class.hot]="h.powerLabel === 'Palnik'" [style.width.%]="pct(h.power)"></i>
          </span>
          <em>{{ pct(h.power) }}%</em>
        </div>
        <div class="m" *ngIf="h.leverLabel">
          <span class="ml">{{ h.leverLabel }}</span>
          <span class="bar centre" role="meter" aria-valuemin="-100" aria-valuemax="100" [attr.aria-label]="h.leverLabel" [attr.aria-valuenow]="pct(h.lever)">
            <i class="mid"></i>
            <i class="fill" [style.left.%]="h.lever >= 0 ? 50 : 50 + h.lever * 50" [style.width.%]="abs(h.lever) * 50"></i>
          </span>
          <em>{{ h.leverText }}</em>
        </div>
        <div class="m" *ngIf="h.liftLabel">
          <span class="ml">{{ h.liftLabel }}</span>
          <span class="bar centre" role="meter" aria-valuemin="-100" aria-valuemax="100" [attr.aria-label]="h.liftLabel" [attr.aria-valuenow]="pct(h.lift)">
            <i class="mid"></i>
            <i class="fill" [style.left.%]="h.lift >= 0 ? 50 : 50 + h.lift * 50" [style.width.%]="abs(h.lift) * 50"></i>
          </span>
          <em>{{ h.liftText }}</em>
        </div>
        <div class="m" *ngIf="h.heat !== null">
          <span class="ml">Powłoka</span>
          <span class="bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-label="Nagrzanie powłoki" [attr.aria-valuenow]="pct(h.heat)">
            <i class="fill hot" [style.width.%]="pct(h.heat)"></i>
          </span>
          <em>{{ pct(h.heat) }}%</em>
        </div>
        <div class="m" *ngIf="h.wing !== null && h.state !== 'air'">
          <span class="ml">Skrzydło</span>
          <span class="bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-label="Skrzydło w górze" [attr.aria-valuenow]="pct(h.wing)">
            <i class="fill" [style.width.%]="pct(h.wing)"></i>
          </span>
          <em>{{ h.wing >= 1 ? 'w górze' : pct(h.wing) + '%' }}</em>
        </div>
      </div>
      <small class="hint" [class.warn]="!!h.warn">{{ hint }}</small>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .air {
        display: grid;
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        border: 1px solid rgba(143, 227, 255, 0.22);
        background: linear-gradient(160deg, rgba(13, 42, 71, 0.94), rgba(8, 28, 49, 0.94));
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.32);
        color: #eaf6ff;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
      }
      .air.overlay { background: linear-gradient(160deg, rgba(13, 42, 71, 0.8), rgba(8, 28, 49, 0.84)); backdrop-filter: blur(12px); }
      header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
      h2 { margin: 0; font-size: 1rem; font-weight: 800; letter-spacing: 0.04em; color: #ffd166; }
      .chip { padding: 2px 8px; border-radius: 999px; font-size: 0.66rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; background: rgba(143, 227, 255, 0.14); color: #bfefff; }
      .chip.green { background: rgba(74, 222, 128, 0.16); color: #9ef0b9; }
      .chip.amber { background: rgba(255, 209, 102, 0.18); color: #ffe09a; }
      .chip.red { background: rgba(255, 99, 99, 0.22); color: #ffb3b3; }
      .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 6px; }
      .tile { position: relative; display: grid; gap: 2px; padding: 6px 8px; border-radius: 10px; background: rgba(4, 18, 33, 0.5); min-width: 0; }
      .tile.warn { box-shadow: inset 0 0 0 1px rgba(255, 99, 99, 0.6); }
      .lbl { font-size: 0.62rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #8fc9e6; }
      .val { font-size: 1.15rem; font-weight: 800; }
      .val.small { font-size: 0.95rem; }
      .val i { font-style: normal; font-size: 0.66rem; margin-left: 2px; color: #a8d8ee; }
      .tile.alt .val { font-size: 1.4rem; color: #ffe19a; }
      .arrow { position: absolute; right: 8px; top: 8px; width: 16px; height: 16px; fill: none; stroke: #8fe3ff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
      .meters { display: grid; gap: 5px; }
      .m { display: grid; grid-template-columns: minmax(0, 7.5em) minmax(0, 1fr) minmax(0, 6.5em); align-items: center; gap: 8px; font-size: 0.72rem; }
      .ml { color: #bfe6f7; font-weight: 700; overflow-wrap: anywhere; }
      .m em { font-style: normal; color: #eaf6ff; text-align: right; overflow-wrap: anywhere; }
      .bar { position: relative; height: 8px; border-radius: 999px; background: rgba(143, 227, 255, 0.14); overflow: hidden; }
      .bar .fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 999px; background: linear-gradient(90deg, #3fb7e8, #8fe3ff); }
      .bar .fill.hot { background: linear-gradient(90deg, #f59e0b, #ff6b3d); }
      .bar .mid { position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px; background: rgba(234, 246, 255, 0.5); }
      .hint { font-size: 0.72rem; color: #a8d8ee; }
      .hint.warn { color: #ffb3b3; font-weight: 700; }
    `,
  ],
})
export class AircraftPanelComponent {
  @Input() hud: AircraftHud | null = null;
  @Input() vesselName = '';
  @Input() overlay = false;
  @Input() health = 100;
  @Input() repairing = false;
  /** Wind at the craft's height (HUD knots) and where it blows to (deg). */
  @Input() windStrength = 0;
  @Input() windDirection = 0;
  @Input() hint = '';

  stateClass(state: AircraftState): string {
    return state === 'air' ? 'green' : state === 'stall' || state === 'wreck' ? 'red' : 'amber';
  }

  pct(v: number): number {
    return Math.round(Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)) * 100);
  }

  abs(v: number): number {
    return Math.abs(Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
  }
}
