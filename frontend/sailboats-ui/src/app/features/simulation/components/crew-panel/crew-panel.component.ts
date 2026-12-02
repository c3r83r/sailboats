import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { BoatState, CrewMember, CrewView, FireSide } from '../../../../store/simulation/simulation.models';
import { KNOTS_PER_UNIT } from '../../helm/helm-model';
import { vesselOf } from '../../vessels/vessel-catalog';

// Buttons here never take the keyboard focus (tabindex -1, no focus on mousedown): the game keys must keep working.

/**
 * Boarding over the lake: requests to come aboard our boat (Przyjmij / Odrzuć,
 * Enter / Esc for the oldest), our own request waiting for a captain, our crew
 * with ✕ to put one off, and one line of hint (the boat under the pointer, the
 * latest outcome).
 */
@Component({
  selector: 'app-crew-prompts',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="crew-ui" aria-live="polite">
      @for (r of view?.requests ?? []; track r.id; let first = $first) {
        <div class="row prompt">
          <span><b>{{ r.name }}</b> chce wejść na pokład</span>
          <button type="button" class="yes" tabindex="-1" (mousedown)="$event.preventDefault()" (click)="answer.emit({ id: r.id, accept: true })">Przyjmij<kbd *ngIf="first">Enter</kbd></button>
          <button type="button" class="no" tabindex="-1" (mousedown)="$event.preventDefault()" (click)="answer.emit({ id: r.id, accept: false })">Odrzuć<kbd *ngIf="first">Esc</kbd></button>
          <small>{{ seconds(r.expiresInMs) }} s</small>
        </div>
      }
      @if (view?.outgoing; as o) {
        <div class="row">
          <span>Czekasz na zgodę kapitana <b>{{ o.name }}</b> · {{ seconds(o.expiresInMs) }} s</span>
          <button type="button" class="no" tabindex="-1" (mousedown)="$event.preventDefault()" (click)="cancel.emit()">Anuluj</button>
        </div>
      }
      @if (crew.length) {
        <div class="row">
          <span>Załoga {{ crew.length }}/{{ places }}:</span>
          @for (m of crew; track m.id) {
            <span class="mate">{{ m.name }}<button type="button" class="off" tabindex="-1" (mousedown)="$event.preventDefault()" [title]="'Wysadź: ' + m.name"
              [attr.aria-label]="'Wysadź: ' + m.name" (click)="putOff.emit(m.id)">✕</button></span>
          }
        </div>
      }
      @if (hint) {
        <p class="hint">{{ hint }}</p>
      }
    </div>
  `,
  styles: [
    `
    .crew-ui { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 5; display: grid; justify-items: center; gap: 6px; max-width: calc(100% - 32px); pointer-events: none; }
    .row, .hint { pointer-events: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; padding: 6px 10px; border-radius: 10px; font-size: 0.82rem; color: #eaf6ff; background: rgba(8, 28, 49, 0.86); border: 1px solid rgba(143, 227, 255, 0.3); box-shadow: 0 8px 20px rgba(0, 0, 0, 0.3); }
    .prompt { border-color: rgba(255, 209, 102, 0.6); }
    .hint { font-weight: 600; color: #ffe19a; }
    button { padding: 3px 9px; border-radius: 8px; border: 1px solid rgba(143, 227, 255, 0.4); background: rgba(143, 227, 255, 0.14); color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
    .yes { background: rgba(42, 157, 143, 0.5); border-color: rgba(120, 255, 190, 0.6); }
    .no { background: rgba(192, 57, 43, 0.35); }
    .off { margin-left: 4px; padding: 0 6px; }
    kbd { margin-left: 5px; font-size: 0.68rem; opacity: 0.8; }
    .mate { display: inline-flex; align-items: center; font-weight: 700; }
    small { color: #a9c4d8; }
    `,
  ],
})
export class CrewPromptsComponent {
  @Input() view: CrewView | null = null;
  /** Our crew (as captain) and our boat's places. */
  @Input() crew: CrewMember[] = [];
  @Input() places = 0;
  @Input() hint = '';
  @Output() readonly answer = new EventEmitter<{ id: string; accept: boolean }>();
  @Output() readonly cancel = new EventEmitter<void>();
  @Output() readonly putOff = new EventEmitter<string>();

  seconds(ms: number): number {
    return Math.max(0, Math.ceil(ms / 1000));
  }
}

/**
 * The deck while riding another player's boat: its state read-only (no helm),
 * the crew aboard, our hand on its guns (1 / 2) and the way off (Wysiądź, L).
 */
@Component({
  selector: 'app-crew-deck',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="deck" [class.overlay]="overlay">
      <header>
        <div>
          <h2>Załoga</h2>
          <p class="who">Jesteś załogą na łodzi <b>{{ carrier.name }}</b>&nbsp;<small>({{ vesselName }})</small></p>
        </div>
        <button type="button" class="off" tabindex="-1" (mousedown)="$event.preventDefault()" (click)="disembark.emit()">Wysiądź <kbd>L</kbd></button>
      </header>
      <div class="ess">
        <div class="tile"><span class="lbl">Prędkość</span><span class="val">{{ speedKnots | number: '1.1-1' }}<i>kn</i></span></div>
        <div class="tile"><span class="lbl">Wiatr</span><span class="val">{{ windKnots | number: '1.0-1' }}<i>kn</i></span></div>
        <div class="tile"><span class="lbl">Przechył</span><span class="val">{{ heelAbs | number: '1.0-0' }}<i>&deg;</i></span></div>
        <div class="tile" [class.warn]="health <= 30"><span class="lbl">Kadłub</span><span class="val">{{ health | number: '1.0-0' }}<i>%</i></span></div>
      </div>
      <p class="mates">Na pokładzie: {{ mates }}</p>
      @if (armed) {
        <div class="guns">
          <span class="lbl">Działa · {{ armedSideLabel }}</span>
          <span class="bar" role="meter" aria-label="Ładowanie" [attr.aria-valuenow]="cannonCharge * 100 | number: '1.0-0'"><i class="charge" [style.width.%]="cannonCharge * 100"></i></span>
          <span class="bar" role="meter" aria-label="Przeładunek" [attr.aria-valuenow]="(1 - cannonCooldown) * 100 | number: '1.0-0'"><i class="cool" [style.width.%]="(1 - cannonCooldown) * 100"></i></span>
          <small>{{ cannonCooldown > 0.001 ? 'przeładunek' : 'gotowe' }} · <b>1</b> lewa burta · <b>2</b> prawa burta (trzymaj = dalej)</small>
        </div>
      }
      <p class="hint">Sterem i żaglami zajmuje się kapitan. Kamera: strzałki, przeciąganie, kółko.</p>
    </section>
  `,
  styles: [
    `
    :host { display: block; }
    .deck { display: grid; gap: 8px; padding: 12px; border-radius: 16px; border: 1px solid rgba(143, 227, 255, 0.22); background: linear-gradient(160deg, rgba(13, 42, 71, 0.94), rgba(8, 28, 49, 0.94)); color: #eaf6ff; font-variant-numeric: tabular-nums; }
    .deck.overlay { background: linear-gradient(160deg, rgba(13, 42, 71, 0.8), rgba(8, 28, 49, 0.84)); backdrop-filter: blur(12px); }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
    h2 { margin: 0; font-size: 1rem; font-weight: 800; letter-spacing: 0.04em; color: var(--accent); }
    .who, .mates, .hint { margin: 0; font-size: 0.8rem; }
    .who small, .hint { color: #a9c4d8; }
    .off { padding: 6px 12px; border-radius: 10px; border: 1px solid rgba(255, 209, 102, 0.6); background: rgba(255, 209, 102, 0.2); color: #ffe19a; font-weight: 800; cursor: pointer; }
    kbd { margin-left: 4px; font-size: 0.7rem; opacity: 0.85; }
    .ess { display: grid; grid-template-columns: repeat(auto-fit, minmax(70px, 1fr)); gap: 6px; }
    .tile { display: grid; gap: 1px; padding: 6px 8px; border-radius: 10px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.1); }
    .tile.warn { border-color: rgba(255, 154, 154, 0.5); color: #ff9a9a; }
    .lbl { font-size: 0.64rem; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: #a9c4d8; }
    .val { font-size: 1.2rem; font-weight: 800; }
    .val i { margin-left: 2px; font-size: 0.7rem; font-style: normal; color: #a9c4d8; }
    .guns { display: grid; gap: 4px; padding: 6px 8px; border-radius: 10px; background: rgba(255, 255, 255, 0.045); }
    .bar { display: block; height: 8px; border-radius: 999px; background: rgba(255, 255, 255, 0.12); overflow: hidden; }
    .bar i { display: block; height: 100%; }
    .charge { background: linear-gradient(90deg, #ffe19a, #ffb02e); }
    .cool { background: linear-gradient(90deg, #8fc9ff, #2d6ec4); }
    small { font-size: 0.72rem; color: #c3d6e4; }
    `,
  ],
})
export class CrewDeckComponent {
  /** The boat we ride. */
  @Input({ required: true }) carrier!: BoatState;
  @Input() playerBoatId: string | null = null;
  /** Wind at the boat, display knots. */
  @Input() windKnots = 0;
  @Input() overlay = false;
  @Input() cannonCharge = 0;
  @Input() cannonCooldown = 0;
  @Input() armedSide: FireSide | null = null;
  @Output() readonly disembark = new EventEmitter<void>();

  get vesselName(): string {
    return vesselOf(this.carrier.vessel).name;
  }

  get speedKnots(): number {
    return (this.carrier.speed ?? 0) * KNOTS_PER_UNIT;
  }

  get heelAbs(): number {
    return Math.abs(this.carrier.heel ?? 0);
  }

  get health(): number {
    return this.carrier.health ?? 100;
  }

  get armed(): boolean {
    return vesselOf(this.carrier.vessel).gunsPerSide > 0;
  }

  get armedSideLabel(): string {
    return this.armedSide === 'port' ? 'lewa burta' : this.armedSide === 'starboard' ? 'prawa burta' : 'obie burty';
  }

  /** The captain first, then the crew in boarding order ("ty" for us). */
  get mates(): string {
    const crew = (this.carrier.crew ?? []).map((m) => (m.id === this.playerBoatId ? 'ty' : m.name));
    return [`${this.carrier.name ?? 'kapitan'} (kapitan)`, ...crew].join(', ');
  }
}
