import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnDestroy, Output } from '@angular/core';
import { HEADSAIL_KEYS, foresailOf } from '../../helm/foresails';
import { FireSide, ForesailKind, HelmControlState } from '../../../../store/simulation/simulation.models';
import {
  BoardDeckInfo,
  BoardKind,
  DEFAULT_BAR,
  EMPTY_BOARD_INFO,
  KITE_RIDE_ELEVATION,
  kiteParkingEdge,
  kiteWindowXY,
  landingText,
} from '../../helm/board-helm';
import { FoilControl, FoilDeckInfo, foilHint, foilTooHigh } from '../../helm/foil-helm';
import { PumpDeck } from '../../helm/pump-rhythm';
import { PumpBeatComponent } from '../pump-beat/pump-beat.component';
import { throttleText } from '../../helm/jetski-helm';
import { outboardThrottleShort, outboardThrottleText } from '../../helm/outboard-helm';
import { WindowVec, kiteNoseVector } from '../../render/sim-render-utils';

export type SailStateLabel = 'down' | 'luff' | 'trim' | 'stall' | 'back';
export type PointOfSailLabel = 'irons' | 'closehaul' | 'close' | 'beam' | 'broad' | 'deeprun' | 'run';

/** The player's fold / unfold choice survives reloads. */
const FOLD_KEY = 'sailboats.deckFolded';
/** Screens on which the fullscreen deck is a bottom dock (keep in sync with app.component.css) and starts folded. */
const SMALL_SCREEN = '(max-width: 760px), (max-height: 600px)';

/**
 * Kite wind-window drawing (SVG user units, viewBox 200 x 116): centre of the
 * horizon line, radius, clock-label radius. The labels stand clear of the edge,
 * so a kite parked on it (where it rides) never covers its own clock number.
 */
const WIN_CX = 100;
const WIN_CY = 100;
const WIN_R = 78;
const WIN_LABEL_R = 93;

/**
 * The control deck. Layout, top to bottom:
 *  - header: vessel, status chips (they wrap), fold button;
 *  - essentials (always visible, also when folded): speed, wind, heel, course
 *    vs. the wind, hull (jet ski: speed, wind, hull);
 *  - per-vessel cards (steering, sails / board rig / kite / jet ski, jumps,
 *    outboard, guns);
 *  - the context hint from the game shell, last.
 *
 * Nothing has a fixed pixel column: every grid track is `minmax(0, 1fr)` or
 * auto-fit, long values get a full-width row, chips and hints wrap. The deck
 * adapts to its own width (container queries: < 280 px two readouts per row,
 * >= 600 px one row of readouts and cards in columns, >= 800 px header beside
 * the readouts) and to the viewport height (<= 800 / 740 / 700 px: denser
 * step by step, the card hints go first; <= 600 px or <= 760 px wide the
 * fullscreen deck is a bottom dock that starts folded).
 */
