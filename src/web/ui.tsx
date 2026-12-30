// Small pieces the pages share, built from BoardUI parts and tokens.
import type { ChipColor } from "@/components/base/badges/chip";
import { RiArchiveLine, RiBugLine, RiCheckboxBlankCircleLine, RiCheckboxCircleLine, RiEyeLine, RiFileTextLine, RiInboxLine, RiLightbulbLine, RiLoopLeftLine, RiProgress4Line, RiSparklingLine, RiToolsLine, type RemixiconComponentType } from "@remixicon/react";
import type { CardColor, CardType, Status } from "../core/model.ts";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useHref, useLinkClickHandler, useNavigate } from "react-router";
import { ButtonLink } from "@/components/base/buttons/button";
import { LinkButton, type LinkButtonAnchorProps } from "@/components/base/buttons/link-button";
import { Spinner } from "@/components/base/spinner/spinner";
import { toast } from "@/components/base/toast/toast";
import { cx } from "@/utils/cx";

type ButtonLinkProps = ComponentProps<typeof ButtonLink>;

/** A BoardUI ButtonLink that navigates inside the app. */
export function RouteButton({ to, ...props }: Omit<ButtonLinkProps, "href" | "onClick"> & { to: string }) {
  const href = useHref(to);
  const onClick = useLinkClickHandler(to);
  return <ButtonLink {...(props as ButtonLinkProps)} href={href} onClick={onClick} />;
}

/**
 * Leaving a page the way the browser's Back would: return to the page before, so the history
 * never loops (board → Swipeview → card → Swipeview → board …). Opened from a link with nothing
 * before it, the page is replaced by the fallback.
 */
export function useGoBack(fallback: string) {
  const navigate = useNavigate();
  return () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(fallback, { replace: true }));
}

/** A BoardUI LinkButton (a text link) that navigates inside the app. */
export function RouteLink({ to, ...props }: Omit<LinkButtonAnchorProps, "href" | "onClick"> & { to: string }) {
  const href = useHref(to);
  const onClick = useLinkClickHandler(to);
  return <LinkButton {...props} href={href} onClick={onClick as never} />;
}

/** A whole-page state: loading, not found, an error. */
export function PageMessage({ children, back, loading }: { children: ReactNode; back?: { to: string; label: string }; loading?: boolean }) {
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-3 p-6 text-center text-body-regular text-text-secondary">
      {loading ? <Spinner size="lg" aria-hidden /> : null}
      <p>{children}</p>
      {back ? <RouteButton variant="secondary" size="small" to={back.to}>{back.label}</RouteButton> : null}
    </main>
  );
}

/** A titled panel on the card page. */
export function Panel({ title, action, className, children }: { title: ReactNode; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cx("rounded-3xl border border-border-button-default bg-background-secondary-default p-4 sm:p-5", className)}>
      <header className="mb-3 flex min-h-8 items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-body-semibold text-text-secondary">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** The small upper-case label above a block of a panel. */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cx("text-body-2-medium text-text-secondary", className)}>{children}</h3>;
}

/** A failed request, shown as an error toast. */
export function reportProblem(failure: unknown, title = "That did not work") {
  toast.error(title, { description: failure instanceof Error ? failure.message : String(failure) });
}

const TYPING = "input, textarea, select, [contenteditable], [role=listbox], [role=menu], [role=dialog], [role=alertdialog]";

/**
 * Page-wide single-key shortcuts. They listen in the capture phase, so a focused control (the sort
 * picker's type-to-select, say) cannot swallow them; typing in a field or using an open menu or
 * dialog is left alone. The handler returns true when it used the key.
 */
export function useShortcuts(handler: (event: KeyboardEvent) => boolean | void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if ((event.target as HTMLElement | null)?.closest?.(TYPING)) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      if (latest.current(event) === true) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** Semantic BoardUI chip colors and swatch dot classes for each fixed card color. */
export const CARD_COLOR_CHIP: Record<CardColor, ChipColor> = {
  red: "rose",
  orange: "orange",
  yellow: "yellow",
  green: "lime",
  blue: "blue",
  purple: "purple",
};

export const CARD_COLOR_DOT: Record<CardColor, string> = {
  red: "bg-status-rose-text",
  orange: "bg-status-orange-text",
  yellow: "bg-status-yellow-text",
  green: "bg-status-lime-text",
  blue: "bg-status-blue-text",
  purple: "bg-status-purple-text",
};

/** Quiet icon per card type, shown without accent color on tiles and card headers. */
export const CARD_TYPE_ICONS: Record<CardType, RemixiconComponentType> = {
  feature: RiSparklingLine,
  bug: RiBugLine,
  refactor: RiLoopLeftLine,
  chore: RiToolsLine,
  docs: RiFileTextLine,
  idea: RiLightbulbLine,
};

/** One icon per column, everywhere a status shows: where a card is, at a glance. */
export const STATUS_ICONS: Record<Status, RemixiconComponentType> = {
  backlog: RiInboxLine,
  todo: RiCheckboxBlankCircleLine,
  "in-progress": RiProgress4Line,
  review: RiEyeLine,
  done: RiCheckboxCircleLine,
  archived: RiArchiveLine,
};
