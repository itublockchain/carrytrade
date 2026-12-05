// The rate globe. cobe draws the earth, markers and arcs in WebGL (about 6 kB). cobe 2
// has no loop of its own: this component runs one requestAnimationFrame loop that owns
// rotation, drag with momentum, turning towards a focus point, arc drawing and the
// globe-to-map unroll, and pushes the result with globe.update() every frame.
// Labels are DOM elements bound to the markers with CSS anchor positioning, so they stay
// crisp and fade when a city turns to the far side. The loop only runs while on screen.
import createGlobe, { type Globe as CobeGlobe } from "cobe";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useTheme } from "./ui";

export interface GlobeMarker {
  id: string;
  location: [number, number];
  size?: number;
  color?: [number, number, number];
  label?: ReactNode;
  /** Which side of the marker the label sits on. Neighbours on opposite sides do not collide. */
  labelSide?: "top" | "bottom";
  /** Higher wins when two labels still overlap; the other one fades out. */
  priority?: number;
}

export interface GlobeArc {
  id: string;
  from: [number, number];
  to: [number, number];
  color?: [number, number, number];
  /** Arcs are drawn in over this many ms when they appear. */
  drawMs?: number;
}

export function anglesFor([lat, lng]: [number, number]): [number, number] {
  return [Math.PI - ((lng * Math.PI) / 180 - Math.PI / 2), (lat * Math.PI) / 180];
}

const BLUE: [number, number, number] = [0.24, 0.51, 0.94];
const TWO_PI = Math.PI * 2;