@Component({
  selector: 'app-control-panel',
  standalone: true,
  imports: [CommonModule, PumpBeatComponent],
  template: `
    <!-- l label, v 0..1 fill, c fill class, t value text, full = own row, p card name for the screen reader -->
    <ng-template #meter let-l="l" let-v="v" let-c="c" let-t="t" let-full="full" let-p="p">
      <div class="m" [class.full]="full">
        <span class="ml">{{ l }}</span>
        <span
          class="bar"
          role="meter"
          aria-valuemin="0"
          aria-valuemax="100"
          [attr.aria-label]="p ? p + ': ' + l : l"
          [attr.aria-valuenow]="clampPct(v) | number : '1.0-0'"
          [attr.aria-valuetext]="t">
          <i class="fill" [ngClass]="c" [style.width.%]="clampPct(v)"></i>
        </span>
        <em>{{ t }}</em>
      </div>
    </ng-template>

    <section class="deck" [class.overlay]="overlay" [class.folded]="folded" [class.motor]="motor">
      <header class="head">
        <div class="tc">
          <div class="title">
            <h2>Control Deck</h2>
            <small *ngIf="vesselName">{{ vesselName }}</small>
          </div>
          <span class="chips">
            <span class="chip" *ngIf="autoTrim">&#9881; AUTO-TRYM</span>
            <span class="chip amber" *ngIf="controls.anchored && !board">&#9875; KOTWICA</span>
            <span class="chip green" *ngIf="engine && controls.engineOn" [title]="'Silnik: ' + throttleLabel">&#9881; SILNIK {{ throttleShort }}</span>
            <span class="chip green" *ngIf="planing">ŚLIZG</span>
            <span class="chip green" *ngIf="flying && !motor">&#10548; {{ flying }}</span>
            <span class="chip green" *ngIf="board && boardInfo.airborne">&#9650; {{ boardInfo.jumpHeight | number : '1.1-1' }} m</span>
            <span class="chip green" *ngIf="foil && foil.foiling">&#8679; NA FOILU {{ foil.height | number : '1.1-1' }} m</span>
            <span class="chip red" *ngIf="foilHigh">&#9888; ZA WYSOKO</span>
            <span class="chip green" *ngIf="board && boardInfo.walking">&#128694; {{ boardInfo.ashore ? 'NA PLAŻY' : 'BRODZISZ' }}</span>
            <span class="chip amber" *ngIf="board && boardInfo.rigDown && !boardInfo.airborne && !boardInfo.ashore">{{ board === 'kite' ? 'LATAWIEC' : 'PĘDNIK' }} W WODZIE</span>
            <span class="chip green" *ngIf="repairing">&#128295; NAPRAWA W PORCIE</span>
            <span class="chip heel-chip" [ngClass]="heelDanger ? 'red' : 'amber'" *ngIf="heelAlert" [title]="heelLabel">&#9888; {{ heelChip }}</span>
          </span>
        </div>
        <button
          type="button"
          class="fold"
          tabindex="-1"
          (mousedown)="$event.preventDefault()"
          (click)="toggleFold($event)"
          [attr.aria-expanded]="!folded"
          [attr.aria-label]="folded ? 'Rozwiń panel sterowania' : 'Zwiń panel sterowania'"
          [title]="folded ? 'Rozwiń panel' : 'Zwiń panel do paska odczytów'">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2 7.5 6 3.5l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </header>

      <div class="ess">
        <div class="tile">
          <span class="lbl">Prędkość<ng-container *ngIf="astern"> wstecz</ng-container></span>
          <span class="val">{{ boatSpeed | number : '1.1-1' }}<i>kn</i></span>
          <span class="kmh" *ngIf="motor && motorKind === 'yacht'">{{ boatSpeed * 1.852 | number : '1.0-0' }} km/h</span>
        </div>
        <div class="tile" title="Strzałka: dokąd wieje wiatr">
          <span class="lbl">Wiatr</span>
          <span class="val">{{ windStrength | number : '1.0-1' }}<i>kn</i></span>
          <svg class="wind-arrow" viewBox="0 0 16 16" aria-hidden="true" [style.transform]="'rotate(' + (windDirection - 90) + 'deg)'">
            <path d="M8 2.5v10M4 8.8l4 4 4-4" />
          </svg>
        </div>
        <div class="tile" *ngIf="!motor" [class.warn]="heelAbs >= 40" [title]="heelLabel">
          <span class="lbl">Przechył</span>
          <span class="val">{{ heelAbs | number : '1.0-0' }}<i>&deg;{{ heelSide }}</i></span>
          <span class="track heel" role="img" [attr.aria-label]="'Przechył: ' + heelLabel">
            <i class="mid"></i>
            <i class="mark" [style.left.%]="heelMarkLeft"></i>
          </span>
        </div>
        <div class="tile course" *ngIf="!motor" [class.warn]="pointOfSail === 'irons'">
          <span class="lbl">Kurs wzgl. wiatru</span>
          <span class="txt">{{ pointOfSailText }}</span>
        </div>
        <div class="tile hull" [class.warn]="health <= 30">
          <span class="lbl">Kadłub</span>
          <span class="row">
            <span class="num">{{ health | number : '1.0-0' }}%</span>
            <span class="bar" role="meter" aria-label="Stan kadłuba" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="health | number : '1.0-0'">
              <i class="fill hull" [class.low]="health <= 30" [style.width.%]="clampPct(health / 100)"></i>
            </span>
          </span>
        </div>
      </div>

      <div class="cards" *ngIf="!folded">
        <article class="card steer" *ngIf="!motor">
          <div class="top">
            <span class="ct">{{ board ? 'Deska' : 'Ster' }}</span>
            <span class="meta" [class.warn]="rudderBraking">{{ rudderAngleAbs | number : '1.0-0' }}&deg; {{ rudderDir }}<ng-container *ngIf="rudderBraking"> · hamuje</ng-container></span>
          </div>
          <div class="track" role="img" [attr.aria-label]="(board ? 'Deska: ' : 'Ster: ') + rudderHint">
            <i class="mid"></i>
            <i class="tfill" [style.left.%]="rudderFillLeft" [style.width.%]="rudderFillWidth"></i>
          </div>
          <small class="hint" [class.warn]="rudderBraking || roundingUp" [class.keep]="rudderBraking || roundingUp || astern">{{ steerHint }}</small>
        </article>

        <article class="card scooter" *ngIf="motor">
          <div class="top">
            <span class="ct">{{ motorKind === 'yacht' ? 'Motorówka' : 'Skuter' }}</span>
            <span class="badge" [ngClass]="motorBadgeClass">{{ motorThrottleLabel }}</span>
          </div>
          <div class="g throttle">
            <span class="ml">{{ motorKind === 'yacht' ? 'Manetka' : 'Gaz' }}</span>
            <span class="meta">{{ motorThrottleText }}</span>
            <div
              class="track big"
              role="meter"
              [attr.aria-label]="motorKind === 'yacht' ? 'Manetka motorówki' : 'Gaz skutera'"
              aria-valuemin="-100"
              aria-valuemax="100"
              [attr.aria-valuenow]="motorThrottle * 100 | number : '1.0-0'"
              [attr.aria-valuetext]="motorThrottleLabel">
              <i class="mid"></i>
              <i class="tfill" [ngClass]="motorThrottle < 0 ? 'rev' : 'fwd'" [style.left.%]="motorFillLeft" [style.width.%]="motorFillWidth"></i>
            </div>
            <div class="scale" aria-hidden="true"><span>wstecz</span><span>luz</span><span>naprzód</span></div>
          </div>
          <div class="g bars">
            <span class="ml">{{ motorKind === 'yacht' ? 'Ster' : 'Kierownica' }}</span>
            <span class="meta">{{ steerText }}</span>
            <div class="track" role="img" [attr.aria-label]="(motorKind === 'yacht' ? 'Ster: ' : 'Kierownica: ') + steerText">
              <i class="mid"></i>
              <i class="tfill" [style.left.%]="rudderFillLeft" [style.width.%]="rudderFillWidth"></i>
            </div>
          </div>
          <small class="hint">{{ motorHint }}</small>
        </article>

        <article class="card kite" *ngIf="board === 'kite'">
          <div class="top">
            <span class="ct">Latawiec</span>
            <span class="badge" [ngClass]="kiteBadgeClass">{{ kiteBadge }}</span>
          </div>
          <div class="kite-body">
            <svg class="window" viewBox="0 0 200 116" role="img" aria-label="Okno wiatrowe latawca widziane zza zawodnika">
              <defs>
                <radialGradient id="deck-kite-power" [attr.cx]="powerCentreX" cy="100" r="80" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stop-color="#ff7a45" stop-opacity="0.75" />
                  <stop offset="0.6" stop-color="#ffb347" stop-opacity="0.3" />
                  <stop offset="1" stop-color="#8fe3ff" stop-opacity="0.06" />
                </radialGradient>
              </defs>
              <path d="M22 100 A78 78 0 0 1 178 100 Z" fill="url(#deck-kite-power)" stroke="rgba(143,227,255,0.55)" stroke-width="1.4" />
              <line x1="100" y1="100" x2="100" y2="22" class="w-axis" />
              <text *ngFor="let c of clockMarks" [attr.x]="c.x" [attr.y]="c.y" class="w-lbl">{{ c.label }}</text>
              <text [attr.x]="100 + boardInfo.travelSide * 44" y="113" class="w-travel">{{ boardInfo.travelSide < 0 ? '◀ jazda' : 'jazda ▶' }}</text>
              <circle *ngIf="controls.kiteAuto || controls.zenith" [attr.cx]="kiteTarget.x" [attr.cy]="kiteTarget.y" r="7" class="w-target" />
              <line x1="100" y1="100" [attr.x2]="kiteDot.x" [attr.y2]="kiteDot.y" class="w-line" [class.slack]="!boardInfo.kiteUp" />
              <line *ngIf="boardInfo.kiteUp" [attr.x1]="kiteDot.x" [attr.y1]="kiteDot.y" [attr.x2]="kiteNose.x" [attr.y2]="kiteNose.y" class="w-nose" />
              <circle [attr.cx]="kiteDot.x" [attr.cy]="kiteDot.y" r="6.5" class="w-kite" [class.down]="!boardInfo.kiteUp" />
            </svg>
            <div class="kite-side">
              <div class="tilt" role="img" title="Wychylenie baru: Q ciągnie lewą stronę, E prawą" [attr.aria-label]="barTiltLabel">
                <span class="end l" [class.on]="barTilt < -0.1">L</span>
                <i class="tbar" [style.transform]="'rotate(' + barTilt * 14 + 'deg)'"></i>
                <span class="end" [class.on]="barTilt > 0.1">P</span>
              </div>
              <ng-container *ngTemplateOutlet="meter; context: { l: 'Bar (moc)', v: controls.bar ?? 0.6, c: 'sheet', t: pct(controls.bar ?? 0.6) }"></ng-container>
              <ng-container
                *ngTemplateOutlet="
                  meter;
                  context: { l: 'Ciąg', v: boardInfo.kitePower / 1.6, c: boardInfo.kitePower > 1.25 ? 'main stall' : 'main', t: pct(boardInfo.kitePower) }
                "></ng-container>
            </div>
          </div>
          <small class="hint">{{ kiteHint }}</small>
        </article>

        <article class="card rig" *ngIf="board === 'windsurf' || board === 'wing'">
          <div class="top">
            <span class="ct">{{ rigTitle }}</span>
            <span class="badge" [ngClass]="boardInfo.rigDown ? 'st-down' : 'st-' + mainState">{{ boardInfo.rigDown ? 'W WODZIE' : stateText(mainState) }}</span>
          </div>
          <div class="ms">
            <ng-container *ngTemplateOutlet="meter; context: { l: 'Szot', v: controls.main.sheet, c: 'sheet', t: pct(controls.main.sheet) }"></ng-container>
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Napęd', v: mainThrust, c: mainState === 'stall' ? 'main stall' : 'main', t: pct(mainThrust) }"></ng-container>
          </div>
          <div class="rake" role="img" [attr.aria-label]="rakeHint">
            <span>dziób</span>
            <div class="track">
              <i class="mid"></i>
              <i class="tfill" [style.left.%]="rakeFillLeft" [style.width.%]="rakeFillWidth"></i>
            </div>
            <span>rufa</span>
          </div>
          <small class="hint">{{ rakeHint }}</small>
        </article>

        <article class="card foil" *ngIf="foil">
          <div class="top">
            <span class="ct">Foil</span>
            <span class="badge" [ngClass]="foil.splashdown ? 'st-back' : foil.foiling ? 'st-trim' : 'st-down'">{{ foilBadge }}</span>
          </div>
          <div class="ms">
            <ng-container *ngTemplateOutlet="meter; context: { l: 'Unoszenie', v: foilLiftShare, c: 'charge', t: pct(foilLiftShare) }"></ng-container>
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Wysokość', v: foil.height / foil.breach, c: foilHigh ? 'main stall' : 'main', t: foilHeightText }"></ng-container>
          </div>
          <app-pump-beat *ngIf="pump" [pump]="pump"></app-pump-beat>
          <small class="hint">{{ foilText }}</small>
        </article>

        <!-- The windfoil and the wingfoil pump with Space too, so they do not jump; the kitefoil still does. -->
        <article class="card jump" *ngIf="board && (board === 'kite' || !foil?.pumps)">
          <div class="top">
            <span class="ct">Skoki</span>
            <span class="meta air" *ngIf="boardInfo.airborne">W POWIETRZU {{ boardInfo.jumpHeight | number : '1.1-1' }} m</span>
            <span class="meta" *ngIf="!boardInfo.airborne">rekord {{ boardInfo.bestJump | number : '1.1-1' }} m</span>
          </div>
          <div class="ms">
            <ng-container
              *ngTemplateOutlet="meter; context: { l: board === 'kite' ? 'Krawędź' : 'Fala', v: jumpTiming, c: 'charge', t: pct(jumpTiming) }"></ng-container>
            <div class="m last" *ngIf="boardInfo.lastJumpHeight > 0">
              <span class="ml">Ostatni skok</span>
              <strong>{{ boardInfo.lastJumpHeight | number : '1.1-1' }} m &middot; {{ boardInfo.lastJumpAir | number : '1.1-1' }} s lotu</strong>
            </div>
          </div>
          <small class="hint keep landing" *ngIf="boardInfo.landing" [ngClass]="'ld-' + boardInfo.landing">{{ landingLabel }}</small>
          <small class="hint" *ngIf="!boardInfo.landing">{{ jumpHint }}</small>
        </article>

        <article class="card sail" *ngIf="!board && !motor">
          <div class="top">
            <span class="ct">{{ mainLabel }}</span>
            <span class="badge" [ngClass]="'st-' + mainState">{{ stateText(mainState) }}</span>
          </div>
          <div class="ms">
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Rozwinięcie', v: controls.main.deploy, c: 'deploy', t: pct(controls.main.deploy), p: mainLabel }"></ng-container>
            <ng-container
              *ngTemplateOutlet="meter; context: { l: mainSheetLabel, v: controls.main.sheet, c: 'sheet', t: pct(controls.main.sheet), p: mainLabel }"></ng-container>
            <ng-container
              *ngTemplateOutlet="
                meter;
                context: { l: 'Napęd', v: mainThrust, c: mainState === 'stall' ? 'main stall' : 'main', t: pct(mainThrust), p: mainLabel }
              "></ng-container>
          </div>
        </article>

        <article class="card sail" *ngIf="hasJib && !motor">
          <div class="top">
            <span class="ct">Fok<span class="wing" *ngIf="controls.winged"> · na motyla</span></span>
            <span class="badge" [ngClass]="'st-' + jibState">{{ stateText(jibState) }}</span>
          </div>
          <div class="extra" *ngIf="foresails.length">
            <button
              type="button"
              *ngFor="let k of foresails"
              class="sail-key"
              [class.on]="extraOn(k)"
              (click)="toggleHeadsail.emit(k)"
              [title]="'F+' + keyOf(k) + ': ' + sailName(k) + ' obok foka (ponownie: zrzuć)'">
              {{ keyOf(k) }} {{ sailName(k) }}
            </button>
            <span class="extra-state" *ngIf="extraLabel">{{ extraLabel }}</span>
          </div>
          <div class="ms">
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Rozwinięcie', v: controls.jib.deploy, c: 'deploy', t: pct(controls.jib.deploy), p: 'Fok' }"></ng-container>
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Szot ' + jibSideLabel, v: controls.jib.sheet, c: 'sheet', t: pct(controls.jib.sheet), p: 'Fok' }"></ng-container>
            <ng-container
              *ngTemplateOutlet="
                meter;
                context: { l: 'Napęd', v: absJib, c: jibState === 'stall' ? 'jib stall' : jibState === 'back' ? 'jib back' : 'jib', t: pct(jibThrust), p: 'Fok' }
              "></ng-container>
          </div>
        </article>

        <article class="card engine" *ngIf="engine && !motor">
          <div class="top">
            <span class="ct">{{ inboard ? 'Silniki' : 'Silnik' }}</span>
            <span class="badge" [ngClass]="controls.engineOn ? 'st-trim' : controls.engineDown ? 'st-luff' : 'st-down'">{{ engineState }}</span>
          </div>
          <div class="ms">
            <ng-container
              *ngTemplateOutlet="
                meter;
                context: { l: 'Gaz', v: engineGauge, c: engineGaugeClass, t: throttleLabel, full: true }
              "></ng-container>
          </div>
          <small class="hint">{{ engineHint }}</small>
        </article>

        <article class="card cannons" *ngIf="armed && !motor">
          <div class="top">
            <span class="ct">Działa <small *ngIf="armedSideLabel">{{ armedSideLabel }}</small></span>
            <span class="badge" [ngClass]="cannonReady ? 'st-trim' : 'st-stall'">{{ cannonStatusText }}</span>
          </div>
          <div class="ms">
            <ng-container *ngTemplateOutlet="meter; context: { l: 'Ładowanie', v: cannonCharge, c: 'charge', t: pct(cannonCharge) }"></ng-container>
            <ng-container
              *ngTemplateOutlet="meter; context: { l: 'Przeładunek', v: 1 - cannonCooldown, c: 'cool', t: cannonReady ? 'gotów' : 'czekaj' }"></ng-container>
          </div>
        </article>
      </div>

      <!-- Last, so the instruments never move when advice comes and goes. -->
      <p class="vhint" *ngIf="vesselHint && !folded">{{ vesselHint }}</p>
    </section>
  `,
  styles: [
    `
    :host { display: block; container-type: inline-size; }

    .deck {
      --g: 8px;
      --p: 12px;
      --cv: 8px;
      display: grid;
      gap: var(--g);
      padding: var(--p);
      border-radius: 16px;
      border: 1px solid rgba(143, 227, 255, 0.22);
      background: linear-gradient(160deg, rgba(13, 42, 71, 0.94), rgba(8, 28, 49, 0.94));
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.32);
      backdrop-filter: blur(6px);
      color: #eaf6ff;
      line-height: 1.25;
      font-variant-numeric: tabular-nums;
    }
    /* Over the lake: still mostly opaque, small text on bright water is unreadable otherwise. */
    .deck.overlay {
      background: linear-gradient(160deg, rgba(13, 42, 71, 0.8), rgba(8, 28, 49, 0.84));
      backdrop-filter: blur(12px);
    }

    /* Chips sit beside the title while they fit, else on their own line(s) under it. */
    .head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 8px; }
    .tc { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-width: 0; }
    .title { display: grid; }
    h2 { margin: 0; font-size: 1rem; font-weight: 800; letter-spacing: 0.04em; line-height: 1.15; white-space: nowrap; color: var(--accent); }
    .title small { font-size: 0.68rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #a8e4fb; overflow-wrap: anywhere; }
    .chips { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
    .chips:empty { display: none; }
    .chip {
      max-width: 100%;
      padding: 3px 8px;
      border-radius: 11px;
      font-size: 0.64rem;
      font-weight: 800;
      letter-spacing: 0.05em;
      line-height: 1.25;
      text-align: center;
      color: #cdf2ff;
      background: rgba(143, 227, 255, 0.16);
      border: 1px solid rgba(143, 227, 255, 0.45);
    }
    .chip.amber { color: #ffe19a; background: rgba(255, 209, 102, 0.16); border-color: rgba(255, 209, 102, 0.45); }
    .chip.green { color: #9dffd0; background: rgba(120, 255, 190, 0.16); border-color: rgba(120, 255, 190, 0.4); }
    .chip.red { color: #ffc2c2; background: rgba(192, 57, 43, 0.4); border-color: rgba(255, 154, 154, 0.6); }
    .fold {
      width: 24px;
      height: 24px;
      margin-top: 3px;
      padding: 0;
      display: grid;
      place-items: center;
      border-radius: 7px;
      border: 1px solid rgba(143, 227, 255, 0.35);
      background: rgba(8, 24, 40, 0.55);
      color: #d8f4ff;
      cursor: pointer;
    }
    .fold:hover { background: rgba(143, 227, 255, 0.22); }
    .fold svg { transition: transform 0.15s ease; }
    .folded .fold svg { transform: rotate(180deg); }

    /* Essentials: what the helmsman reads all the time. */
    .ess { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
    .tile {
      position: relative;
      min-width: 0;
      display: grid;
      align-content: start;
      gap: 1px;
      padding: 6px 8px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .course { grid-column: span 2; }
    /* Jet ski: speed, wind, hull - one row. */
    .motor .ess { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .lbl { font-size: 0.64rem; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: #a9c4d8; overflow-wrap: anywhere; }
    .val { font-size: 1.3rem; font-weight: 800; line-height: 1.1; white-space: nowrap; }
    .val i { margin-left: 2px; font-size: 0.7rem; font-weight: 600; font-style: normal; color: #a9c4d8; }
    .kmh { font-size: 0.68rem; font-weight: 700; color: #a9c4d8; }
    .txt { font-size: 0.92rem; font-weight: 800; letter-spacing: 0.02em; line-height: 1.2; color: var(--accent); overflow-wrap: anywhere; }
    .num { font-size: 0.92rem; font-weight: 800; line-height: 1.2; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; min-width: 0; }
    .row .bar { flex: 1 1 24px; }
    .wind-arrow { position: absolute; top: 5px; right: 7px; width: 16px; height: 16px; fill: none; stroke: var(--sea-foam); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; transition: transform 0.2s ease; }
    .tile.warn { border-color: rgba(255, 154, 154, 0.5); background: rgba(122, 46, 46, 0.24); }
    .tile.warn .val, .tile.warn .txt, .tile.warn .num { color: #ff9a9a; }

    .vhint {
      margin: 0;
      padding: 6px 9px;
      border-radius: 9px;
      background: rgba(255, 209, 102, 0.14);
      color: #ffdc8f;
      font-size: 0.74rem;
      font-weight: 600;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    /* Cards: one column in the side panel, several when the deck is a wide strip. */
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 262px), 1fr)); grid-auto-flow: dense; align-items: start; gap: var(--g); }
    .card {
      min-width: 0;
      display: grid;
      gap: 6px;
      padding: var(--cv) 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.09);
    }
    .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 8px; }
    .ct { font-size: 0.74rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: #cfe9ff; }
    .ct .wing { color: #ffd166; text-transform: none; letter-spacing: 0; }
    .extra { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 2px 0 4px; }
    .sail-key { padding: 1px 6px; border-radius: 6px; border: 1px solid rgba(207, 233, 255, 0.3); background: rgba(255, 255, 255, 0.06); color: #cfe9ff; font-size: 0.62rem; font-weight: 700; cursor: pointer; }
    .sail-key:hover { background: rgba(255, 255, 255, 0.16); }
    .sail-key.on { background: rgba(255, 209, 102, 0.28); border-color: #ffd166; color: #fff3cf; }
    .extra-state { font-size: 0.62rem; color: #ffd166; }
    .ct small { font-size: 0.68rem; font-weight: 600; letter-spacing: 0; text-transform: none; color: #b5cbdc; }
    .meta { font-size: 0.76rem; font-weight: 700; color: #dbeaf5; }
    .meta.air { color: #9dffd0; font-weight: 800; }
    .badge { padding: 2px 8px; border-radius: 999px; font-size: 0.64rem; font-weight: 800; letter-spacing: 0.05em; text-align: center; background: rgba(255, 255, 255, 0.14); }
    .st-luff { background: rgba(255, 209, 102, 0.25); color: #ffe19a; }
    .st-stall { background: rgba(214, 145, 50, 0.32); color: #ffd9a3; }
    .st-back { background: rgba(192, 57, 43, 0.42); color: #ffc2c2; }
    .st-trim { background: rgba(42, 157, 143, 0.38); color: #c8f5e6; }
    .st-down { background: rgba(255, 255, 255, 0.12); color: #d3deea; }

    /* Meters: label on its own line, then bar + value; as many per row as fit. */
    .ms { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 76px), 1fr)); gap: 6px; }
    .m { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 5px; }
    .m.full { grid-column: 1 / -1; }
    .ml { grid-column: 1 / -1; font-size: 0.68rem; line-height: 1.2; color: #b5cbdc; }
    .m em { font-style: normal; font-size: 0.72rem; font-weight: 700; white-space: nowrap; }
    .m strong { grid-column: 1 / -1; font-size: 0.74rem; line-height: 1.25; }
    .bar { position: relative; display: block; height: 8px; min-width: 20px; border-radius: 999px; background: rgba(255, 255, 255, 0.12); overflow: hidden; }
    .fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; background: rgba(255, 255, 255, 0.2); transition: width 0.08s linear; }
    .fill.deploy { background: linear-gradient(90deg, #c8d8ff, #6f8fd6); }
    .fill.sheet { background: linear-gradient(90deg, #d8c8ff, #8a6fd6); }
    .fill.main { background: linear-gradient(90deg, #8fe3ff, #2d8ec4); }
    .fill.jib { background: linear-gradient(90deg, #b6f5c9, #2a9d8f); }
    .fill.stall { background: linear-gradient(90deg, #ffd9a3, #d68f2a); }
    .fill.back { background: linear-gradient(90deg, #ff9a9a, #c0392b); }
    .fill.hull { background: linear-gradient(90deg, #7ef0a6, #2a9d8f); }
    .fill.hull.low { background: linear-gradient(90deg, #ff9a9a, #c0392b); }
    .fill.charge { background: linear-gradient(90deg, #ffe19a, #ffb02e); }
    .fill.cool { background: linear-gradient(90deg, #8fc9ff, #2d6ec4); }

    /* Centred tracks: rudder / board edge, rake, throttle, heel. */
    .track { position: relative; height: 10px; border-radius: 999px; background: rgba(255, 255, 255, 0.1); overflow: hidden; }
    .track.big { height: 12px; }
    .mid { position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: rgba(255, 255, 255, 0.5); }
    .tfill { position: absolute; top: 0; bottom: 0; border-radius: 999px; background: linear-gradient(90deg, #ffd166, #f4a52a); transition: left 0.08s linear, width 0.08s linear; }
    .tfill.fwd { background: linear-gradient(90deg, #7ef0a6, #2a9d8f); }
    .tfill.rev { background: linear-gradient(90deg, #e0603c, #ff9a9a); }
    .track.heel { display: block; height: 5px; margin-top: 2px; overflow: visible; background: linear-gradient(90deg, rgba(42, 157, 143, 0.5), rgba(255, 255, 255, 0.12) 45%, rgba(255, 255, 255, 0.12) 55%, rgba(214, 145, 50, 0.5)); }
    .mark { position: absolute; top: -2px; bottom: -2px; width: 4px; margin-left: -2px; border-radius: 2px; background: #7bdff2; box-shadow: 0 0 5px rgba(123, 223, 242, 0.8); transition: left 0.1s linear; }
    .tile.warn .mark { background: #ff9a9a; box-shadow: 0 0 5px rgba(255, 120, 120, 0.9); }
    .g { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; gap: 3px 8px; }
    .g .ml { grid-column: auto; }
    .g .track, .scale { grid-column: 1 / -1; }
    .scale { display: flex; justify-content: space-between; font-size: 0.64rem; color: #a9c4d8; }
    .rake, .tilt { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 6px; font-size: 0.68rem; color: #b5cbdc; }

    .hint { font-size: 0.72rem; line-height: 1.3; color: #c3d6e4; overflow-wrap: anywhere; }
    .warn { color: #ff9a9a; }
    .hint.warn { font-weight: 700; }
    .landing { font-weight: 800; }
    .ld-clean { color: #9dffd0; }
    .ld-stall, .ld-hard { color: #ffd166; }
    .ld-flat, .ld-crash, .ld-catapult { color: #ff9a9a; }

    /* Kite: wind window beside the bar tilt and the two meters (they wrap under it when narrow). */
    .kite-body { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
    .window { flex: 1 1 130px; min-width: 0; max-width: 210px; aspect-ratio: 200 / 116; display: block; margin: 0 auto; }
    .kite-side { flex: 1 1 100px; min-width: 0; display: grid; gap: 6px; }
    .w-axis { stroke: rgba(255, 255, 255, 0.22); stroke-dasharray: 3 4; }
    .w-lbl { fill: #c9dceb; font-size: 12px; font-weight: 600; text-anchor: middle; }
    .w-travel { fill: #9dffd0; font-size: 11px; font-weight: 700; text-anchor: middle; }
    .w-target { fill: none; stroke: rgba(255, 255, 255, 0.75); stroke-width: 1.3; stroke-dasharray: 3 2; }
    .w-line { stroke: rgba(255, 255, 255, 0.75); stroke-width: 1.2; }
    .w-line.slack { stroke-dasharray: 2 3; opacity: 0.5; }
    .w-kite { fill: #ff5d73; stroke: #fff; stroke-width: 1.4; }
    .w-kite.down { fill: #7a8a9a; }
    .w-nose { stroke: #ff5d73; stroke-width: 2.6; stroke-linecap: round; }
    /* A short bar with room to tilt, so its ends never sweep over the readouts. */
    .tilt { min-height: 28px; font-weight: 800; }
    .tbar { display: block; justify-self: center; width: min(100%, 84px); height: 6px; border-radius: 999px; background: linear-gradient(90deg, #e04848 0 50%, #e8edf3 50% 100%); transition: transform 0.08s linear; }
    .end { color: #9db2c4; font-weight: 600; }
    .end.on { color: #fff; font-weight: 800; }
    .end.l.on { color: #ff8a8a; }

    /* Very narrow deck: two readouts per row. */
    @container (max-width: 279px) {
      .ess, .motor .ess { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-flow: dense; }
      .motor .hull { grid-column: 1 / -1; }
    }

    /* Wide deck (stacked under the canvas, bottom dock): essentials in one row,
       cards in columns (auto-fit above: two from ~560 px, three from ~830 px). */
    @container (min-width: 600px) {
      .ess { grid-template-columns: repeat(6, minmax(0, 1fr)); }
      /* The kite card takes two columns, the short cards stack beside it. */
      .card.kite { grid-column: span 2; grid-row: span 2; }
    }

    /* Wider still: the header moves beside the readouts, so the folded deck is
       a single strip and the open one loses a row. */
    @container (min-width: 800px) {
      .deck { grid-template-columns: fit-content(220px) minmax(0, 1fr); align-items: center; }
      .head { grid-column: 1; }
      .ess { grid-column: 2; }
      .cards, .vhint { grid-column: 1 / -1; }
    }

    /* Shorter viewports: tighter step by step, the droppable hints go first
       (warnings and landing verdicts are .keep and stay). */
    @media (max-height: 800px) {
      .deck { --g: 7px; --cv: 6px; }
      .steer .hint:not(.keep) { display: none; }
    }
    @media (max-height: 740px), (max-width: 760px) {
      .deck { --g: 5px; --p: 9px; --cv: 4px; border-radius: 14px; }
      .card { gap: 4px; }
      .tile { padding: 3px 8px; }
      .val { font-size: 1.16rem; }
      .txt, .num { font-size: 0.86rem; }
      .vhint { padding: 4px 8px; font-size: 0.7rem; }
    }
    @media (max-height: 700px), (max-width: 760px) {
      .overlay .hint:not(.keep) { display: none; }
      /* In the page the keyboard help bar above the lake says the same. */
      @container (max-width: 599px) {
        .hint:not(.keep) { display: none; }
      }
    }
    @media (max-height: 600px) {
      h2 { font-size: 0.9rem; }
      .window { max-width: 170px; }
    }
    `,
  ],
})
export class ControlPanelComponent implements OnDestroy {
  @Input() controls: HelmControlState = {
    rudder: 0,
    sailTrim: 0,
    jib: { deploy: 0, sheet: 0, side: 0 },
    main: { deploy: 0, sheet: 0, side: 0 },
    anchored: true,
  };
  @Input() mainThrust = 0;
  @Input() jibThrust = 0;
  @Input() rudderWork = 0;
  @Input() rudderBraking = false;
  @Input() mainState: SailStateLabel = 'down';
  @Input() jibState: SailStateLabel = 'down';
  @Input() pointOfSail: PointOfSailLabel = 'irons';
  @Input() boatSpeed = 0;
  @Input() autoTrim = false;
  @Input() overlay = false;
  @Input() health = 100;
  /** Vessel-dependent deck layout (see vessel-catalog). */
  @Input() vesselName = '';
  @Input() vesselHint = '';
  @Input() hasJib = true;
  /** The big headsails the boat carries besides the jib (F+1..4). */
  @Input() foresails: readonly ForesailKind[] = [];
  /** The big headsail's state ('down' when none is set). */
  @Input() extraState: SailStateLabel = 'down';
  /** A deck button: set that big headsail beside the jib, or take it down. */
  @Output() toggleHeadsail = new EventEmitter<ForesailKind>();
  @Input() armed = true;
  @Input() mainLabel = 'Grot';
  @Input() mainSheetLabel = 'Talia';
  @Input() repairing = false;
  @Input() cannonCharge = 0;
  @Input() cannonCooldown = 0;
  @Input() armedSide: FireSide | null = null;
  @Input() windDirection = 0;
  @Input() windStrength = 0;
  @Input() heel = 0;
  /** Windsurf / kite: board cards replace the sails, jib, anchor and guns. */
  @Input() board: BoardKind | null = null;
  /** Foiling craft: the foil's readouts (null for any other craft). */
  @Input() foil: FoilDeckInfo | null = null;
  /** The pump metronome while pumping helps (null otherwise). */
  @Input() pump: PumpDeck | null = null;
  @Input() boardInfo: BoardDeckInfo = EMPTY_BOARD_INFO;
  /** Keelboat outboard card. */
  @Input() engine = false;
  /** Heel that capsizes this craft; null = ballasted keelboat (rounds up instead). */
  @Input() capsizeDeg: number | null = null;
  /**
   * Engine-only craft (jet ski): no sails and no course vs. the wind. Shows the
   * "Skuter" card (`controls.throttle` -1 full astern .. +1 full ahead,
   * `controls.rudder` = handlebars) instead of the sail, outboard and gun cards.
   */
  @Input() motor = false;
  /** Server: the hull is planing (dinghy, boards, jet ski). */
  @Input() planing = false;
  /** Server: making sternway (outboard or jet ski astern); the rudder then works the other way round. */
  @Input() astern = false;
  /** The engine card is an inboard's (cruising cat, trimaran): nothing to lower, P starts it. */
  @Input() inboard = false;
  /** Which engine-only craft: the jet ski's card, or the motor yacht's (lever and wheel, speed in km/h too). */
  @Input() motorKind: 'jetski' | 'yacht' = 'jetski';
  /** A multihull with a hull in the air: the chip's words (e.g. KADŁUB W GÓRZE), else null. */
  @Input() flying: string | null = null;
  /** Heel worth a warning when it is not the keelboats' 22 deg (multihulls: well short of the capsize). */
  @Input() heelWarnDeg: number | null = null;

