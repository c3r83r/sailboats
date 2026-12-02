import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { PumpDeck } from '../../helm/pump-rhythm';
import { MIN_CATCH_WAVE_M, SurfHud, WAVE_LINED_UP_DEG } from '../../helm/surf-helm';
import { PumpBeatComponent } from '../pump-beat/pump-beat.component';

/**
 * The surfer's deck (in place of the sailing control deck): what the board
 * is doing ("łapanie fali", "na fali", wipeout, a wave too small to catch),
 * the swell's height, the speed, the foil's ride height, and the pop-up
 * timing bar - the wave face under the board from the trough (early) to the
 * crest (late) with the window to stand up in; riding the foil board, the
 * pump metronome.
 */
@Component({
  selector: 'app-surf-panel',
  standalone: true,
  imports: [CommonModule, PumpBeatComponent],
  template: `
    <section class="surf" *ngIf="hud as h" [class.overlay]="overlay" aria-label="Pulpit surfera">
      <header>
        <h2>{{ vesselName }}</h2>
        <span class="chip" [ngClass]="stateClass(h.state)">{{ h.stateText }}</span>
        <span class="chip red" *ngIf="h.state === 'tiny'">fala &lt; {{ minWave | number : '1.1-1' }} m</span>
      </header>
      <div class="tiles">
        <div class="tile" [class.warn]="h.waveHeight < minWave">
          <span class="lbl">Wysokość fali</span>
          <span class="val">{{ h.waveHeight | number : '1.1-1' }}<i>m</i></span>
        </div>
        <div class="tile">
          <span class="lbl">Prędkość</span>
          <span class="val">{{ speedKnots | number : '1.0-0' }}<i>kn</i></span>
        </div>
        <div class="tile" *ngIf="h.waveRel !== null" [class.good]="linedUp(h.waveRel)"
             [title]="'Strzałka: dokąd idzie fala względem dziobu (w górę = fala nadchodzi od tyłu)'">
          <span class="lbl">Fala idzie</span>
          <span class="val"><b class="arrow" [style.transform]="'rotate(' + h.waveRel + 'deg)'">&#8593;</b><i>{{ waveWord(h.waveRel) }}</i></span>
        </div>
        <div class="tile" *ngIf="h.flying || h.foilHeight > 0">
          <span class="lbl">Foil nad wodą</span>
          <span class="val">{{ h.foilHeight * 100 | number : '1.0-0' }}<i>cm</i></span>
        </div>
        <div class="tile">
          <span class="lbl">Kondycja</span>
          <span class="val">{{ health | number : '1.0-0' }}<i>%</i></span>
        </div>
      </div>
      <div class="timing" *ngIf="h.state !== 'riding' && h.state !== 'wipeout'" aria-label="Okno wstania">
        <span class="ml">Okno wstania</span>
        <div class="bar" role="img" [attr.aria-label]="'Wstań gdy znacznik jest w zielonym oknie'">
          <span class="window"></span>
          <span class="mark" *ngIf="h.wavePos !== null && h.wavePos >= -0.2 && h.wavePos <= 1.2"
                [style.left.%]="markLeft(h.wavePos)" [class.go]="h.ready >= 1"></span>
        </div>
        <span class="ends"><i>grzbiet (za późno)</i><i>dolina (za wcześnie)</i></span>
      </div>
      <app-pump-beat *ngIf="pump" [pump]="pump" [compact]="true"></app-pump-beat>
      <div class="note" *ngIf="h.noteText">{{ h.noteText }}</div>
      <div class="hint" *ngIf="hint">{{ hint }}</div>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .surf {
        display: grid;
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        border: 1px solid rgba(143, 227, 255, 0.22);
        background: linear-gradient(160deg, rgba(10, 52, 66, 0.94), rgba(6, 34, 48, 0.94));
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.32);
        color: #eaf6ff;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
      }
      .surf.overlay { background: linear-gradient(160deg, rgba(10, 52, 66, 0.8), rgba(6, 34, 48, 0.84)); backdrop-filter: blur(12px); }
      header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
      h2 { margin: 0; font-size: 1rem; font-weight: 800; letter-spacing: 0.04em; color: #ffd166; }
      .chip { padding: 2px 8px; border-radius: 999px; font-size: 0.66rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; background: rgba(143, 227, 255, 0.14); color: #bfefff; }
      .chip.green { background: rgba(74, 222, 128, 0.16); color: #9ef0b9; }
      .chip.amber { background: rgba(255, 209, 102, 0.18); color: #ffe09a; }
      .chip.red { background: rgba(255, 99, 99, 0.22); color: #ffb3b3; }
      .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 6px; }
      .tile { display: grid; gap: 2px; padding: 6px 8px; border-radius: 10px; background: rgba(4, 18, 33, 0.5); min-width: 0; }
      .tile.warn { box-shadow: inset 0 0 0 1px rgba(255, 99, 99, 0.6); }
      .tile.good { box-shadow: inset 0 0 0 1px rgba(74, 222, 128, 0.6); }
      .arrow { display: inline-block; font-weight: 900; color: #ffd166; transition: transform 0.15s linear; }
      .tile.good .arrow { color: #4ade80; }
      .lbl, .ml { font-size: 0.62rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #8fc9e6; }
      .val { font-size: 1.15rem; font-weight: 800; }
      .val i { font-style: normal; font-size: 0.66rem; margin-left: 2px; color: #a8d8ee; }
      .timing { display: grid; gap: 4px; }
      .bar { position: relative; height: 12px; border-radius: 999px; background: rgba(143, 227, 255, 0.14); overflow: hidden; }
      .window { position: absolute; top: 0; bottom: 0; left: 12%; width: 50%; background: rgba(74, 222, 128, 0.28); }
      .mark { position: absolute; top: 1px; bottom: 1px; width: 6px; margin-left: -3px; border-radius: 3px; background: #ffd166; }
      .mark.go { background: #4ade80; box-shadow: 0 0 8px #4ade80; }
      .ends { display: flex; justify-content: space-between; font-size: 0.6rem; color: #8fc9e6; }
      .ends i { font-style: normal; }
      .note { font-size: 0.8rem; font-weight: 800; color: #ffd166; }
      .hint { font-size: 0.72rem; color: #a8d8ee; }
    `,
  ],
})
export class SurfPanelComponent {
  @Input() hud: SurfHud | null = null;
  @Input() vesselName = '';
  @Input() overlay = false;
  @Input() health = 100;
  @Input() speedKnots = 0;
  @Input() hint = '';
  /** Riding the foil board: the pump metronome (null otherwise). */
  @Input() pump: PumpDeck | null = null;

  readonly minWave = MIN_CATCH_WAVE_M;

  /** The swell comes from behind: lined up to paddle for it. */
  linedUp(rel: number): boolean {
    return Math.abs(rel) <= WAVE_LINED_UP_DEG;
  }

  /** The swell's travel in a word, relative to the board. */
  waveWord(rel: number): string {
    const a = Math.abs(rel);
    return a <= WAVE_LINED_UP_DEG ? 'z tyłu ✓' : a >= 135 ? 'na ciebie' : rel > 0 ? 'w prawo' : 'w lewo';
  }

  stateClass(state: SurfHud['state']): string {
    return state === 'riding' ? 'green' : state === 'catching' ? 'amber' : state === 'wipeout' || state === 'tiny' ? 'red' : '';
  }

  /** Marker position on the bar: the crest (late) on the left, the trough (early) on the right. */
  markLeft(pos: number): number {
    return Math.max(0, Math.min(100, pos * 100));
  }
}
