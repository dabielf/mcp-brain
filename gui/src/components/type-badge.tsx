import { TYPE_COLORS } from "@/lib/constants";

export function TypeBadge({ type }: { type: string }) {
  const color = TYPE_COLORS[type] || "#6b6b8a";
  return (
    <span
      className="text-[10px] px-1.5 py-0.5 rounded font-medium"
      style={{ color, backgroundColor: `${color}22` }}
    >
      {type}
    </span>
  );
}
