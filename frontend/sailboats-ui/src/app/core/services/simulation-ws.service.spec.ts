import { TestBed } from '@angular/core/testing';
import { SILENCE_TIMEOUT_MS, SimulationWsService } from './simulation-ws.service';

/** Minimal stand-in for the browser WebSocket. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static last: FakeSocket | null = null;
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  closed: number | null = null;
  sent: string[] = [];

  constructor(readonly url: string) {
    FakeSocket.last = this;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  message(data: object): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(code?: number): void {
    // Over a dead link the closing handshake never finishes: no onclose here.
    this.readyState = FakeSocket.CLOSING;
    this.closed = code ?? 1000;
  }
}

describe('SimulationWsService', () => {
  const realSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
  let ws: SimulationWsService;
  let statuses: string[];

  beforeEach(() => {
    jest.useFakeTimers();
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
    TestBed.configureTestingModule({});
    ws = TestBed.inject(SimulationWsService);
    statuses = [];
    ws.status$().subscribe((s) => statuses.push(s));
  });

  afterEach(() => {
    jest.useRealTimers();
    (globalThis as { WebSocket?: unknown }).WebSocket = realSocket;
  });

  it('gives up on a connection that went silent and reports it at once', () => {
    ws.connect('token').subscribe();
    const socket = FakeSocket.last!;
    socket.open();
    expect(statuses).toEqual(['connected']);
    expect(ws.isOpen).toBe(true);

    // Snapshots keep it alive.
    for (let t = 0; t < 10; t++) {
      jest.advanceTimersByTime(1000);
      socket.message({ serverTime: t });
    }
    expect(statuses).toEqual(['connected']);

    // Then nothing arrives: reported as lost without waiting for a close handshake.
    jest.advanceTimersByTime(SILENCE_TIMEOUT_MS + 1500);
    expect(statuses).toEqual(['connected', 'disconnected']);
    expect(socket.closed).toBe(4000);
    expect(ws.isOpen).toBe(false);

    // The next connect opens a fresh socket.
    ws.connect('token').subscribe();
    expect(FakeSocket.last).not.toBe(socket);
  });

  it('sends the mark requests the server expects', () => {
    ws.connect('token').subscribe();
    const socket = FakeSocket.last!;
    socket.open();
    ws.sendPlaceMark(false);
    ws.sendPlaceMark(true, 12.5, 3.25);
    ws.sendPlaceMark(true, Number.NaN, 3); // not a spot: over the side instead
    ws.sendRemoveMark('mark-7');
    ws.sendClearMarks(false);
    expect(socket.sent.map((s) => JSON.parse(s))).toEqual([
      { type: 'placeMark', shared: false },
      { type: 'placeMark', shared: true, x: 12.5, y: 3.25 },
      { type: 'placeMark', shared: true },
      { type: 'removeMark', id: 'mark-7' },
      { type: 'clearMarks', shared: false },
    ]);
  });

  it('does not trip on a quiet but healthy start or after a deliberate disconnect', () => {
    ws.connect('token').subscribe();
    const socket = FakeSocket.last!;
    jest.advanceTimersByTime(SILENCE_TIMEOUT_MS * 2); // still connecting: no watchdog yet
    expect(statuses).toEqual([]);
    socket.open();
    ws.disconnect();
    jest.advanceTimersByTime(SILENCE_TIMEOUT_MS * 2);
    expect(statuses).toEqual(['connected']);
  });
});
