// Scroll-linked motion for the landing page. Unlike a one-time reveal, these follow
// the scrollbar both ways: scroll back up and the motion plays backwards.
import { motion, useReducedMotion, useScroll, useSpring, useTransform, type MotionValue } from "motion/react";
import { useRef, type ReactNode } from "react";

/** Rises, sharpens and grows into place as it enters the viewport. */
export function Scrub({
  children,
  className,
  y = 70,
  scale = 0.94,
  from,
  to,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  y?: number;
  scale?: number;
  from?: string;
  to?: string;
  /** Staggers siblings: a later delay starts and ends a little further down the page. */
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shift = Math.round(delay * 120);
  from = from ?? `start ${98 - shift}%`;
  to = to ?? `start ${74 - shift}%`;
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: [from, to] as never });
  const p = useSpring(scrollYProgress, { stiffness: 140, damping: 26, mass: 0.4 });
  const ty = useTransform(p, [0, 1], [y, 0]);
  const sc = useTransform(p, [0, 1], [scale, 1]);
  const op = useTransform(p, [0, 0.6, 1], [0, 0.85, 1]);
  const blur = useTransform(p, [0, 0.7], ["blur(10px)", "blur(0px)"]);
  if (reduce) return <div className={className}>{children}</div>;
  return (
    <motion.div ref={ref} className={className} style={{ y: ty, scale: sc, opacity: op, filter: blur }}>
      {children}
    </motion.div>
  );
}

/** Progress 0..1 of a tall section while it is pinned. */
export function usePinProgress(ref: React.RefObject<HTMLElement | null>): MotionValue<number> {
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  return useSpring(scrollYProgress, { stiffness: 160, damping: 30, mass: 0.35 });
}

/** Words that light up one by one with the scroll. */
export function ScrubWords({ text, progress, className, from = 0, to = 1 }: { text: string; progress: MotionValue<number>; className?: string; from?: number; to?: number }) {
  const words = text.split(" ");
  return (
    <span className={className}>
      {words.map((w, i) => (
        <Word key={i} progress={progress} start={from + ((to - from) * i) / words.length} end={from + ((to - from) * (i + 1)) / words.length}>
          {w}
        </Word>
      ))}
    </span>
  );
}

function Word({ children, progress, start, end }: { children: ReactNode; progress: MotionValue<number>; start: number; end: number }) {
  const op = useTransform(progress, [start, end], [0.16, 1]);
  return (
    <motion.span style={{ opacity: op, display: "inline-block", willChange: "opacity" }} className="mr-[0.24em]">
      {children}
    </motion.span>
  );
}

/** The closing signature: logo and name grow to fill the width as the page ends. */
export function BrandOutro() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end end"] });
  const p = useSpring(scrollYProgress, { stiffness: 120, damping: 24, mass: 0.4 });
  const scale = useTransform(p, [0, 1], [0.45, 1]);
  const y = useTransform(p, [0, 1], [140, 0]);
  const opacity = useTransform(p, [0, 0.5, 1], [0, 0.5, 1]);
  const markRotate = useTransform(p, [0, 1], [-90, 0]);
  const spacing = useTransform(p, [0, 1], ["0.04em", "-0.055em"]);
  return (
    <div ref={ref} className="relative overflow-hidden">
      <motion.div
        style={reduce ? undefined : { scale, y, opacity }}
        className="mx-auto flex max-w-[1500px] origin-bottom items-center justify-center gap-[2.2vw] px-4 pt-10 pb-[3vw] select-none"
      >
        <motion.svg viewBox="0 0 32 32" style={reduce ? undefined : { rotate: markRotate }} className="size-[13vw] max-h-[190px] max-w-[190px] shrink-0">
          <rect width="32" height="32" rx="9" fill="var(--accent)" />
          <path d="M6.5 19.5c3.2-7.2 6.3-7.2 9.5 0s6.3 7.2 9.5 0" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="16" cy="10.5" r="2.1" fill="white" />
        </motion.svg>
        <motion.span style={reduce ? undefined : { letterSpacing: spacing }} className="text-[15.5vw] leading-[0.9] font-medium text-fg xl:text-[230px]">
          carrytrade
        </motion.span>
      </motion.div>
    </div>
  );
}
