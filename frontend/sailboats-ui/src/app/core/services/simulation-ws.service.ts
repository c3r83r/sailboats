import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { SimulationSnapshot, WeatherSettings } from '../../store/simulation/simulation.models';

export type ConnectionStatus = 'connected' | 'disconnected';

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

  connect(token: string): Observable<SimulationSnapshot> {
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED || this.socket.readyState === WebSocket.CLOSING) {
      const base = environment.simulationWsUrl || this.resolveWsUrl();
      const socket = new WebSocket(`${base}?token=${encodeURIComponent(token)}`);
      this.socket = socket;

      socket.onopen = () => this.statusSubject.next('connected');
      socket.onclose = () => {
        // Ignore late close events of a socket that was already replaced.
        if (this.socket === socket || this.socket === undefined) {
          this.statusSubject.next('disconnected');
        }
      };
      socket.onmessage = (event) => {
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

  /** Close the connection on purpose (idle/away or logout). */
  disconnect(): void {
    if (this.socket) {
      const socket = this.socket;
      this.socket = undefined;
      socket.close(1000, 'client disconnect');
    }
  }

  status$(): Observable<ConnectionStatus> {
    return this.statusSubject.asObservable();
  }

  /**
   * Builds the WebSocket URL from the current page origin so the production
   * bundle works on any domain behind TLS (https -> wss) without a rebuild.
   */
  private resolveWsUrl(): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws/simulation`;
  }

  sendControls(rudder: number, sailTrim: number, anchored: boolean, heelLoad = 0): void {
    this.send({ rudder, sailTrim, anchored, heelLoad });
  }

  sendFire(side: string, power: number): void {
    this.send({ type: 'fire', side, power });
  }

  sendJoinLake(lakeId: string): void {
    this.send({ type: 'joinLake', lakeId });
  }

  sendCreateLake(size: string, bots: boolean, windDirection: number | null, name: string, weather: WeatherSettings): void {
    this.send({ type: 'createLake', size, bots, windDirection, name, weather });
  }

  private send(payload: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }
}
