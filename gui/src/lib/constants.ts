export const TYPE_COLORS: Record<string, string> = {
  thought: "#a8a3c0",
  action: "#e8a44a",
  person: "#5ac8e8",
  goal: "#4ade80",
  project: "#e85a8a",
  resource: "#d4a04a",
};

export function getNodeLabel(metadata: Record<string, unknown>): string {
  return (metadata.name || metadata.content || metadata.title || "Untitled") as string;
}

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

export function truncate(str: string, len: number): string {
  if (str.length <= len) return str;
  return str.slice(0, len) + "\u2026";
}
