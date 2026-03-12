export const TYPE_COLORS: Record<string, string> = {
  thought: "#8b8baa",
  action: "#e8a44a",
  person: "#4ac0e8",
  goal: "#5ae85a",
  project: "#e85a8a",
  resource: "#c8a45a",
};

export function getNodeLabel(metadata: Record<string, unknown>): string {
  return (metadata.name || metadata.content || metadata.title || "Untitled") as string;
}

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function truncate(str: string, len: number): string {
  if (str.length <= len) return str;
  return str.slice(0, len) + "...";
}
