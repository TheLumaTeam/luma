/** How long ago, in a few characters. Both times are in seconds. */
export function relativeTime(then: number, now = Date.now() / 1000): string {
  const seconds = Math.max(0, now - then);
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  if (seconds < 172_800) return "yesterday";
  return `${Math.floor(seconds / 86_400)}d ago`;
}