  /** Explicit fold choice (null = automatic: folded only as the small-screen dock). */
  private foldPref: boolean | null = loadFold();
  private smallScreen = false;
  private readonly smallQuery: MediaQueryList | null =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(SMALL_SCREEN) : null;
  private readonly onSmallScreen = (e: MediaQueryListEvent): void => {
    this.smallScreen = e.matches;
  };

  constructor() {
    if (this.smallQuery) {
      this.smallScreen = this.smallQuery.matches;
      this.smallQuery.addEventListener?.('change', this.onSmallScreen);
    }
  }

  ngOnDestroy(): void {
    this.smallQuery?.removeEventListener?.('change', this.onSmallScreen);
  }

  /** Folded = header and the essentials strip only. */
  get folded(): boolean {
    return this.foldPref ?? (this.overlay && this.smallScreen);
  }

  /** Fold / unfold; the button gives the focus back at once so it never swallows game keys. */
  toggleFold(event?: Event): void {
    this.foldPref = !this.folded;
    saveFold(this.foldPref);
    (event?.currentTarget as HTMLElement | null)?.blur?.();
  }

  get engineState(): string {
    if (this.inboard) return this.controls.engineOn ? 'PRACUJĄ' : 'WYŁĄCZONE';
    if (this.controls.engineOn) return 'PRACUJE';
    return this.controls.engineDown ? 'OPUSZCZONY' : 'PODNIESIONY';
  }