export function Globe({
  markers,
  arcs = [],
  focus,
  autoRotate = true,
  flatten = 0,
  className,
  labelClassName = "",
  scale = 1,
  labelsInteractive = false,
}: {
  markers: GlobeMarker[];
  arcs?: GlobeArc[];
  /** [lat, lng] to turn towards. */
  focus?: [number, number];
  autoRotate?: boolean;
  flatten?: number;
  className?: string;
  labelClassName?: string;
  scale?: number;
  /** Let labels take clicks, for labels that are buttons. */
  labelsInteractive?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const globe = useRef<CobeGlobe | null>(null);
  const { dark } = useTheme();
  const [visible, setVisible] = useState(false);
  const [grabbing, setGrabbing] = useState(false);

  const initial = focus ? anglesFor(focus) : [4.2, 0.3];
  const s = useRef({
    phi: initial[0]!,
    theta: Math.max(-0.4, Math.min(0.6, initial[1]! * 0.6)),
    targetPhi: null as number | null,
    targetTheta: Math.max(-0.4, Math.min(0.6, initial[1]! * 0.6)),
    velocity: 0,
    drag: null as null | { x: number; y: number; phi: number; theta: number; lastX: number; lastT: number },
    idleUntil: 0,
    flatten,
    targetFlatten: flatten,
    arcStart: new Map<string, number>(),
    reduce: false,
    autoRotate,
  });
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const arcsRef = useRef(arcs);
  arcsRef.current = arcs;
  s.current.autoRotate = autoRotate;

  useEffect(() => {
    s.current.targetFlatten = flatten;
  }, [flatten]);

  // turn the shortest way round towards a new focus
  useEffect(() => {
    if (!focus) return;
    const [phi, theta] = anglesFor(focus);
    let target = phi;
    const cur = s.current.phi;
    while (target - cur > Math.PI) target -= TWO_PI;
    while (target - cur < -Math.PI) target += TWO_PI;
    s.current.targetPhi = target;
    s.current.velocity = 0;
    s.current.targetTheta = Math.max(-0.4, Math.min(0.6, theta * 0.6));
  }, [focus?.[0], focus?.[1]]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // arcs draw in when they appear
  const arcsKey = arcs.map((a) => a.id).join("|");
  useEffect(() => {
    const ids = new Set(arcs.map((a) => a.id));
    for (const id of [...s.current.arcStart.keys()]) if (!ids.has(id)) s.current.arcStart.delete(id);
    const t = performance.now();
    for (const a of arcs) if (!s.current.arcStart.has(a.id)) s.current.arcStart.set(a.id, t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arcsKey]);

  // markers change without rebuilding the globe
  const markersKey = markers.map((m) => `${m.id}:${m.size ?? ""}:${m.color?.join(",") ?? ""}`).join("|");
  const markersRef = useRef(markers);
  markersRef.current = markers;
  useEffect(() => {
    globe.current?.update({ markers: markers.map((m) => ({ location: m.location, size: m.size ?? 0.05, color: m.color, id: m.id })) } as never);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markersKey]);

  useEffect(() => {
    if (!visible || !canvas.current || !wrap.current) return;
    s.current.reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    let width = wrap.current.offsetWidth;
    let height = wrap.current.offsetHeight;
    const mobile = width < 520;

    const g = createGlobe(canvas.current, {
      devicePixelRatio: dpr,
      width: width * dpr,
      height: height * dpr,
      phi: s.current.phi,
      theta: s.current.theta,
      dark: dark ? 1 : 0,
      diffuse: dark ? 1.3 : 1.6,
      mapSamples: mobile ? 12000 : 20000,
      mapBrightness: dark ? 4.2 : 9,
      mapBaseBrightness: dark ? 0.02 : 0.05,
      baseColor: dark ? [0.12, 0.16, 0.26] : [1, 1, 1],
      markerColor: BLUE,
      glowColor: dark ? [0.09, 0.16, 0.36] : [0.86, 0.9, 1],
      arcColor: BLUE,
      arcWidth: 0.7,
      arcHeight: 0.32,
      markerElevation: 0.015,
      opacity: dark ? 0.92 : 0.9,
      scale,
      flatten: s.current.flatten,
      markers: markersRef.current.map((m) => ({ location: m.location, size: m.size ?? 0.05, color: m.color, id: m.id })),
      arcs: [],
    } as never);
    globe.current = g;

    const ro = new ResizeObserver(() => {
      if (!wrap.current) return;
      width = wrap.current.offsetWidth;
      height = wrap.current.offsetHeight;
      g.update({ width: width * dpr, height: height * dpr } as never);
    });
    ro.observe(wrap.current);

    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const st = s.current;
      const dt = Math.min(64, now - last) / 16.67; // frames at 60 fps
      last = now;
      if (!document.hidden) {
        if (!st.drag) {
          if (Math.abs(st.velocity) > 0.00005) {
            // momentum after a throw
            st.phi += st.velocity * dt;
            st.velocity *= Math.pow(0.94, dt);
          } else if (st.targetPhi !== null) {
            st.phi += (st.targetPhi - st.phi) * (1 - Math.pow(0.93, dt));
            if (Math.abs(st.targetPhi - st.phi) < 0.0008) st.targetPhi = null;
          } else if (st.autoRotate && !st.reduce && now > st.idleUntil) {
            st.phi += 0.0022 * dt;
          }
          st.theta += (st.targetTheta - st.theta) * (1 - Math.pow(0.93, dt));
        }
        st.flatten += (st.targetFlatten - st.flatten) * (1 - Math.pow(0.92, dt));
        const arcsNow = arcsRef.current.map((a) => {
          const start = st.arcStart.get(a.id) ?? now;
          const p = st.reduce ? 1 : Math.min(1, (now - start) / (a.drawMs ?? 1400));
          return { from: a.from, to: a.to, color: a.color, id: a.id, progress: 1 - Math.pow(1 - p, 3) };
        });
        g.update({ phi: st.phi, theta: st.theta, flatten: st.flatten, scale: scaleRef.current, arcs: arcsNow } as never);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    requestAnimationFrame(() => canvas.current && (canvas.current.style.opacity = "1"));

    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      g.destroy();
      globe.current = null;
    };
  }, [visible, dark]);

  // labels that still touch after placement: the lower priority one steps back
  useEffect(() => {
    if (!visible) return;
    const id = window.setInterval(() => {
      const el = wrap.current;
      if (!el) return;
      const nodes = [...el.querySelectorAll<HTMLElement>("[data-label]")];
      const boxes = nodes.map((n) => ({
        n,
        inner: n.querySelector<HTMLElement>("[data-label-inner]"),
        r: n.getBoundingClientRect(),
        p: Number(n.dataset.priority ?? 0),
        shown: Number(getComputedStyle(n).opacity) > 0.2,
      }));
      const hide = new Set<HTMLElement>();
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          if (!a.shown || !b.shown || hide.has(a.n) || hide.has(b.n)) continue;
          const pad = 4;
          const overlap = a.r.left < b.r.right + pad && b.r.left < a.r.right + pad && a.r.top < b.r.bottom + pad && b.r.top < a.r.bottom + pad;
          if (overlap) hide.add(a.p >= b.p ? b.n : a.n);
        }
      }
      for (const b of boxes) {
        if (!b.inner) continue;
        b.inner.style.opacity = hide.has(b.n) ? "0" : "1";
        b.inner.style.pointerEvents = hide.has(b.n) ? "none" : "";
      }
    }, 140);
    return () => window.clearInterval(id);
  }, [visible]);

  const onPointerDown = (e: React.PointerEvent) => {
    const st = s.current;
    st.drag = { x: e.clientX, y: e.clientY, phi: st.phi, theta: st.theta, lastX: e.clientX, lastT: performance.now() };
    st.targetPhi = null;
    st.velocity = 0;
    setGrabbing(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const st = s.current;
    const d = st.drag;
    if (!d) return;
    const now = performance.now();
    const step = (e.clientX - d.lastX) / 220;
    const dtf = Math.max(1, (now - d.lastT) / 16.67);
    st.velocity = step / dtf;
    d.lastX = e.clientX;
    d.lastT = now;
    st.phi = d.phi + (e.clientX - d.x) / 220;
    // tilt only on the globe, a flat map stays north-up
    if (st.targetFlatten < 0.5) {
      st.targetTheta = Math.max(-0.6, Math.min(0.8, d.theta + (e.clientY - d.y) / 320));
      st.theta = st.targetTheta;
    }
  };
  const onPointerUp = () => {
    const st = s.current;
    if (st.drag && performance.now() - st.drag.lastT > 80) st.velocity = 0;
    st.drag = null;
    st.idleUntil = performance.now() + 2500;
    setGrabbing(false);
  };

  return (
    <div ref={wrap} className={`${/\b(absolute|fixed)\b/.test(className ?? "") ? "" : "relative "}${className ?? ""}`}>
      <canvas
        ref={canvas}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="size-full touch-pan-y opacity-0 transition-opacity duration-1000"
        style={{ contain: "layout paint size", cursor: grabbing ? "grabbing" : "grab" }}
        aria-label="Interactive globe. Drag to turn it."
      />
      {markers
        .filter((m) => m.label)
        .map((m) => {
          const below = m.labelSide === "bottom";
          return (
            <div
              key={m.id}
              data-label={m.id}
              data-priority={m.priority ?? 0}
              className={labelClassName}
              style={
                {
                  position: "absolute",
                  positionAnchor: `--cobe-${m.id}`,
                  ...(below ? { top: "anchor(bottom)" } : { bottom: "anchor(top)" }),
                  left: "anchor(center)",
                  translate: below ? "-50% 6px" : "-50% -6px",
                  opacity: `var(--cobe-visible-${m.id}, 0)`,
                  filter: `blur(calc((1 - var(--cobe-visible-${m.id}, 0)) * 6px))`,
                  transition: "opacity .35s, filter .35s",
                  pointerEvents: labelsInteractive ? "auto" : "none",
                } as CSSProperties
              }
            >
              <div className="transition-opacity duration-300" data-label-inner>
                {m.label}
              </div>
            </div>
          );
        })}
    </div>
  );
}
