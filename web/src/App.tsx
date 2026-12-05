import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { useLenis } from "./components/block/SmoothScroll";
import { AppShell } from "./components/Shell";
import { EASE } from "./components/ui";
import { Landing } from "./landing/Landing";

const Markets = lazy(() => import("./app/Markets"));
const MarketDetail = lazy(() => import("./app/MarketDetail"));
const Carry = lazy(() => import("./app/Carry"));
const Positions = lazy(() => import("./app/Positions"));
const Lend = lazy(() => import("./app/Lend"));
const IndexPage = lazy(() => import("./app/IndexPage"));
const Bridge = lazy(() => import("./app/Bridge"));
const Demo = lazy(() => import("./app/Demo"));
const Docs = lazy(() => import("./docs/Docs"));
const NotFound = lazy(() => import("./app/NotFound"));

function ScrollTop() {
  const { pathname } = useLocation();
  const lenis = useLenis();
  useEffect(() => {
    if (lenis) lenis.scrollTo(0, { immediate: true });
    else window.scrollTo(0, 0);
  }, [pathname, lenis]);
  return null;
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>
      {children}
    </motion.div>
  );
}

function Loading() {
  return (
    <div className="grid min-h-[50vh] place-items-center">
      <span className="skeleton h-1 w-24" />
    </div>
  );
}

export function App() {
  const location = useLocation();
  const appKey = location.pathname.split("/")[1] ?? "";
  return (
    <div className="grain">
      <ScrollTop />
      <Routes location={location}>
        <Route path="/" element={<Landing />} />
        <Route
          path="/docs/*"
          element={
            <Suspense fallback={<Loading />}>
              <Docs />
            </Suspense>
          }
        />
        <Route element={<AppShell />}>
          <Route
            path="*"
            element={
              <Suspense fallback={<Loading />}>
                <AnimatePresence mode="wait">
                  <Page key={appKey}>
                    <Routes location={location}>
                      <Route path="/markets" element={<Markets />} />
                      <Route path="/markets/:id" element={<MarketDetail />} />
                      <Route path="/carry" element={<Carry />} />
                      <Route path="/positions" element={<Positions />} />
                      <Route path="/lend" element={<Lend />} />
                      <Route path="/index" element={<IndexPage />} />
                      <Route path="/bridge" element={<Bridge />} />
                      <Route path="/demo" element={<Demo />} />
                      <Route path="/app" element={<Navigate to="/carry" replace />} />
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </Page>
                </AnimatePresence>
              </Suspense>
            }
          />
        </Route>
      </Routes>
    </div>
  );
}