  /** Outboard lever in words (CAŁA / PÓŁ WSTECZ, LUZ, PÓŁ / CAŁA NAPRZÓD). */
  get throttleLabel(): string {
    return outboardThrottleText(this.motorThrottle);
  }

  /** The throttle in one word, for the header chip (astern: WSTECZ). */
  get throttleShort(): string {
    return outboardThrottleShort(this.motorThrottle);
  }

  /** Outboard gauge: how far the lever is from neutral while the motor runs, red astern. */
  get engineGauge(): number {
    return this.controls.engineOn ? Math.abs(this.motorThrottle) : 0;
  }

  get engineGaugeClass(): string {
    return this.controls.engineOn && this.motorThrottle < 0 ? 'back' : 'main';
  }

  get engineHint(): string {
    if (this.inboard) return this.controls.engineOn ? 'R/V manetka: naprzód / wstecz · P: zgaś' : 'P: uruchom silniki';
    if (!this.controls.engineDown) return 'O: opuść silnik do wody';
    if (!this.controls.engineOn) return 'P: uruchom · O: podnieś';
    return 'R/V gaz: naprzód / wstecz · P: zgaś · O: podnieś';
  }

  // ---- Jet ski ------------------------------------------------------------------

  /** Throttle lever, -1 (full astern) .. +1 (full ahead): the jet ski's, and the outboard's. */
  get motorThrottle(): number {
    const t = this.controls.throttle ?? 0;
    return Number.isFinite(t) ? Math.max(-1, Math.min(1, t)) : 0;
  }

