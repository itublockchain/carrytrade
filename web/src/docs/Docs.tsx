import { ArrowLeft, ArrowRight, List, MagnifyingGlass, X, GithubLogo } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";

import { useLenis } from "@/components/block/SmoothScroll";
import { EASE, Logo, ThemeToggle } from "@/components/ui";
import { cx } from "@/lib/format";

import { mdxComponents } from "./mdx";
import { GROUPS, PAGES, SEARCH, groupSlug, loaderFor, pageBySlug, pathOf, type SearchEntry } from "./registry";

/* ------------------------------------------------------------ helpers */

function useScrollToHash(ready: boolean) {
  const { hash } = useLocation();
  const lenis = useLenis();
  useEffect(() => {
    if (!ready || !hash) return;
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!el) return;
    const t = setTimeout(() => {
      if (lenis) lenis.scrollTo(el, { offset: -88 });
      else el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
    return () => clearTimeout(t);
  }, [hash, ready, lenis]);
}

const cache = new Map<string, ComponentType<{ components?: Record<string, unknown> }>>();
function pageComponent(slug: string) {
  let c = cache.get(slug);
  if (!c) {
    const loader = loaderFor(slug);
    if (!loader) return null;
    c = lazy(loader);
    cache.set(slug, c);
  }
  return c;
}

/* ------------------------------------------------------------ sidebar */

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="space-y-7 pb-10" aria-label="Documentation">
      {GROUPS.map((g) => (
        <div key={g}>
          <div className="eyebrow mb-2.5 pl-3">{g}</div>
          <ul className="relative border-l border-line">
            {PAGES.filter((p) => p.group === g).map((p) => (
              <li key={p.slug}>
                <NavLink
                  to={pathOf(p)}
                  end
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cx("relative -ml-px block py-1.5 pr-2 pl-3 text-[14px] transition-colors", isActive ? "text-fg" : "text-muted hover:text-fg")
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <motion.span
                          layoutId={onNavigate ? "docs-active-m" : "docs-active"}
                          className="absolute top-1 bottom-1 left-0 w-px bg-accent"
                          transition={{ type: "spring", bounce: 0, duration: 0.45 }}
                        />
                      )}
                      {p.title}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/* ------------------------------------------------------------ toc */

function Toc({ items }: { items: Array<{ id: string; text: string; level: number }> }) {
  const [active, setActive] = useState<string | null>(null);
  const lenis = useLenis();
  useEffect(() => {
    if (!items.length) return;
    const els = items.map((i) => document.getElementById(i.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    els.forEach((el) => io.observe(el));
    setActive(items[0]?.id ?? null);
    return () => io.disconnect();
  }, [items]);
  if (!items.length) return null;
  return (
    <div>
      <div className="eyebrow mb-3">On this page</div>
      <ul className="space-y-1 border-l border-line">
        {items.map((i) => (
          <li key={i.id}>
            <a
              href={`#${i.id}`}
              onClick={(e) => {
                const el = document.getElementById(i.id);
                if (!el) return;
                e.preventDefault();
                history.replaceState(null, "", `#${i.id}`);
                if (lenis) lenis.scrollTo(el, { offset: -88 });
                else el.scrollIntoView({ behavior: "smooth" });
              }}
              className={cx(
                "relative -ml-px block py-1 text-[13px] leading-snug transition-colors",
                i.level === 3 ? "pl-6" : "pl-3",
                active === i.id ? "text-fg" : "text-muted hover:text-fg",
              )}
            >
              {active === i.id && <motion.span layoutId="toc-active" className="absolute top-1 bottom-1 left-0 w-px bg-accent" transition={{ type: "spring", bounce: 0, duration: 0.4 }} />}
              {i.text}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------ search */

function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);

  const results = useMemo<SearchEntry[]>(() => {
    const terms = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return SEARCH.filter((e) => e.heading === null).slice(0, 8);
    return SEARCH.filter((e) => terms.every((t) => e.text.includes(t)))
      .sort((a, b) => Number(a.heading !== null) - Number(b.heading !== null))
      .slice(0, 14);
  }, [q]);

  useEffect(() => {
    if (open) {
      setQ("");
      setIndex(0);
      setTimeout(() => input.current?.focus(), 30);
    }
  }, [open]);
  useEffect(() => setIndex(0), [q]);

  const go = (e: SearchEntry | undefined) => {
    const page = e && pageBySlug.get(e.slug);
    if (!e || !page) return;
    navigate(`${pathOf(page)}${e.anchor ? `#${e.anchor}` : ""}`);
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[90] flex items-start justify-center px-4 pt-[12vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          <div className="absolute inset-0 bg-[var(--bg)]/70 backdrop-blur-sm" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-label="Search the docs"
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={{ duration: 0.3, ease: EASE }}
            className="relative w-full max-w-[560px] overflow-hidden rounded-2xl border border-line-2 bg-surface shadow-2xl"
          >
            <div className="flex items-center gap-3 border-b border-line px-4">
              <MagnifyingGlass size={18} className="text-faint" />
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setIndex((i) => Math.min(results.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter") go(results[index]);
                  else if (e.key === "Escape") onClose();
                }}
                placeholder="Search the docs"
                className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
              />
              <kbd className="num rounded-md border border-line px-1.5 py-0.5 text-[11px] text-faint">esc</kbd>
            </div>
            <ul className="max-h-[52vh] overflow-y-auto p-1.5" data-lenis-prevent>
              {results.length === 0 && <li className="px-3 py-8 text-center text-[14px] text-muted">Nothing found for "{q}".</li>}
              {results.map((r, i) => (
                <li key={`${r.slug}-${r.anchor ?? ""}`}>
                  <button
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => go(r)}
                    className={cx("flex w-full items-center justify-between gap-4 rounded-xl px-3 py-2.5 text-left", i === index ? "bg-[var(--line)]" : "")}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] text-fg">{r.heading ?? r.pageTitle}</span>
                      <span className="block truncate text-[12.5px] text-muted">{r.heading ? r.pageTitle : pageBySlug.get(r.slug)?.description}</span>
                    </span>
                    {i === index && <ArrowRight size={15} className="shrink-0 text-faint" />}
                  </button>
                </li>
              ))}
            </ul>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ------------------------------------------------------------ page */

function DocPageView({ fixed }: { fixed?: string }) {
  const params = useParams();
  const slug = fixed ?? params.slug ?? "";
  const page = pageBySlug.get(slug);
  const article = useRef<HTMLElement>(null);
  const [toc, setToc] = useState<Array<{ id: string; text: string; level: number }>>([]);
  const [ready, setReady] = useState(false);
  useScrollToHash(ready);

  useEffect(() => {
    setReady(false);
    setToc([]);
    const el = article.current;
    if (!el) return;
    const read = () => {
      const hs = [...el.querySelectorAll("h2[id], h3[id]")] as HTMLElement[];
      if (!hs.length) return false;
      setToc(hs.map((h) => ({ id: h.id, text: (h.textContent ?? "").replace(/#$/, "").trim(), level: h.tagName === "H3" ? 3 : 2 })));
      setReady(true);
      return true;
    };
    if (read()) return;
    const mo = new MutationObserver(() => read() && mo.disconnect());
    mo.observe(el, { childList: true, subtree: true });
    const t = setTimeout(() => setReady(true), 1500);
    return () => {
      mo.disconnect();
      clearTimeout(t);
    };
  }, [slug]);

  if (!page) return <Navigate to="/docs" replace />;
  // a page reached under the wrong group, or the old flat path, moves to its own path
  if (!fixed && (params.group === undefined || params.group !== groupSlug(page.group) || page.slug === "introduction")) {
    return <Navigate to={`${pathOf(page)}${window.location.hash}`} replace />;
  }
  const Content = pageComponent(slug);
  const i = PAGES.findIndex((p) => p.slug === slug);
  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];

  return (
    <div className="flex min-w-0 gap-12">
      <div className="min-w-0 flex-1">
        <motion.article
          ref={article}
          key={slug}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: EASE }}
          className="prose mx-auto max-w-[740px]"
        >
          <Suspense
            fallback={
              <div className="space-y-4">
                <span className="skeleton block h-10 w-2/3" />
                <span className="skeleton block h-4 w-full" />
                <span className="skeleton block h-4 w-5/6" />
              </div>
            }
          >
            {Content && <Content components={mdxComponents} />}
          </Suspense>

          <div className="not-prose mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
            {prev ? (
              <Link to={pathOf(prev)} className="group rounded-2xl border border-line px-4 py-3.5 transition-colors hover:border-line-2 hover:bg-surface-2">
                <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
                  <ArrowLeft size={13} className="transition-transform group-hover:-translate-x-0.5" /> Previous
                </span>
                <span className="mt-0.5 block text-[15px] text-fg">{prev.title}</span>
              </Link>
            ) : (
              <span />
            )}
            {next && (
              <Link to={pathOf(next)} className="group rounded-2xl border border-line px-4 py-3.5 text-right transition-colors hover:border-line-2 hover:bg-surface-2">
                <span className="flex items-center justify-end gap-1.5 text-[12.5px] text-muted">
                  Next <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
                </span>
                <span className="mt-0.5 block text-[15px] text-fg">{next.title}</span>
              </Link>
            )}
          </div>
        </motion.article>
      </div>
      <aside className="hidden w-[200px] shrink-0 xl:block">
        <div className="sticky top-24 max-h-[calc(100dvh-7rem)] overflow-y-auto pb-8" data-lenis-prevent>
          <Toc items={toc} />
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------ layout */

export default function Docs() {
  const [search, setSearch] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const { pathname } = useLocation();
  const rest = pathname.replace(/^\/docs\/?/, "").split("/").filter(Boolean);
  const current = rest.length === 0 ? pageBySlug.get("introduction") : pageBySlug.get(rest[rest.length - 1] ?? "");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((s) => !s);
      } else if (e.key === "/" && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    document.title = current ? `${current.title} · carrytrade docs` : "Docs · carrytrade";
  }, [current]);

  useEffect(() => {
    document.body.style.overflow = drawer ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [drawer]);

  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-4 px-4 sm:px-6">
          <Link to="/" className="flex shrink-0 items-center gap-3">
            <Logo />
          </Link>
          <span className="hidden h-5 w-px bg-[var(--line-2)] sm:block" />
          <Link to="/docs" className="hidden text-[14px] text-fg sm:block">
            Docs
          </Link>

          <button
            onClick={() => setSearch(true)}
            className="ml-auto flex h-9 items-center gap-2.5 rounded-[10px] border border-line bg-surface/60 px-3 text-[13.5px] text-muted transition-colors hover:border-line-2 hover:text-fg md:ml-8 md:w-72"
          >
            <MagnifyingGlass size={15} />
            <span className="hidden md:inline">Search</span>
            <kbd className="num ml-auto hidden rounded-md border border-line px-1.5 text-[11px] text-faint md:inline">{mac ? "⌘K" : "Ctrl K"}</kbd>
          </button>

          <nav className="ml-auto hidden items-center gap-1 md:flex">
            <Link to="/carry" className="rounded-[10px] px-3 py-2 text-[14px] text-muted transition-colors hover:text-fg">
              App
            </Link>
            <Link to="/markets" className="rounded-[10px] px-3 py-2 text-[14px] text-muted transition-colors hover:text-fg">
              Markets
            </Link>
            <a
              href="https://github.com/itublockchain/carrytrade"
              target="_blank"
              rel="noreferrer"
              aria-label="Source on GitHub"
              className="grid size-9 place-items-center rounded-[10px] text-muted transition-colors hover:bg-[var(--line)] hover:text-fg"
            >
              <GithubLogo size={17} />
            </a>
          </nav>
          <ThemeToggle />
        </div>

        {/* mobile: current page + menu */}
        <button
          onClick={() => setDrawer(true)}
          className="flex h-11 w-full items-center gap-2.5 border-t border-line px-4 text-left text-[13.5px] text-muted lg:hidden"
        >
          <List size={16} />
          <span className="text-faint">{current?.group ?? "Docs"}</span>
          <span className="text-faint">/</span>
          <span className="truncate text-fg">{current?.title ?? "Introduction"}</span>
        </button>
      </header>

      <AnimatePresence>
        {drawer && (
          <motion.div className="fixed inset-0 z-[70] lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-[var(--bg)]/70 backdrop-blur-sm" onClick={() => setDrawer(false)} />
            <motion.aside
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ duration: 0.45, ease: EASE }}
              className="absolute inset-y-0 left-0 w-[min(84vw,320px)] overflow-y-auto border-r border-line-2 bg-bg px-4 pt-4"
              data-lenis-prevent
            >
              <div className="mb-6 flex items-center justify-between">
                <Logo />
                <button onClick={() => setDrawer(false)} aria-label="Close menu" className="grid size-9 place-items-center rounded-[10px] text-muted hover:bg-[var(--line)]">
                  <X size={18} />
                </button>
              </div>
              <div className="mb-6 flex gap-2">
                <Link to="/carry" className="flex-1 rounded-xl border border-line px-3 py-2 text-center text-[14px]">
                  Open the app
                </Link>
              </div>
              <Sidebar onNavigate={() => setDrawer(false)} />
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="mx-auto flex max-w-[1400px] gap-10 px-4 sm:px-6">
        <aside className="hidden w-[232px] shrink-0 lg:block">
          <div className="sticky top-16 max-h-[calc(100dvh-4rem)] overflow-y-auto pt-10" data-lenis-prevent>
            <Sidebar />
          </div>
        </aside>
        <main className="min-w-0 flex-1 pt-8 pb-24 sm:pt-12">
          <Routes>
            <Route index element={<DocPageView fixed="introduction" />} />
            <Route path=":group/:slug" element={<DocPageView />} />
            <Route path=":slug" element={<DocPageView />} />
            <Route path="*" element={<Navigate to="/docs" replace />} />
          </Routes>
        </main>
      </div>

      <SearchPalette open={search} onClose={() => setSearch(false)} />
    </div>
  );
}
