This repo is BoardChief itself, and plans its own work on the BoardChief board `boardchief`.
Agents use the `boardchief_*` tools; their instructions come with the tools. `plugin/` runs on its own on
other computers: Node built-ins only, and nothing imported from outside it but types.

- Read a card (`boardchief_get_card`) before working on it, and move it to In Progress when you start.
- Keep the card true while you work: Status, Next step, and a decision recorded the moment it is made.
- When the work is done, hand it over with `boardchief_ask_owner` (what is new, steps to check,
  questions). The owner answers on the card or in Swipeview; only the owner marks a card done.

Code, docs and commits in English. Node 26 runs the TypeScript directly (type stripping: no enums,
no parameter properties, `.ts` imports). Checks: `npm test`, `npm run check`, `npm run build`.
Deploy: `deploy/vps/deploy.sh <ssh-host>`. The words the product uses: docs/CONTEXT.md.

<!-- boardui:rules:start -->
UI work: build with BoardUI (below), and run the `unslop` skill (Claude Code) over a screen
before calling it finished.

# BoardUI design rules

This project uses BoardUI (React + Tailwind CSS v4, source-owned components under `src/web/components/`). These rules always apply when writing UI code. The boardui skill is on demand; these rules are not optional context.

## Components first

- Before hand-building any UI element, check for an installed BoardUI component under `src/web/components/base/` and `src/web/components/application/`, and prefer it.
- No hand-built lookalikes and no decorative wrappers (bordered boxes, tinted pills, custom scrollbars) where a component fits: toggles are Switch, single choices RadioGroup / RadioCard, segmented actions ButtonGroup, collapsibles Accordion, separators Divider, waits Spinner. Custom markup stays only where no component exists (the board's card tiles, the swipe card).
- Missing a component? Install it (`npx boardui@latest add <name> --dir src/web`) instead of writing a lookalike.
- Import through the `@/` alias, e.g. `import { Button } from "@/components/base/buttons/button"`.

## Color: semantic tokens only

- Never use raw palette classes (`text-gray-500`, `bg-white`, `border-neutral-200`) or hex/oklch literals. Every color rides a BoardUI semantic token, which also makes dark mode automatic.
- Text: `text-text-primary`, `text-text-secondary`, `text-text-tertiary`, `text-text-placeholder`, errors `text-text-error-primary`.
- Surfaces: `bg-background-primary-default`, `bg-background-secondary-default` / `-hover`, `bg-background-tertiary-default`, page ground `bg-background-full`.
- Borders: `border-border-button-default` / `-hover`, hairlines `border-separator-border`, tables `border-border-table`, errors `border-border-error-default`.
- Icons: `text-foreground-icon-primary` through `text-foreground-icon-quaternary`.
- Charts: the `chart-1` … `chart-5` tokens (plus `-active` variants). CTAs and selection states: the `accent-50` … `accent-950` ramp.
- Dark mode flips tokens via the `.dark` class on `<html>`. Do not write `dark:` overrides with raw colors; if a token pair looks wrong in dark mode, pick a different token, not a literal.

## Typography: composite utilities only

- Use BoardUI's composite type utilities: `text-title-1-medium`, `text-title-2-medium`, `text-title-3-semibold`, `text-headline-medium`, `text-body-medium`, `text-body-regular`, `text-body-2-*`, `text-caption-1-semibold`, and friends. Each sets size, weight, line-height, and letter-spacing together.
- Never rebuild type by stacking `text-sm font-medium leading-5`; if a style seems missing, look in `src/web/styles/typography.css` before inventing one.

## Spacing and shape

- Stay on Tailwind's spacing scale (`gap-2`, `p-4`, `mt-6`); prefer flex/grid `gap` over per-child margins. Arbitrary values (`p-[13px]`) only when matching an existing BoardUI component exactly.
- Cards and panels: `rounded-3xl` with `border-border-button-default`. Inputs and menu rows: `rounded-md` to `rounded-xl`. Pills: `rounded-full`.

## Mechanics

- Direction: wrap the app (or a mixed-language region) in `DirectionProvider` from `@/components/foundations/direction/direction`, with an explicit BCP 47 `locale` (`ar`, `he`, `en-US`, `zh-CN`). Set matching `lang` and `dir` on `<html>` for full-app RTL. CSS `dir` alone does not configure React Aria keyboard navigation or portal placement. Use `useDirection()` for custom interactions and put its value on custom portal roots.
- Use logical styles: `ms`/`me`, `ps`/`pe`, `start`/`end`, `text-start`/`text-end`, `border-s`/`border-e`, `rounded-s`/`rounded-e`, and inline logical CSS properties. Mirror navigation/disclosure glyphs and horizontal drawer motion in RTL. Preserve physical coordinates for measured geometry, charts, canvas, and decorative art. Keep code, OTP digits, email addresses and URLs in explicit LTR regions; isolate mixed text with `<bdi>` or `dir="auto"`. Translating labels and formatting application data is separate from layout direction. See https://www.boardui.com/rtl.

- Internal vertical scroll regions must soften the top edge with a progressive blur and surface fade once scrolled, rather than sharply clipping content. Keep headers outside the scroll region. Use a stationary, `pointer-events-none`, `aria-hidden` overlay in a relative wrapper: a 24px masked 1px backdrop blur, a 16px masked 4px backdrop blur, and a gradient from the enclosing semantic surface token to transparent. Ramp each layer's opacity from 0 to 1 over the first 24px of scrolling; keep it invisible at scrollTop 0. Apply opacity to the individual layers, never the overlay parent (a translucent parent creates a backdrop root and can break blur at normal browser zoom). Verify top/reset, overflow, light/dark mode, and 100% zoom; preserve keyboard scrolling and do not blur the whole content area. The `scroll-fade` registry item ships this recipe as `ScrollFade` + `useScrollFade` (`@/components/foundations/scroll-fade/scroll-fade`); reuse it rather than rebuilding the layers.

- Merge classes with `cx()` from `@/utils/cx` (tailwind-merge aware of BoardUI's composite text styles). No string concatenation, no plain `clsx`.
- Icons come from `@remixicon/react`, passed as component references (`leadingIcon={RiAddLine}`), not rendered elements.
- Form components build on `react-aria-components`; extend the installed BoardUI form components rather than raw `<input>`/`<select>`.
- Focus states: `outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring`.

When unsure about a token, a component's API, or working example code, read the `boardui` skill (`.claude/skills/boardui`, also `.agents/skills/boardui`); add components with `npx boardui@latest add <name> --dir src/web`.
<!-- boardui:rules:end -->