  /** Lever position in words (WSTECZ / LUZ / WOLNO / PÓŁ / CAŁA NAPRZÓD), as the helm names it. */
  get motorThrottleLabel(): string {
    return throttleText(this.motorThrottle);
  }

  /** Signed throttle percentage next to the gauge. */
  get motorThrottleText(): string {
    const p = Math.round(this.motorThrottle * 100);
    return p > 0 ? `+${p}%` : `${p}%`;
  }

  /** Badge colour, in step with the words of `throttleText` (astern amber, neutral grey, ahead green). */
  get motorBadgeClass(): string {
    const t = this.motorThrottle;
    return t <= -0.05 ? 'st-stall' : t < 0.05 ? 'st-down' : 'st-trim';
  }

  /** Throttle gauge fill: from the centre to the left (astern) or to the right (ahead). */
  get motorFillLeft(): number {
    const t = this.motorThrottle;
    return t >= 0 ? 50 : 50 + t * 50;
  }

  get motorFillWidth(): number {
    return Math.abs(this.motorThrottle) * 50;
  }

  /** Handlebars: how far and which way they are turned. */
  get steerText(): string {
    const r = this.controls.rudder;
    if (Math.abs(r) < 0.02) return 'na wprost';
    return `${Math.round(Math.abs(r) * 100)}% ${r < 0 ? 'w lewo' : 'w prawo'}`;
  }

