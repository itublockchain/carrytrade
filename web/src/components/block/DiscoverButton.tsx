// Adapted from ObsidianUI discover-button (MIT, obsidianui.dev). Instead of an arrow
// the round knob carries a currency of the app. Every hover hands it on to the next
// one, which slides in from the left while the old one slides out to the right. The
// sequence is shared by every button on the page, so it keeps going where it left off.
import { AnimatePresence, motion } from "motion/react";
import { useState, type MouseEventHandler } from "react";
import { Link } from "react-router-dom";

import { cx } from "@/lib/format";
import "./discover-button.css";

const GLYPHS = ["$", "¥", "₺", "€", "R$"];
let cursor = 0;
/** The next currency in the sequence shared by every button. */
function advance() {
  cursor = (cursor + 1) % GLYPHS.length;
  return cursor;
}

function Glyph({ hover, size, i }: { hover: boolean; size: "sm" | "md"; i: number }) {
  const g = GLYPHS[i]!;
  return (
    <span className="relative grid size-full place-items-center overflow-hidden rounded-full">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={g + i}
          initial={{ x: -22, opacity: 0, filter: "blur(4px)" }}
          animate={{ x: hover ? 3 : 0, opacity: 1, filter: "blur(0px)" }}
          exit={{ x: 24, opacity: 0, filter: "blur(4px)" }}
          transition={{ duration: 0.5, ease: [0.65, 0, 0.076, 1] }}
          className="block font-medium leading-none"
          style={{ fontSize: size === "sm" ? (g.length > 1 ? 11 : 14.5) : g.length > 1 ? 14 : 18 }}
        >
          {g}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function DiscoverButton({
  label,
  to,
  onClick,
  className,
  size = "md",
}: {
  label: string;
  to?: string;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  className?: string;
  size?: "sm" | "md";
}) {
  const [hover, setHover] = useState(false);
  const [i, setI] = useState(cursor);
  const cls = cx("obsidian-discover-button", size === "sm" && "obsidian-discover-button--sm", className);
  const events = {
    onMouseEnter: () => {
      setI(advance());
      setHover(true);
    },
    onMouseLeave: () => setHover(false),
    onFocus: () => setHover(true),
    onBlur: () => setHover(false),
  };
  const face = (
    <>
      <span className="obsidian-discover-button__fill" aria-hidden="true" />
      <span className="obsidian-discover-button__icon" aria-hidden="true">
        <Glyph hover={hover} size={size} i={i} />
      </span>
      <span className="obsidian-discover-button__text">{label}</span>
    </>
  );
  if (to) {
    return (
      <Link className={cls} to={to} {...events}>
        {face}
      </Link>
    );
  }
  return (
    <button className={cls} type="button" onClick={onClick} {...events}>
      {face}
    </button>
  );
}
