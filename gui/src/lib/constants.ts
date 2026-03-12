export const TYPE_COLORS: Record<string, string> = {
  thought: "#b8a9e0",
  action: "#f0a830",
  person: "#48d4f0",
  goal: "#3de87a",
  project: "#f05888",
  resource: "#e0b040",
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