  get motorHint(): string {
    if (this.motorKind === 'yacht') {
      return 'W/S manetka naprzód / wstecz (zostaje, gdzie ją ustawisz) · X luz · A/D ster · K kotwica';
    }
    return 'W gaz · S hamulec / wsteczny · A/D kierownica (skręca tylko pod gazem) · K kotwica';
  }

  // ---- Kite -----------------------------------------------------------------------

  /** Kite dot on the window view (seen from behind the rider, looking downwind). */
  get kiteDot(): { x: number; y: number } {
    return windowPoint(this.boardInfo.kiteAngle, this.boardInfo.kiteElevation);
  }

  /**
   * Where the autopilot (T) or Z / a jump takes the kite: as the server does,
   * parked at the edge of the window (turned by the apparent wind, deeper with
   * the bar in) on the side we travel, at the riding height; or the zenith.
   */
  get kiteTarget(): { x: number; y: number } {
    const up = this.controls.zenith || this.controls.jump;
    const pos = this.controls.kitePos ?? 0;
    const side = pos !== 0 ? Math.sign(pos) : this.boardInfo.kiteAngle - this.boardInfo.windowShift >= 0 ? 1 : -1;
    const az = this.boardInfo.windowShift + side * kiteParkingEdge(this.controls.bar ?? DEFAULT_BAR);
    return windowPoint(Math.max(-88, Math.min(88, az)), up ? 90 : KITE_RIDE_ELEVATION);
  }

