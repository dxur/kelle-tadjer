import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";

/**
 * Swipeable slide track with arrows and clickable dots.
 * Works with touch, mouse and keyboard, in both LTR and RTL (scrollLeft is negative in RTL).
 */
export function Carousel({ count, children, className }: { count: number; children: ReactNode; className?: string }) {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);

  const goTo = (i: number) => {
    const el = track.current;
    if (!el) return;
    const next = Math.max(0, Math.min(count - 1, i));
    const dir = getComputedStyle(el).direction === "rtl" ? -1 : 1;
    el.scrollTo({ left: dir * next * el.clientWidth, behavior: "smooth" });
    setIndex(next);
  };

  if (count === 0) return null;
  const arrow =
    "absolute top-1/2 z-10 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-slate-800 shadow-md backdrop-blur transition hover:bg-white disabled:pointer-events-none disabled:opacity-0";

  return (
    <div className={className}>
      <div className="relative">
        <div
          ref={track}
          tabIndex={0}
          onKeyDown={(e) => {
            const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
            if (e.key === "ArrowRight") goTo(index + (rtl ? -1 : 1));
            if (e.key === "ArrowLeft") goTo(index + (rtl ? 1 : -1));
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            setIndex(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
          }}
          className="flex snap-x snap-mandatory overflow-x-auto outline-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:w-full [&>*]:shrink-0 [&>*]:snap-center"
        >
          {children}
        </div>
        {count > 1 ? (
          <>
            <button
              type="button"
              aria-label="previous"
              onClick={() => goTo(index - 1)}
              disabled={index === 0}
              className={cn(arrow, "[inset-inline-start:0.5rem]")}
            >
              <ChevronLeft className="size-5 rtl:rotate-180" />
            </button>
            <button
              type="button"
              aria-label="next"
              onClick={() => goTo(index + 1)}
              disabled={index === count - 1}
              className={cn(arrow, "[inset-inline-end:0.5rem]")}
            >
              <ChevronRight className="size-5 rtl:rotate-180" />
            </button>
          </>
        ) : null}
      </div>
      {count > 1 ? (
        <div className="mt-2.5 flex justify-center gap-1.5">
          {Array.from({ length: count }, (_, k) => (
            <button
              key={k}
              type="button"
              aria-label={`${k + 1}`}
              onClick={() => goTo(k)}
              className={cn("h-2 rounded-full transition-all", k === index ? "w-6 bg-primary" : "w-2 bg-line hover:bg-muted/40")}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
