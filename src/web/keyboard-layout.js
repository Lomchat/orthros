// The player's keyboard layout: the character each key types, by the key's place (KeyboardEvent.code), as Chrome tells it
// (navigator.keyboard.getLayoutMap(): a secure context, the top page). For an engine that reads its controls by the
// keys' places and names them as the player's keyboard does — Vice City's (docs/browser-ports.md, "Orthros' keys").

/**
 * The layout as { code: key } — an AZERTY's KeyW: "z", KeyQ: "a", Semicolon: "m" —, or null when the browser does not
 * tell it within `ms` (another browser, a frame without the keyboard-map permission).
 */
export async function keyboardLayout(ms = 1000) {
  try {
    const asked = navigator.keyboard?.getLayoutMap?.();
    if (!asked) return null;
    const map = await Promise.race([asked, new Promise((done) => setTimeout(() => done(null), ms))]);
    return map ? Object.fromEntries(map) : null;
  } catch {
    return null;
  }
}