  /** Clock positions along the window edge (9 o'clock left .. 3 o'clock right). */
  readonly clockMarks = [9, 10, 11, 12, 1, 2, 3].map((h, i) => {
    const ang = (Math.PI * i) / 6; // 0 = 9 o'clock (left), PI = 3 o'clock
    return { label: String(h), x: WIN_CX - Math.cos(ang) * WIN_LABEL_R, y: WIN_CY + 4 - Math.sin(ang) * WIN_LABEL_R };
  });

  /** Power zone centre, turned with the window by the apparent wind. */
  get powerCentreX(): number {
    return WIN_CX + Math.sin((this.boardInfo.windowShift * Math.PI) / 180) * WIN_R;
  }

  /**
   * Tip of the arrow drawn from the kite dot: where its leading edge points,
   * seen from behind the rider (a parked kite: level, toward the edge).
   */
  get kiteNose(): { x: number; y: number } {
    const p = this.kiteDot;
    const b = this.boardInfo;
    const n = kiteNoseVector(b.kiteAngle, b.kiteElevation, b.kiteHeading, this.nose);
    return { x: p.x + n.r * 14, y: p.y - n.u * 14 };
  }

  private readonly nose: WindowVec = { d: 0, r: 0, u: 1 };

  /** Bar tilt -1 (left end pulled) .. +1 (right end pulled). */
  get barTilt(): number {
    return this.controls.kiteSteer ?? 0;
  }

  get barTiltLabel(): string {
    const s = this.barTilt;
    if (s < -0.1) return 'Bar: ciągniesz lewą stronę — latawiec skręca w lewo';
    if (s > 0.1) return 'Bar: ciągniesz prawą stronę — latawiec skręca w prawo';
    return 'Bar poziomo — latawiec leci prosto, na krawędzi okna stoi';
  }

  get kiteBadge(): string {
    const b = this.boardInfo;
    if (b.airborne) return 'W POWIETRZU';
    if (!b.kiteUp) return 'W WODZIE';
    if (b.kiteElevation >= 80) return 'ZENIT';
    if (b.kitePower < 0.35) return 'SŁABO';
    if (b.sideMatch < 0.3) return 'ZŁA STRONA';
    if (b.kitePower > 1.25) return 'MOCNO';
    return 'CIĄGNIE';
  }

  get kiteBadgeClass(): string {
    const b = this.boardInfo;
    if (!b.kiteUp) return 'st-down';
    if (b.sideMatch < 0.3 || b.kitePower > 1.25) return 'st-stall';
    if (b.kiteElevation >= 80 && !b.airborne) return 'st-luff';
    return 'st-trim';
  }

  /**
   * Flight model: Q / E turn the kite, it flies where its leading edge points
   * (held on, it loops); with the bar level it flies straight on and parks at
   * the edge of the window. T parks it at the edge on the side of travel.
   */
  get kiteHint(): string {
    const b = this.boardInfo;
    if (!b.kiteUp) return 'G: postaw latawiec z wody';
    if (b.airborne) return 'Trzymaj Spację = zenit; puść nisko = lądowanie';
    if (b.kiteElevation >= 80) return 'W zenicie nie ciągnie — dobre na postój';
    if (b.kitePower > 1.25) return 'Głęboko w strefie mocy — uważaj w szkwałach';
    return 'Q/E skręca latawiec: leci tam, gdzie ma nos (trzymane = pętla) · W/S moc · T autopilot';
  }

  // ---- Windsurf / jumps ---------------------------------------------------------

  get rakeFillLeft(): number {
    const r = this.controls.rake ?? 0;
    return r >= 0 ? 50 : 50 + r * 50;
  }

  get rakeFillWidth(): number {
    return Math.abs(this.controls.rake ?? 0) * 50;
  }

  get rakeHint(): string {
    const r = this.controls.rake ?? 0;
    if (r > 0.1) return 'Maszt na rufę — środek ożaglowania z tyłu: ostrzysz';
    if (r < -0.1) return 'Maszt na dziób — środek ożaglowania z przodu: odpadasz';
    return 'Maszt pionowo — Q/E pochyla pędnik';
  }

  /** Kite: edge tension; windsurf: wave face ahead (when to pop). */
  /** How a foiling craft takes power off (its rig, the kite's bar, the sails). */
  get foilControl(): FoilControl {
    return this.board === 'kite' ? 'kite' : this.board ? 'rig' : 'sails';
  }

  /** The windsurf rig's card title: the wingfoil's wing with its size. */
  get rigTitle(): string {
    if (this.board !== 'wing') {
      return 'Pędnik';
    }
    const size = this.foil?.wingSize;
    return size ? `Skrzydło ${String(size).replace('.', ',')} m²` : 'Skrzydło';
  }

  get foilHigh(): boolean {
    return !!this.foil && foilTooHigh(this.foil);
  }

  get foilLiftShare(): number {
    return this.foil ? (this.foil.foiling ? 1 : Math.min(1, this.foil.lift)) : 0;
  }

  get foilBadge(): string {
    const f = this.foil;
    if (!f) {
      return '';
    }
    if (f.splashdown) {
      return f.splashdown === 'ventilated' ? 'ZERWANY' : f.splashdown === 'grounded' ? 'DNO' : 'WYSKOCZYŁ';
    }
    if (f.foiling) {
      return 'W LOCIE';
    }
    return f.pumps && f.pumping ? 'POMPOWANIE' : 'W WODZIE';
  }

  get foilHeightText(): string {
    const f = this.foil;
    return f ? `${f.height.toFixed(1)} m z ${f.rideHeight.toFixed(1)} (max ${f.breach.toFixed(1)})` : '';
  }

  get foilText(): string {
    const f = this.foil;
    if (!f) {
      return '';
    }
    const hint = foilHint(f, this.foilControl);
    if (hint) {
      return hint;
    }
    return `Na foilu: skręcaj łagodnie, w podmuchu odpuść moc. Ląduje poniżej ok. ${f.touchdownKnots.toFixed(1)} kn.`;
  }

  get jumpTiming(): number {
    return this.board === 'kite' ? this.boardInfo.edge : this.boardInfo.ramp;
  }

  get jumpHint(): string {
    return this.board === 'kite'
      ? 'Rozpędź się w poprzek wiatru, obciąż krawędź, Spacja = latawiec w zenit'
      : 'W ślizgu, gdy rośnie fala: Spacja = wybicie';
  }

  get landingLabel(): string {
    return landingText(this.boardInfo.landing);
  }

  // ---- Heel -----------------------------------------------------------------------

  get heelAbs(): number {
    return Math.abs(this.heel);
  }

  get heelSide(): string {
    if (this.heelAbs < 1) return '';
    return this.heel < 0 ? 'L' : 'P';
  }

