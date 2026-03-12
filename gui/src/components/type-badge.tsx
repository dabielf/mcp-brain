import { TYPE_COLORS } from "@/lib/constants";

export function TypeBadge({ type, size = "sm" }: { type: string; size?: "sm" | "xs" }) {
  const color = TYPE_COLORS[type] || "#9d99a8";
  const cls = size === "xs"
    ? "text-[9px] px-1.5 py-px"
    : "text-[10px] px-2 py-0.5";

  return (
    <span
      className={`${cls} rounded-md font-semibold font-mono tracking-wider uppercase`}
      style={{ color, backgroundColor: `${color}18`, boxShadow: `inset 0 0 0 1px ${color}20` }}
    >
      {type}
    </span>
  );
}
