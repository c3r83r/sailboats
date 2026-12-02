import { CommonModule } from '@angular/common';
import { Component, Input, OnChanges } from '@angular/core';
import { PumpDeck, beatText, pumpVerdictText, pumpZones } from '../../helm/pump-rhythm';

/** Radius of the dial's arcs (SVG units, the dial is 40 across). */
const R = 16;

/** An arc of `half` degrees either side of the top of the dial. */
export function topArc(half: number): string {
  const rad = (Math.min(Math.max(half, 0), 179) * Math.PI) / 180;
  const x = (R * Math.sin(rad)).toFixed(2);
  const y = (-R * Math.cos(rad)).toFixed(2);
  return `M -${x} ${y} A ${R} ${R} 0 ${half > 90 ? 1 : 0} 1 ${x} ${y}`;
}

/**
 * The pump metronome (the foil card, the foil surfer's deck): a hand goes
 * round the dial once per beat of the craft and every stroke starts it again
 * at the top, so the next stroke is due when it comes round - in the green arc
 * it is on the beat, in the amber one near it - and the verdict on the last
 * stroke (from the player's own key presses, at once) is beside it.
 */
@Component({
  selector: 'app-pump-beat',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="pump" *ngIf="pump as p" [class.compact]="compact" role="group" [attr.aria-label]="'Rytm pompowania: ' + p.key + ' co ' + beatLabel">
      <div class="dial" aria-hidden="true">
        <svg viewBox="-20 -20 40 40">
          <circle class="face" r="16"></circle>
          <path class="near" [attr.d]="nearArc"></path>
          <path class="ideal" [attr.d]="idealArc"></path>
        </svg>
        @for (s of strokeKey; track s) {
          <i class="hand" [style.animation-duration.s]="p.rhythm.beat"></i>
          <i class="tick" [style.animation-duration.s]="p.rhythm.beat"></i>
        }
        <i class="hub"></i>
      </div>
      <div class="txt">
        <span class="ml">Pompowanie w rytm</span>
        <span class="cue"><b class="key">{{ p.key }}</b> co {{ beatLabel }}</span>
        <strong class="verdict" [ngClass]="verdictClass" aria-live="polite">{{ verdictText }}</strong>
      </div>
    </div>
  `,
  styles: [
    `
      :host { display: block; }
      .pump { display: flex; align-items: center; gap: 10px; padding: 4px 0; }
      .dial { position: relative; flex: none; width: 52px; height: 52px; }
      .compact .dial { width: 40px; height: 40px; }
      svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
      .face { fill: rgba(4, 18, 33, 0.55); stroke: rgba(143, 227, 255, 0.25); stroke-width: 1.5; }
      .near, .ideal { fill: none; stroke-width: 4; stroke-linecap: round; }
      .near { stroke: rgba(255, 209, 102, 0.55); }
      .ideal { stroke: #4ade80; }
      .hand {
        position: absolute; left: calc(50% - 1px); top: 14%; width: 2px; height: 36%;
        border-radius: 1px; background: #ffd166; transform-origin: 50% 100%;
        animation: pump-turn 1s linear infinite;
      }
      .tick {
        position: absolute; left: calc(50% - 4px); top: 0; width: 8px; height: 8px; border-radius: 50%;
        background: #4ade80; box-shadow: 0 0 8px #4ade80; animation: pump-tick 1s linear infinite;
      }
      .hub { position: absolute; left: calc(50% - 3px); top: calc(50% - 3px); width: 6px; height: 6px; border-radius: 50%; background: #ffd166; }
      @keyframes pump-turn { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      @keyframes pump-tick { 0% { opacity: 1; transform: scale(1.3); } 18% { opacity: 0.2; transform: scale(1); } 90% { opacity: 0.2; } 100% { opacity: 1; transform: scale(1.3); } }
      .txt { display: grid; gap: 1px; min-width: 0; }
      .compact .txt { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
      .ml { font-size: 0.62rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #8fc9e6; }
      .compact .ml { display: none; }
      .cue { font-size: 0.78rem; color: #eaf6ff; }
      .key { padding: 0 5px; border-radius: 4px; background: rgba(143, 227, 255, 0.18); font-weight: 800; }
      .verdict { min-height: 1.1em; font-size: 0.82rem; font-weight: 800; color: #a8d8ee; }
      .verdict.good { color: #4ade80; }
      .verdict.near { color: #ffd166; }
      .verdict.off { color: #ff8f8f; }
      @media (prefers-reduced-motion: reduce) {
        .hand, .tick { animation-timing-function: steps(8, end); }
      }
    `,
  ],
})
export class PumpBeatComponent implements OnChanges {
  @Input() pump: PumpDeck | null = null;
  /** The small form, one line of text (the surfer's deck). */
  @Input() compact = false;

  /** The stroke count as a one-item list: a new stroke re-creates the hand, which starts its turn at the top. */
  strokeKey: number[] = [0];

  ngOnChanges(): void {
    const strokes = this.pump?.strokes ?? 0;
    if (this.strokeKey[0] !== strokes) {
      this.strokeKey = [strokes];
    }
  }

  get beatLabel(): string {
    return this.pump ? beatText(this.pump.rhythm) : '';
  }

  get idealArc(): string {
    return this.pump ? topArc(pumpZones(this.pump.rhythm).ideal) : '';
  }

  get nearArc(): string {
    return this.pump ? topArc(pumpZones(this.pump.rhythm).near) : '';
  }

  /** The last stroke's verdict, or what to do before the first. */
  get verdictText(): string {
    return pumpVerdictText(this.pump?.verdict) || 'naciskaj, gdy wskazówka mija zielone';
  }

  get verdictClass(): string {
    switch (this.pump?.verdict) {
      case 'ideal':
        return 'good';
      case 'bitFast':
      case 'bitSlow':
        return 'near';
      case 'fast':
      case 'slow':
        return 'off';
      default:
        return '';
    }
  }
}
