import { useEffect, useRef, useState } from "react";

type Point = { label: string; value: number };

/** Single-series column chart: one hue, capped bar width, rounded data-ends, hairline grid, hover tooltip. */
export function ColumnChart({ data, format, height = 220, color = "var(--accent)" }: { data: Point[]; format: (n: number) => string; height?: number; color?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pad = { top: 12, right: 8, bottom: 24, left: 44 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...data.map((d) => d.value));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const band = innerW / Math.max(1, data.length);
  const barW = Math.max(2, Math.min(24, band - 2));
  const y = (v: number) => pad.top + innerH - (v / top) * innerH;
  const labelEvery = Math.ceil(data.length / Math.max(2, Math.floor(innerW / 56)));
  const h = hover != null ? data[hover] : null;

  return (
    <div ref={ref} className="relative w-full min-w-0 overflow-hidden" dir="ltr">
      <svg width={width} height={height} role="img" className="block overflow-visible">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="var(--c-border)" strokeWidth={1} />
            <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-[var(--c-muted)] text-[10px] tabular">
              {compact(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.left + i * band + (band - barW) / 2;
          const bh = Math.max(0, y(0) - y(d.value));
          const r = Math.min(4, barW / 2, bh);
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              {/* generous hit target */}
              <rect x={pad.left + i * band} y={pad.top} width={band} height={innerH} fill="transparent" />
              {bh > 0 ? (
                <path
                  d={`M${x},${y(0)} V${y(0) - bh + r} Q${x},${y(0) - bh} ${x + r},${y(0) - bh} H${x + barW - r} Q${x + barW},${y(0) - bh} ${x + barW},${y(0) - bh + r} V${y(0)} Z`}
                  fill={color}
                  opacity={hover == null || hover === i ? 1 : 0.45}
                />
              ) : null}
              {i % labelEvery === 0 ? (
                <text x={pad.left + i * band + band / 2} y={height - 6} textAnchor="middle" className="fill-[var(--c-muted)] text-[10px] tabular">
                  {d.label.slice(5)}
                </text>
              ) : null}
            </g>
          );
        })}
        <line x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} stroke="var(--c-muted)" strokeOpacity={0.5} strokeWidth={1} />
      </svg>
      {h && hover != null ? (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: pad.left + hover * band + band / 2, top: y(h.value) - 6 }}
        >
          <p className="text-muted tabular">{h.label}</p>
          <p className="font-semibold tabular">{format(h.value)}</p>
        </div>
      ) : null}
    </div>
  );
}

function niceTicks(max: number) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function compact(n: number) {
  return Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Horizontal share bar list (e.g. status mix). Text in ink, color only on the mark. */
export function ShareBars({
  items,
  total,
  format = String,
}: {
  items: Array<{ key: string; label: string; value: number; color: string }>;
  total: number;
  /** How to print a value (counts by default; pass `money` for amounts). */
  format?: (v: number) => string;
}) {
  return (
    <ul className="grid gap-2.5">
      {items.map((it) => {
        const pct = total ? it.value / total : 0;
        return (
          <li key={it.key} className="grid grid-cols-[110px_1fr_auto] items-center gap-3 text-sm">
            <span className="flex items-center gap-2 truncate">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: it.color }} />
              {it.label}
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-black/5">
              <span className="block h-full rounded-full" style={{ width: `${pct * 100}%`, background: it.color }} />
            </span>
            <span className="text-end text-muted tabular">
              {format(it.value)} · {(pct * 100).toFixed(0)}%
            </span>
          </li>
        );
      })}
    </ul>
  );
}
