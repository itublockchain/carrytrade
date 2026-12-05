// Adapted from ObsidianUI smooth-scroll (MIT, obsidianui.dev). Lenis only when the
// visitor has not asked for reduced motion; touch scrolling stays native.
import type Lenis from "lenis";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const LenisContext = createContext<Lenis | null>(null);
export const useLenis = () => useContext(LenisContext);

export function SmoothScroll({ children }: { children: ReactNode }) {
  const [lenis, setLenis] = useState<Lenis | null>(null);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let disposed = false;
    let instance: Lenis | null = null;
    let frame: number | null = null;

    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      instance?.destroy();
      instance = null;
      setLenis(null);
    };

    const start = async () => {
      stop();
      if (disposed || preference.matches) return;
      const LenisClass = (await import("lenis")).default;
      if (disposed || preference.matches) return;
      instance = new LenisClass({
        duration: 1.2,
        easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
      });
      setLenis(instance);
      const raf = (time: number) => {
        if (disposed || !instance) return;
        instance.raf(time);
        frame = requestAnimationFrame(raf);
      };
      frame = requestAnimationFrame(raf);
    };

    void start();
    preference.addEventListener("change", start);
    return () => {
      disposed = true;
      preference.removeEventListener("change", start);
      stop();
    };
  }, []);

  return <LenisContext.Provider value={lenis}>{children}</LenisContext.Provider>;
}
