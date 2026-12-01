import { gameKey } from './game-keys';

describe('gameKey', () => {
  it('names letters by their position, whatever the modifiers or layout produce', () => {
    expect(gameKey({ code: 'KeyA', key: 'a' })).toBe('a');
    expect(gameKey({ code: 'KeyA', key: 'A' })).toBe('a'); // Shift / Caps Lock
    expect(gameKey({ code: 'KeyA', key: 'ą' })).toBe('a'); // AltGr on the Polish layout
    expect(gameKey({ code: 'KeyW', key: 'ц' })).toBe('w'); // a Cyrillic layout
    expect(gameKey({ code: 'KeyS', key: 'Dead' })).toBe('s');
  });

  it('releases a key under the same name it was pressed with', () => {
    const down = gameKey({ code: 'KeyD', key: 'd' });
    const up = gameKey({ code: 'KeyD', key: 'D' }); // Shift pressed meanwhile
    expect(up).toBe(down);
  });

  it('maps digits, space, shift and arrows to the names the helm uses', () => {
    expect(gameKey({ code: 'Digit1', key: '!' })).toBe('1');
    expect(gameKey({ code: 'Digit2', key: '2' })).toBe('2');
    expect(gameKey({ code: 'Space', key: ' ' })).toBe(' ');
    expect(gameKey({ code: 'ShiftLeft', key: 'Shift' })).toBe('shift');
    expect(gameKey({ code: 'ShiftRight', key: 'Shift' })).toBe('shift');
    expect(gameKey({ code: 'ArrowLeft', key: 'ArrowLeft' })).toBe('arrowleft');
  });

  it('falls back to the key when there is no position code', () => {
    expect(gameKey({ code: '', key: 'W' })).toBe('w');
    expect(gameKey({ code: 'Numpad1', key: '1' })).toBe('1');
    expect(gameKey({ code: 'Unidentified', key: 'Escape' })).toBe('escape');
  });
});