  get heelLabel(): string {
    const a = this.heelAbs;
    if (this.capsizeDeg !== null && a >= this.capsizeDeg) return 'WYWROTKA!';
    if (this.capsizeDeg === null && a >= 45) return 'BURTA W WODZIE — OSTRZY';
    if (a >= 40) return 'BURTA W WODZIE';
    if (a >= 22) return 'MOCNY PRZECHYŁ';
    if (a >= 8) return 'w przechyle';
    return 'na równej stępce';
  }

  /** The heel warning in a few words (chip); the full wording stays in `heelLabel`. */
  get heelChip(): string {
    const a = this.heelAbs;
    if (this.capsizeDeg !== null && a >= this.capsizeDeg) return 'WYWROTKA!';
    return a >= 40 ? 'BURTA W WODZIE' : 'MOCNY PRZECHYŁ';
  }

  /** A ballasted keelboat laid over this far rounds up into the wind by itself. */
  get roundingUp(): boolean {
    return !this.board && !this.motor && this.capsizeDeg === null && this.heelAbs >= 45;
  }

  /**
   * Heel worth a warning chip: a hard-pressed hull, or - for a board rider, who
   * always leans against the rig - only the angle that throws them.
   */
  get heelAlert(): boolean {
    if (this.motor) return false;
    if (this.board) return this.capsizeDeg !== null && this.heelAbs >= this.capsizeDeg;
    return this.heelAbs >= (this.heelWarnDeg ?? 22);
  }

  /** The warning in red: a hull in the water, or a multihull close to going over. */
  get heelDanger(): boolean {
    if (this.heelWarnDeg !== null && this.capsizeDeg !== null) {
      return this.heelAbs >= this.capsizeDeg * 0.85;
    }
    return this.heelAbs >= 40;
  }

  // Marker on a -60..+60 deg track (0 = centre, upright).
  get heelMarkLeft(): number {
    const clamped = Math.max(-60, Math.min(60, this.heel));
    return 50 + (clamped / 60) * 50;
  }

  // ---- Rudder / board edge --------------------------------------------------------

  get rudderAngle(): number {
    return this.controls.rudder * 60;
  }

  get rudderAngleAbs(): number {
    return Math.abs(this.controls.rudder) * 60;
  }

  get rudderDir(): string {
    if (Math.abs(this.controls.rudder) < 0.02) return '';
    return this.controls.rudder < 0 ? 'L' : 'P';
  }

  get rudderFillLeft(): number {
    return this.controls.rudder >= 0 ? 50 : 50 + this.controls.rudder * 50;
  }

  get rudderFillWidth(): number {
    return Math.abs(this.controls.rudder) * 50;
  }

  get rudderHint(): string {
    if (this.board && this.boardInfo.walking) {
      return 'Pieszo: A/D obrót, W/S krok';
    }
    if (this.board) {
      if (Math.abs(this.controls.rudder) < 0.02) return 'Deska płasko';
      return this.controls.rudder < 0 ? 'Krawędź w lewo' : 'Krawędź w prawo';
    }
    // Making sternway the rudder works the other way round: the stern goes where it points.
    if (Math.abs(this.controls.rudder) < 0.02) return this.astern ? 'Wstecz: ster na wprost' : 'Ster na wprost';
    if (this.astern) return this.controls.rudder < 0 ? 'Wstecz: rufa w lewo' : 'Wstecz: rufa w prawo';
    return this.controls.rudder < 0 ? 'Skręt w lewo' : 'Skręt w prawo';
  }

  /** The line under the rudder / board-edge track. */
  get steerHint(): string {
    if (this.rudderBraking) return 'Za duży kąt — ster hamuje';
    if (this.roundingUp) return 'Burta w wodzie — jacht sam ostrzy';
    return this.rudderHint;
  }

  // ---- Sails / guns ---------------------------------------------------------------

  get absJib(): number {
    return Math.abs(this.jibThrust);
  }

  sailName(kind: ForesailKind): string {
    return foresailOf(kind).name;
  }

  keyOf(kind: ForesailKind): string {
    return Object.entries(HEADSAIL_KEYS).find(([, k]) => k === kind)?.[0] ?? '';
  }

  /** The sail is set, or going up. */
  extraOn(kind: ForesailKind): boolean {
    const e = this.controls.extra;
    return !!e && ((e.kind === kind && e.next !== null && (e.next === undefined || e.next === kind)) || e.next === kind);
  }

  /** The big headsail's line on the deck: what is set, how far up, how it draws. */
  get extraLabel(): string {
    const e = this.controls.extra;
    if (!e || (!e.kind && !e.next)) {
      return '';
    }
    if (e.next === null) {
      return `${foresailOf(e.kind).name}: w dół`;
    }
    if (e.next && e.next !== e.kind) {
      return `${e.kind ? foresailOf(e.kind).name + ' w dół, ' : ''}${foresailOf(e.next).name} w górę`;
    }
    return `${foresailOf(e.kind).name} ${this.pct(e.deploy)} · ${this.stateText(this.extraState)}`;
  }

  get jibSideLabel(): string {
    if (this.controls.jib.side < 0) return 'L';
    if (this.controls.jib.side > 0) return 'P';
    return '—';
  }

  get pointOfSailText(): string {
    switch (this.pointOfSail) {
      case 'irons': return 'W LINII WIATRU';
      case 'closehaul': return 'OSTRY BAJDEWIND';
      case 'close': return 'BAJDEWIND';
      case 'beam': return 'PÓŁWIATR';
      case 'broad': return 'BAKSZTAG';
      case 'deeprun': return 'PEŁNY BAKSZTAG';
      case 'run': return 'FORDEWIND';
    }
  }

  stateText(state: SailStateLabel): string {
    switch (state) {
      case 'luff': return 'ŁOPOCZE';
      case 'stall': return 'PRZEBRANA';
      case 'back': return 'KONTRA';
      case 'trim': return 'CIĄGNIE';
      case 'down': return 'ZWINIĘTY';
    }
  }

  clampPct(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) * 100 : 0;
  }

  /** A 0..1 (or signed) fraction as a whole percentage. */
  pct(value: number): string {
    return `${Number.isFinite(value) ? Math.round(value * 100) : 0}%`;
  }

  get cannonReady(): boolean {
    return this.cannonCooldown <= 0.001;
  }

  get cannonStatusText(): string {
    if (this.armedSide) {
      return 'ŁADOWANIE';
    }
    return this.cannonReady ? 'GOTOWE' : 'PRZEŁADUNEK';
  }

  get armedSideLabel(): string {
    switch (this.armedSide) {
      case 'port': return '· lewa burta';
      case 'starboard': return '· prawa burta';
      default: return '';
    }
  }
}

/** Window view coordinates (SVG): centre (100, 100), radius 78. */
function windowPoint(kiteAngleDeg: number, kiteElevationDeg: number): { x: number; y: number } {
  const p = kiteWindowXY(kiteAngleDeg, kiteElevationDeg);
  return { x: WIN_CX + p.x * WIN_R, y: WIN_CY - p.y * WIN_R };
}

function loadFold(): boolean | null {
  try {
    const saved = localStorage.getItem(FOLD_KEY);
    return saved === '1' ? true : saved === '0' ? false : null;
  } catch {
    return null; // storage unavailable: automatic
  }
}

function saveFold(folded: boolean): void {
  try {
    localStorage.setItem(FOLD_KEY, folded ? '1' : '0');
  } catch {
    /* storage unavailable: keep for this session only */
  }
}
