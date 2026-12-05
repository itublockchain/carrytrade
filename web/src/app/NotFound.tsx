import { motion } from "motion/react";

import { Button, EASE } from "@/components/ui";

export default function NotFound() {
  return (
    <div className="grid min-h-[60vh] place-items-center py-16 text-center">
      <div>
        <svg viewBox="0 0 320 120" className="mx-auto mb-8 w-full max-w-[320px]" aria-hidden>
          <line x1="0" y1="100" x2="320" y2="100" stroke="var(--line-2)" />
          <motion.path
            d="M0,60 C40,58 60,50 90,52 S150,40 180,44 S220,46 236,48 L244,118"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2"
            strokeLinecap="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 1.8, ease: EASE }}
          />
          <motion.circle cx="244" cy="118" r="4" fill="var(--neg)" initial={{ opacity: 0, scale: 0 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 1.7, duration: 0.4 }} />
        </svg>
        <h1 className="title mb-3 text-[34px]">This pair is not listed.</h1>
        <p className="mx-auto mb-8 max-w-sm text-[15px] text-muted">The page you asked for has no market, no rate and no liquidity. The ones that do are a click away.</p>
        <div className="flex justify-center gap-2">
          <Button to="/carry">Build a carry trade</Button>
          <Button to="/" variant="outline">
            Home
          </Button>
        </div>
      </div>
    </div>
  );
}
