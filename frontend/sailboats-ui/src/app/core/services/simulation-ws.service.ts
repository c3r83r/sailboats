import { Injectable, NgZone, inject } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { HelmControlState, Season, SimulationSnapshot, VesselClass, WeatherSettings } from '../../store/simulation/simulation.models';

export type ConnectionStatus = 'connected' | 'disconnected';

/**
 * The server sends a snapshot every 50 ms. When nothing at all arrives for
 * this long the connection is dead even if the socket still says OPEN (Wi-Fi
 * roaming, a mobile network switching cells, a NAT dropping the mapping):
 * close it so the game reconnects now instead of after minutes of TCP timeout.
 */
export const SILENCE_TIMEOUT_MS = 6000;

/**
 * Thin wrapper around the simulation WebSocket. It does not reconnect on its
 * own: the game shell decides (it must refresh the 15-minute access token
 * first), see AppComponent.onConnectionStatus.
 */
@Injectable({ providedIn: 'root' })
export class SimulationWsService {
  private socket?: WebSocket;
  private readonly snapshotSubject = new Subject<SimulationSnapshot>();
  private readonly statusSubject = new Subject<ConnectionStatus>();
  private readonly zone = inject(NgZone);
  private lastMessageAt = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  connect(token: string): Observable<SimulationSnapshot> {
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED || this.socket.readyState === WebSocket.CLOSING) {
      const base = environment.simulationWsUrl || this.resolveWsUrl();
      const socket = new WebSocket(`${base}?token=${encodeURIComponent(token)}`);
      this.socket = socket;

      socket.onopen = () => {
        this.lastMessageAt = Date.now();
        this.startWatchdog();
        this.statusSubject.next('connected');
      };
      socket.onclose = () => {
        // Ignore late close events of a socket that was already replaced.
        if (this.socket === socket || this.socket === undefined) {
          this.stopWatchdog();
          this.statusSubject.next('disconnected');
        }
      };
      socket.onmessage = (event) => {
        this.lastMessageAt = Date.now();
        let data: SimulationSnapshot;
        try {
          data = JSON.parse(event.data) as SimulationSnapshot;
        } catch {
          return; // never let one malformed frame kill the stream
        }
        this.snapshotSubject.next(data);
      };
    }

    return this.snapshotSubject.asObservable();
  }

  /** True while a socket is open (the game shell asks after coming back to the page). */
  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Close the connection on purpose (idle/away or logout). */
  disconnect(): void {
    this.stopWatchdog();
    if (this.socket) {
      const socket = this.socket;
      this.socket = undefined;
      socket.close(1000, 'client disconnect');
    }
  }

  status$(): Observable<ConnectionStatus> {
    return this.statusSubject.asObservable();
  }

  // Checked once a second outside Angular (no change detection for it).
  private startWatchdog(): void {
    this.stopWatchdog();
    this.zone.runOutsideAngular(() => {
      this.watchdog = setInterval(() => {
        const socket = this.socket;
        if (socket?.readyState === WebSocket.OPEN && Date.now() - this.lastMessageAt > SILENCE_TIMEOUT_MS) {
          // Over a dead link the closing handshake never completes, so do not
          // wait for onclose: drop the socket and report the loss right away
          // (inside Angular, so the reconnect and its socket run in the zone).
          this.zone.run(() => {
            this.stopWatchdog();
            this.socket = undefined;
            socket.onclose = null;
            socket.onmessage = null;
            try {
              socket.close(4000, 'silent');
            } catch {
              /* already closing */
            }
            this.statusSubject.next('disconnected');
          });
        }
      }, 1000);
    });
  }

  private stopWatchdog(): void {
    if (this.watchdog !== null) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  /**
   * Builds the WebSocket URL from the current page origin so the production
   * bundle works on any domain behind TLS (https -> wss) without a rebuild.
   */
  private resolveWsUrl(): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws/simulation`;
  }

  sendControls(c: HelmControlState): void {
    this.send({
      rudder: c.rudder,
      sailTrim: c.sailTrim,
      anchored: c.anchored,
      heelLoad: c.heelLoad ?? 0,
      // Boards (ignored by the server for keelboats).
      rake: c.rake ?? 0,
      kitePos: c.kitePos ?? 0,
      rigDown: c.rigDown ?? false,
      zenith: c.zenith ?? false,
      jump: c.jump ?? false,
      walk: c.walk ?? 0,
      kiteSteer: c.kiteSteer ?? 0,
      kiteAuto: c.kiteAuto ?? false,
      engineDown: c.engineDown ?? false,
      engineOn: c.engineOn ?? false,
      throttle: c.throttle ?? 0,
      // Aircraft: the up/down control (collective, elevator, burner / vent, paramotor throttle).
      lift: c.lift ?? 0,
      // The headsail set (null = the working jib) and wing on wing, for the drive cap and the others' view.
      foresail: c.extra?.kind && c.extra.deploy >= 0.05 ? c.extra.kind : null,
      winged: c.winged ?? false,
      switchStance: c.switchStance ?? false,
      gearIdx: c.gearIdx ?? -1,
    });
  }

  sendFire(side: string, power: number): void {
    this.send({ type: 'fire', side, power });
  }

  sendJoinLake(lakeId: string): void {
    this.send({ type: 'joinLake', lakeId });
  }

  sendCreateLake(
    size: string,
    bots: boolean,
    windDirection: number | null,
    name: string,
    weather: WeatherSettings,
    season: Season = 'summer',
  ): void {
    this.send({ type: 'createLake', size, bots, windDirection, name, weather, season });
  }

  /** Take out `vessel`: where the player is now (`here`), else from the harbour / its own site. */
  sendChooseVessel(vessel: VesselClass, here = false): void {
    this.send(here ? { type: 'chooseVessel', vessel, here: true } : { type: 'chooseVessel', vessel });
  }

  /** Drop a mark at (x, y) (2D click), or over the side of our boat without a spot (3D, B key). */
  sendPlaceMark(shared: boolean, x?: number, y?: number): void {
    const at = x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y);
    this.send(at ? { type: 'placeMark', shared, x, y } : { type: 'placeMark', shared });
  }

  sendRemoveMark(id: string): void {
    this.send({ type: 'removeMark', id });
  }

  /** Remove all our private (`shared` false) or all our shared marks. */
  sendClearMarks(shared: boolean): void {
    this.send({ type: 'clearMarks', shared });
  }

  // ---- Crew: `id` is the other player ------------------------------------------

  /** Ask to come aboard the boat `id`. */
  sendBoardRequest(id: string): void {
    this.send({ type: 'boardRequest', id });
  }

  /** Withdraw our request. */
  sendBoardCancel(): void {
    this.send({ type: 'boardCancel' });
  }

  /** Captain: let the player `id` aboard, or not. */
  sendBoardAnswer(id: string, accept: boolean): void {
    this.send({ type: 'boardAnswer', id, accept });
  }

  /** Crew: get off (our own boat goes back alongside). */
  sendDisembark(): void {
    this.send({ type: 'disembark' });
  }

  /** Captain: put the crew member `id` off. */
  sendPutOff(id: string): void {
    this.send({ type: 'putOff', id });
  }

  private send(payload: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }
}
