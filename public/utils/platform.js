/** Apple-Tastatur? Entscheidet nur, welches Kuerzel eine Tastenkombination NENNT (Cmd+K statt Ctrl+K). */
export function isApplePlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}
