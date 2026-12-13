/**
 * v2.7.3 — the videoId behind a `youtube`-type engine link.
 *
 * The provider emits ordinary watch URLs (`youtube.com/watch?v=<id>`).
 * This helper lives in a plain module (no React Native imports) so BOTH
 * the player screen and the Node-based regression scripts can use the
 * exact same parse. A bare videoId is accepted for forward-compat with
 * other emission shapes.
 */
export const youtubeVideoIdOf = (url: string): string | null => {
  if (!url) return null;
  const watch = /[?&]v=([\w-]{6,})/.exec(url);
  if (watch) return watch[1];
  const youtuBe = /youtu\.be\/([\w-]{6,})/.exec(url);
  if (youtuBe) return youtuBe[1];
  if (/^[\w-]{8,12}$/.test(url)) return url;
  return null;
};
