// The docs pages, in reading order. Each slug is a file in ./pages.
import type { ComponentType } from "react";

import { HEADINGS } from "./searchIndex";

export interface DocPage {
  slug: string;
  title: string;
  description: string;
  group: string;
}

export function groupSlug(group: string): string {
  return group.toLowerCase().replace(/\s+/g, "-");
}

/** Every page lives at /docs/<group-slug>/<page-slug>. */
export function pathOf(page: { slug: string; group: string }): string {
  if (page.slug === "introduction") return "/docs";
  return `/docs/${groupSlug(page.group)}/${page.slug}`;
}

export const GROUPS = ["Getting started", "Concepts", "Protocol", "Developers", "Roadmap"] as const;

export const PAGES: DocPage[] = [
  { group: "Getting started", slug: "introduction", title: "Introduction", description: "What carrytrade is and what it is not." },
  { group: "Getting started", slug: "quickstart", title: "Quickstart", description: "Add the network, get test USDC and open a first position." },
  { group: "Getting started", slug: "how-carry-works", title: "How a carry trade works", description: "Earn one currency's rate, pay another's, and what the exchange rate does to it." },

  { group: "Concepts", slug: "rate-tokens", title: "Rate tokens", description: "Tokens that earn a currency's interest rate, priced as NAV times FX." },
  { group: "Concepts", slug: "funding-currencies", title: "Funding currencies", description: "Dollar, yen and euro: the side you borrow." },
  { group: "Concepts", slug: "carry-math", title: "Net carry, break-even, liquidation", description: "The three numbers shown before you sign, with formulas." },
  { group: "Concepts", slug: "health-and-liquidation", title: "Health factor and liquidation", description: "How far a position is from liquidation, and what happens there." },
  { group: "Concepts", slug: "interest-rates", title: "Interest rate model", description: "Borrow rates set by utilization on a kinked curve." },
  { group: "Concepts", slug: "prices", title: "Prices and weekend mode", description: "Two feeds per token, staleness limits and the off-hours haircut." },
  { group: "Concepts", slug: "isolation", title: "Isolated markets and losses", description: "Why a loss stays in its market, and who pays in which order." },

  { group: "Protocol", slug: "architecture", title: "Architecture", description: "The components of the system and which of them are live." },
  { group: "Protocol", slug: "contracts", title: "Contracts and addresses", description: "Every deployed contract on the Carrywall L1." },
  { group: "Protocol", slug: "parameters", title: "Parameters", description: "Risk parameters per currency, per market and per feed." },
  { group: "Protocol", slug: "security", title: "Security and risks", description: "What is protected, how, and the limits that remain." },

  { group: "Developers", slug: "api", title: "API reference", description: "Every endpoint of api.carrytrade.fi." },
  { group: "Developers", slug: "packages", title: "Math and ABI packages", description: "Using @carrywall/math and @carrywall/abi in your own code." },
  { group: "Developers", slug: "open-from-code", title: "Opening a position from code", description: "Price packet, operator approval, simulation, gas headroom." },

  { group: "Roadmap", slug: "roadmap", title: "Roadmap", description: "Phases from validation to synthetic rate tokens." },
  { group: "Roadmap", slug: "carry-index", title: "Carry Index", description: "One token that holds a basket of high-rate currencies." },
  { group: "Roadmap", slug: "glossary", title: "Glossary", description: "Every term in one sentence." },
];

export const pageBySlug = new Map(PAGES.map((p) => [p.slug, p]));

const loaders = import.meta.glob<{ default: ComponentType<{ components?: Record<string, unknown> }> }>("./pages/*.mdx");

export function loaderFor(slug: string) {
  return loaders[`./pages/${slug}.mdx`];
}


export interface SearchEntry {
  slug: string;
  pageTitle: string;
  heading: string | null;
  anchor: string | null;
  text: string;
}

function slug(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

export const SEARCH: SearchEntry[] = PAGES.flatMap((p) => {
  const entries: SearchEntry[] = [{ slug: p.slug, pageTitle: p.title, heading: null, anchor: null, text: `${p.title} ${p.description}`.toLowerCase() }];
  for (const heading of HEADINGS[p.slug] ?? []) {
    entries.push({ slug: p.slug, pageTitle: p.title, heading, anchor: slug(heading), text: `${heading} ${p.title}`.toLowerCase() });
  }
  return entries;
});
