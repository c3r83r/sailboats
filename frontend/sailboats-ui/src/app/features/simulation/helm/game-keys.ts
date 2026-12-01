// Keyboard: the name the game gives a key. Pure function, no Angular.

/**
 * The game's name for a key, from its physical position (`event.code`), so
 * the controls work the same on every keyboard layout and a key always
 * releases under the name it was pressed with: with `event.key`, pressing A
 * and letting go of it while AltGr was down came back as "ą", and A stayed
 * held - steering on its own and cancelling D. Keys without a position code
 * (some virtual keyboards) fall back to `event.key`.
 */
export function gameKey(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  const code = event.code ?? '';
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3).toLowerCase();
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  switch (code) {
    case 'Space':
      return ' ';
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'shift';
    case 'ArrowUp':
    case 'ArrowDown':
    case 'ArrowLeft':
    case 'ArrowRight':
      return code.toLowerCase();
  }
  return (event.key ?? '').toLowerCase();
}
