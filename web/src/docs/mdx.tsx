// Components the docs pages use. Headings get ids from their text so the table of
// contents and the search can link to them; callouts are quiet cards, not pills.
import { ArrowRight, Info, Warning as WarningIcon, Lightbulb } from "@phosphor-icons/react";
import { Children, isValidElement, type ReactNode } from "react";
import { Link } from "react-router-dom";

export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return Children.toArray(node).map(textOf).join("");
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function Heading({ level, children }: { level: 2 | 3; children?: ReactNode }) {
  const id = slugify(textOf(children));
  const Tag = level === 2 ? "h2" : "h3";
  return (
    <Tag id={id} className="group relative">
      <a href={`#${id}`} className="!text-inherit no-underline">
        {children}
        <span aria-hidden className="ml-2 text-faint opacity-0 transition-opacity group-hover:opacity-100">
          #
        </span>
      </a>
    </Tag>
  );
}

const TONES = {
  note: { icon: Info, color: "var(--accent)", title: "Note" },
  warning: { icon: WarningIcon, color: "var(--warn)", title: "Warning" },
  tip: { icon: Lightbulb, color: "var(--pos)", title: "Tip" },
} as const;

function Callout({ tone, title, children }: { tone: keyof typeof TONES; title?: string; children?: ReactNode }) {
  const t = TONES[tone];
  const Icon = t.icon;
  return (
    <div className="not-prose my-6 flex gap-3.5 rounded-2xl border border-line bg-surface-2 px-4 py-3.5 text-[14.5px] leading-relaxed">
      <Icon size={18} weight="regular" className="mt-[3px] shrink-0" style={{ color: t.color }} />
      <div className="min-w-0 text-muted [&_p]:!m-0 [&_p+p]:!mt-2 [&_strong]:font-medium [&_strong]:text-fg [&_code]:rounded-md [&_code]:border [&_code]:border-line [&_code]:bg-bg [&_code]:px-1.5 [&_code]:font-mono [&_code]:text-[0.86em] [&_code]:text-fg">
        <div className="mb-0.5 font-medium text-fg">{title ?? t.title}</div>
        {children}
      </div>
    </div>
  );
}

export const Note = (p: { title?: string; children?: ReactNode }) => <Callout tone="note" {...p} />;
export const Warning = (p: { title?: string; children?: ReactNode }) => <Callout tone="warning" {...p} />;
export const Tip = (p: { title?: string; children?: ReactNode }) => <Callout tone="tip" {...p} />;

/** A formula set apart from the text, in mono. */
export function Formula({ children, caption }: { children?: ReactNode; caption?: string }) {
  return (
    <figure className="not-prose my-6 rounded-2xl border border-line bg-surface-2 px-5 py-4">
      <div className="num overflow-x-auto text-[14px] leading-7 whitespace-pre text-fg">{children}</div>
      {caption && <figcaption className="mt-2 text-[12.5px] text-faint">{caption}</figcaption>}
    </figure>
  );
}

export function Cards({ children }: { children?: ReactNode }) {
  return <div className="not-prose my-6 grid gap-3 sm:grid-cols-2">{children}</div>;
}

export function Card({ to, title, children }: { to: string; title: string; children?: ReactNode }) {
  return (
    <Link
      to={to}
      className="group flex flex-col rounded-2xl border border-line bg-surface px-4 py-3.5 transition-colors hover:border-line-2 hover:bg-surface-2"
    >
      <span className="flex items-center justify-between text-[15px] font-medium text-fg">
        {title}
        <ArrowRight size={15} className="text-faint transition-transform duration-300 group-hover:translate-x-0.5 group-hover:text-fg" />
      </span>
      {children && <span className="mt-1 text-[13.5px] leading-relaxed text-muted">{children}</span>}
    </Link>
  );
}

/** Numbered steps: an ordered list with a hairline rail. */
export function Steps({ children }: { children?: ReactNode }) {
  return <div className="not-prose my-6 border-l border-line-2 pl-6 [counter-reset:step]">{children}</div>;
}

export function Step({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="relative pb-6 last:pb-0 [counter-increment:step]">
      <span className="num absolute top-0 -left-[37px] grid size-[25px] place-items-center rounded-full border border-line-2 bg-bg text-[11.5px] text-muted before:content-[counter(step)]" />
      <div className="text-[15px] font-medium text-fg">{title}</div>
      <div className="mt-1 text-[14.5px] leading-relaxed text-muted [&_p]:!m-0 [&_p+p]:!mt-2 [&_code]:rounded-md [&_code]:border [&_code]:border-line [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:font-mono [&_code]:text-[0.86em] [&_code]:text-fg [&_pre]:mt-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-line [&_pre]:bg-surface-2 [&_pre]:p-3.5 [&_pre]:text-[12.5px] [&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0">
        {children}
      </div>
    </div>
  );
}

function A({ href = "", children }: { href?: string; children?: ReactNode }) {
  if (href.startsWith("/")) return <Link to={href}>{children}</Link>;
  if (href.startsWith("#")) return <a href={href}>{children}</a>;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export const mdxComponents = {
  h2: (p: { children?: ReactNode }) => <Heading level={2} {...p} />,
  h3: (p: { children?: ReactNode }) => <Heading level={3} {...p} />,
  a: A,
  Note,
  Warning,
  Tip,
  Formula,
  Cards,
  Card,
  Steps,
  Step,
};
