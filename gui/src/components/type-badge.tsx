import { TYPE_COLORS } from "@/lib/constants";

export function TypeBadge({ type, size = "sm" }: { type: string; size?: "sm" | "xs" }) {
  const color = TYPE_COLORS[type] || "#9d99a8";
  const cls = size === "xs"
    ? "text-[9px] px-1 py-px"
    : "text-[10px] px-1.5 py-0.5";

  return (
    <span
      className={`${cls} rounded font-medium font-mono tracking-wide uppercase`}
      style={{ color, backgroundColor: `${color}18`, border: `1px solid ${color}30` }}
    >
      {type}
    </span>
  );
}
