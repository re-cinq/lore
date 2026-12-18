# Feature Specification: Web UI Theming (Lore, Elegant, Retro, and Classic families)

| Field    | Value                                         |
|----------|-----------------------------------------------|
| Feature  | Web UI Theming                                |
| Branch   | improve-web-ui                                |
| Status   | In Progress                                   |
| Created  | 2026-05-29                                    |
| Owner    | Platform Engineering                          |
| Target   | 2-3 days                                       |

Web UI Theming replaces the web-ui's hardcoded dark-only styling with a token-driven system offering two theme families, Elegant and Retro, each with light and dark variants, OS auto-switching, its own font, and its own icon set.

## Problem Statement

The `web-ui` had no theming. `globals.css` was a single dark-only stylesheet
with 8 CSS custom properties; the rest of its color and size values — and
~267 inline `style={{}}` blocks across pages — were hardcoded hex. There was
no light mode, no way to switch looks, and "icons" were bare unicode/emoji
glyphs (`✓ ⚠ ✗ ✏️ 🔧`). The look could not be changed without editing dozens
of files, and nothing followed the OS light/dark preference.

## Solution

A token-driven theming system with **four theme families**, each with
**light + dark variants and OS auto-switching**, its own font, and its own
icon set ([token parity per family @50468da3](apps/web-ui/src/app/theme-tokens.test.ts#L82), [icon set per family @e7513595](apps/web-ui/src/components/Icon.test.tsx#L55)). The current dark-only look is
replaced ([now light + dark per family @50468da3](apps/web-ui/src/app/theme-tokens.test.ts#L82)).

- **Lore** (the default, added 2026-10-20) — Lore v2, the re:cinq brand, from the
  Claude Design project "Lore v2". `IBM Plex Sans` + `JetBrains Mono` (Plex
  stands in for the brand's licensed Neue Montreal, which this public repo
  cannot ship), full-pill controls, 20px cards, `{group}` mono nav captions and
  the re:cinq headline gradient on the page title. Palette: navy `#010967` +
  electric blue `#0014eb` on white and lavender (`#f7f8ff`/`#e6e8fd`); dark is
  deep navy `#03072e`. The sidebar carries the braced ore-cart mark (Lore Logo
  4b) beside "lore / by re:cinq". Icons: **Lucide**. Its component layer is
  `web-ui/src/app/lore.css`, scoped to the family the way `chicago.css` is.
- **Elegant** — Figma-like. `Inter` font, rounded corners, soft shadows, and a
  subtle frosted-glass feel (translucent + `backdrop-filter` blur) on elevated
  surfaces. Palette modeled on apple.com/mac (light `#f5f5f7`/`#1d1d1f`/`#0071e3`,
  dark `#000`/`#f5f5f7`/`#2997ff`). Icons: **Lucide**. ([validated by `Icon.test.tsx@812a55d1`](apps/web-ui/src/components/Icon.test.tsx#L31))
- **Retro** — Tokyo Night terminal (redesigned post-ship; originally an amber
  CRT). `GohuFont` bitmap body text + `IBM Plex Mono` headings/code, sharp
  corners, soft blue-grey text (`#c0caf5`) on `#1a1b26`, blue accent
  (`#7aa2f7`), accent-glow shadows; the light scheme is Tokyo Night Day.
  Icons: **Pixelarticons**. ([validated by `Icon.test.tsx@e7513595`](apps/web-ui/src/components/Icon.test.tsx#L55), [validated by renders the pixelarticons glyph for the retro family: %s @812a55d1](apps/web-ui/src/components/Icon.test.tsx#L43))

### Architecture

```
<html data-theme-family="lore|elegant|retro|chicago" data-color-scheme="light|dark">
   ↑ set before first paint by an inline <script> (no FOUC)
   ↑ kept in sync by ThemeProvider (React context)

theme.css   → :root = every token of the default theme (elegant, light);
              the dark scheme and lore/retro/chicago override only what differs
globals.css → consumes tokens only; re-lint/prefer-design-tokens (error)
              rejects raw color/spacing/type/radius/shadow/z-index values
Icon.tsx    → renders Lucide (elegant) or Pixelarticons (retro) by family
```

Two independent axes, persisted separately in `localStorage`
(`lore-theme-family`, `lore-color-scheme`) ([family persists @330ffa55](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L211), [scheme persists @a3dd94d5](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L229)). The `auto` scheme resolves to
light/dark via `prefers-color-scheme` and updates live on OS change ([live flip to dark @927ac1f5](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L264), [and back to light @98831615](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L289)). The
resolved scheme is what reaches the DOM, so CSS never matches `auto`, and an explicit `light`/`dark` scheme overrides the
OS preference ([auto resolves to dark @a0cba346](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L167), [and to light @637065e8](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L181), [explicit scheme overrides OS @bf5b56c6](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L195)).

### What Changed

**New — `web-ui/src/lib/theme/`**
- `types.ts`, `theme-core.ts` — pure, unit-tested: `resolveColorScheme()`
  (an explicit `light`/`dark` pref wins over the system flag, `auto` follows
  it), `parseFamily()` / `parseSchemePref()` (pass valid values through, fall
  back to the default on garbage or `null`), storage-key + default constants. ([light pref wins @0b5117ed](apps/web-ui/src/lib/theme/theme-core.test.ts#L12), [dark pref wins @3ad46213](apps/web-ui/src/lib/theme/theme-core.test.ts#L17), [auto follows system @3601c2ae](apps/web-ui/src/lib/theme/theme-core.test.ts#L22), [parseFamily passthrough @c64b91e3](apps/web-ui/src/lib/theme/theme-core.test.ts#L29), [parseFamily fallback @7b4047db](apps/web-ui/src/lib/theme/theme-core.test.ts#L35), [parseSchemePref passthrough @d8985a9c](apps/web-ui/src/lib/theme/theme-core.test.ts#L42), [parseSchemePref fallback @7b4047db](apps/web-ui/src/lib/theme/theme-core.test.ts#L48))
- `theme-core.test.ts` — resolver/parser cases + icon-map key-parity test ([validated by `theme-core.test.ts@15d9777f`](apps/web-ui/src/lib/theme/theme-core.test.ts#L55)).
- `fonts.ts` — Inter + IBM Plex Mono (`next/font/google`) and self-hosted
  GohuFont (`next/font/local`) as CSS variables.
- `theme-script.ts` — `THEME_SCRIPT` blocking IIFE (FOUC prevention; also seeds
  `window.__loreFamily` so client icon render matches first paint). ([validated by `ThemeProvider.test.tsx@bc601237`](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L84))
- `ThemeProvider.tsx` — context + `useTheme()`; reflects state→DOM; subscribes
  to the media query only while `auto`, tearing the listener down on unmount and
  when leaving `auto`, and re-subscribing on return to `auto`. ([subscribes while auto @927ac1f5](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L264), [not otherwise @ebc3a163](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L249), [unsubscribes on unmount @3cc102e4](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L310), [re-subscribes on return to auto @dc759183](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L332))

On mount the provider seeds the family from `window.__loreFamily`, falling back
to the `data-theme-family` attribute and then to the default `lore`, and
seeds the scheme from `localStorage`, defaulting to `auto` when the stored value
is missing or unrecognized; it then writes both data attributes plus the
`window.__loreFamily` global to the DOM. ([family from attribute @aa7bda4a](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L98), [family default lore @3de03f8b](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L111), [scheme from localStorage @b46c316f](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L123), [scheme default auto @5f0f4081](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L136), [writes attributes + global @853e9d89](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L151))

`useTheme()` throws a descriptive error when called outside a `ThemeProvider`. ([validated by `ThemeProvider.test.tsx@b1657a07`](apps/web-ui/src/lib/theme/ThemeProvider.test.tsx#L358))

**New — `web-ui/src/app/theme.css`** — the token source of truth: one default
theme plus overrides, with a `prefers-reduced-transparency` and `@supports`
fallback dropping glass to opaque.

- `:root` declares every token once, as the default theme (Elegant, light): fonts, the type scale, radii, glass, colors (`--bg*`, `--border*`, `--text*`, `--accent*`, status `--success/warning/danger/info` + `-bg`, `--shadow*`, `--glass-bg/border`, `--color-scheme`) and the design scales below; every other block overrides only tokens `:root` declares. ([overrides stay inside the defaults @c92ff03b](apps/web-ui/src/app/theme-tokens.test.ts#L72))
- The overrides are the default dark scheme (`[data-color-scheme="dark"]`), the Lore, Retro and Classic family blocks and their light/dark palettes; each overriding palette defines the categorical chart palette per scheme, where the default defines it once. ([chart palette in defaults and per scheme @909cca42](apps/web-ui/src/app/theme-tokens.test.ts#L94))

**New — `web-ui/src/components/`** — `icon-map.ts` (semantic `IconName` →
per-family Iconify name, offline via `@iconify-json/*`), `Icon.tsx`,
`ThemeSwitcher.tsx` (+ module CSS): a Family text toggle listing Lore first and a Light/Auto/Dark
toggle (square and icon-only, drawn as labelled cards in the Lore family), accessible radio groups ([both toggles @7c47de19](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L31), [accessible radios @dda6d206](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L63), [Lore first @a4365143](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L45)). Mounted on `/settings` only.

**Edited** — `layout.tsx` (fonts on `<html>`, inline script, provider, import
`theme.css` before `globals.css`); `globals.css` fully tokenized (color, radius,
fonts, a new type scale, `.glass`, `.status-pill`); status-color maps + emoji
glyphs migrated to tokens + `<Icon>` in `PRStatusCard`, `PRStatusBadge`,
`Timeline`, `EnrollmentSection`, `AppShell`; every remaining hardcoded color and
font-size across ~20 pages and the two CSS modules (`HelpPopover`, `ReadmeBox`)
swapped to tokens.

The `ThemeSwitcher` maps each appearance option to its icon (sun / monitor / moon),
marks the active family label and the active appearance label as selected, and
calls `setFamily` / `setScheme` when one of the inactive radios is chosen. ([validated by `ThemeSwitcher.test.tsx@3f680897`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L55), [`ThemeSwitcher.test.tsx@a6e05f08`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L77), [`ThemeSwitcher.test.tsx@3bc10c2a`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L90), [`ThemeSwitcher.test.tsx@3a3ef346`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L105), [`ThemeSwitcher.test.tsx@7f26bdb1`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L116), [`ThemeSwitcher.test.tsx@1c244622`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L125), [`ThemeSwitcher.test.tsx@9841c685`](apps/web-ui/src/components/ThemeSwitcher.test.tsx#L136))

The shared `Alert` atom (`web-ui/src/components/Alert.tsx`) is the one way a
page shows a passive informational note — a bootstrap-style alert box drawn from
the status tokens, announced politely as a `role="status"` region rather than an
interruptive `role="alert"` (that stays FormError's job).

- It defaults to the `info` variant. ([validated by @07514c2e](apps/web-ui/src/components/Alert.test.tsx#L11))
- It offers a muted `secondary` variant for ambient notes. ([validated by @cff5b617](apps/web-ui/src/components/Alert.test.tsx#L20))
- An `action` renders in the alert's region after its message, in an element of its own and never inside the sentence, so a page's next step is a button rather than a link in mid-text. ([validated by @79f3bffe](apps/web-ui/src/components/Alert.test.tsx#L28))
- An alert keeps a standard bottom margin, so whatever follows it never touches it; the last child of its container keeps none.
- An empty list is the shared `EmptyState` (`web-ui/src/components/EmptyState.tsx`), not an `Alert`: an alert is a note about the page, an empty state says a list holds nothing. ([validated by @22e4140b](apps/web-ui/src/app/repos/[owner]/[repo]/RepoOverviewView.test.tsx#L201), [validated by @85cd2751](apps/web-ui/src/app/repos/[owner]/[repo]/events/EventsView.test.tsx#L54), [validated by @3cc7c086](apps/web-ui/src/app/repos/[owner]/[repo]/assembled/AssembledContextView.test.tsx#L175), [validated by @3899fb94](apps/web-ui/src/app/repos/[owner]/[repo]/context/RepoContextView.test.tsx#L93), [validated by @4d4e785d](apps/web-ui/src/app/repos/[owner]/[repo]/lines/LineListView.test.tsx#L34))

The `CollapsibleCard` atom (`specs/7-feature-planning` documents its folding
behaviour) is also the card chrome other views extract into — the run page's
node detail renders through it rather than its own bespoke card.

- Its header args are string data, never markup: plain-text `labels` render as muted tags beside the title. ([validated by @6442e45d](apps/web-ui/src/components/CollapsibleCard.test.tsx#L59))
- Empty `labels` entries are dropped inside the card, so callers pass optional values unfiltered. ([validated by @e7a80d1d](apps/web-ui/src/components/CollapsibleCard.test.tsx#L71))
- A `status` of `{ label, tone }` renders as the shared toned pill in the header. ([validated by @9e258f09](apps/web-ui/src/components/CollapsibleCard.test.tsx#L82))
- An `actions` node renders at the summary row's far end, so a card-scoped control (the run page's retry button) lives in the header beside the status pill; the action must preventDefault on click, or activating it also toggles the fold. ([validated by @792f86eb](apps/web-ui/src/components/CollapsibleCard.test.tsx#L95))
- `onToggle` reports the fold state on every toggle, so lazy panels (pod logs, the full transcript) fetch on first open through the shared card instead of a bespoke `<details>`. ([validated by @7b64ccf5](apps/web-ui/src/components/CollapsibleCard.test.tsx#L110))
- A card given `emptyState` and no content renders the note as plain body text, so every empty card says it the same way. ([validated by @7e1a9c55](apps/web-ui/src/components/CollapsibleCard.test.tsx#L129))
- When content is present the `emptyState` note stays hidden. ([validated by @123262d6](apps/web-ui/src/components/CollapsibleCard.test.tsx#L137))

The `StatusPill` atom (`web-ui/src/components/StatusPill.tsx`) is the one
tone→color map for outcome pills — six tones drawn from the status tokens,
shared by the card header and the run page's attempt rows.

- It styles its label by the given tone, `ok` through `err`. ([validated by @38f99e12](apps/web-ui/src/components/StatusPill.test.tsx#L7), [validated by @d931da3c](apps/web-ui/src/components/StatusPill.test.tsx#L16))

The `Icon` component defaults its width and height to 16 when no size is given
(using the provided size for both otherwise), appends a custom `className`
alongside the iconify base classes (and none when omitted), exposes an
`aria-label` when one is passed (marking the glyph aria-hidden and label-less
otherwise), and applies the -0.125em baseline alignment only when `inline` is
set. ([validated by `Icon.test.tsx@ca5c7419`](apps/web-ui/src/components/Icon.test.tsx#L78), [`Icon.test.tsx@fd53667b`](apps/web-ui/src/components/Icon.test.tsx#L85), [`Icon.test.tsx@58ada139`](apps/web-ui/src/components/Icon.test.tsx#L96), [`Icon.test.tsx@6cd975ed`](apps/web-ui/src/components/Icon.test.tsx#L105), [`Icon.test.tsx@c1360d7a`](apps/web-ui/src/components/Icon.test.tsx#L116), [`Icon.test.tsx@74828fd9`](apps/web-ui/src/components/Icon.test.tsx#L125), [`Icon.test.tsx@81be7d66`](apps/web-ui/src/components/Icon.test.tsx#L135), [`Icon.test.tsx@ee184551`](apps/web-ui/src/components/Icon.test.tsx#L143))

### Type Scale

`--fs-xs … --fs-xl` defined per family ([micro-label size per family @dba16c9c](apps/web-ui/src/app/theme-tokens.test.ts#L119)). Retro pins every body size to 14px
because GohuFont is a bitmap crisp only at its native 14px grid; Elegant is
xs 12 / base 16 / xl 25 ([retro pins body sizes to 14px @5fff6e13](apps/web-ui/src/app/theme-tokens.test.ts#L110)). No font-size literal remains in `src/`.

### Design Scales

Beside the type scale, `:root` declares Bootstrap-style scales that every
stylesheet reaches through `var()`, because `re-lint/prefer-design-tokens` runs at
`error` on every web-ui CSS/SCSS file: spacing `--space-1…8` (2/4/8/12/16/24/32/48px),
weights `--fw-normal/medium/semibold/bold`, line heights `--lh-1/sm/base/lg`, and
stacking layers `--z-raised/dropdown/sticky/backdrop/offcanvas/popover` ([scales in the defaults @eb9094cf](apps/web-ui/src/app/theme-tokens.test.ts#L124)).
Classic overrides them to match the Win98 look: dense dialogs tighten the spacers
with its compact type, and Tahoma's regular/bold pair makes every emphasized weight
bold ([compact Classic scale @469c277e](apps/web-ui/src/app/theme-tokens.test.ts#L151)).

## Out of Scope

- Per-user server-side theme persistence (preference is device-local localStorage).
- A CRT scanline overlay (built then removed — hurt readability).

## Verification

- `npm test` — 30 tests pass (theme-core resolver/parsers + icon-map key parity). ([validated by `theme-core.test.ts@15d9777f`](apps/web-ui/src/lib/theme/theme-core.test.ts#L55))
- `npx tsc --noEmit` — clean. `npm run build` — succeeds; `/_not-found`
  prerenders static; `next/font` + Iconify offline registration compile.
- Regression greps return zero: no hex/`rgb()`/named-color literals and no
  `font-size` px in `*.tsx`/`*.module.css` outside `theme.css`/`globals.css`;
  no emoji glyphs remain.
- Manual matrix: all {elegant,retro} × {light,dark,auto} — no FOUC on reload,
  live OS dark-mode flip while `auto`, family switch changes font + corners +
  icon set, glass on elegant only.

## Amendments

- **2026-07-14 — drift fix + chart tokens.** Pages added after ship (the
  repo-centric nav and feature-planning UI, PR #798 era) reintroduced ~60
  hardcoded colors, ~20 px font sizes, phantom tokens whose fallbacks always
  won (`--warn-fg`, `--ok-fg`, `--color-*`, `--mono`), and three status
  glyphs (`✓ ✗ ⚠`). All re-tokenized / migrated to `<Icon>`. New
  `--chart-*` token group (spec-graph node types + neutral) — defined once at
  family level for Elegant, per scheme for Retro (Tokyo Night vs Day ANSI
  hues). `SpecGraphD3` resolves tokens to literals per render for canvas and
  `d3.interpolateRgb` (which cannot consume `var()`); SVG keeps raw `var()`
  references. The lifecycle palette in `feature-status.ts` now returns token
  strings. ([chart tokens per family @909cca42](apps/web-ui/src/app/theme-tokens.test.ts#L94), [canvas literal resolution @e497ace8](apps/web-ui/src/lib/theme-token-resolve.test.ts#L23))
- **2026-08-05 — Classic (Chicago) family.** Added a third theme family,
  `chicago` — a Windows-98 look (per [98.css](https://jdan.github.io/98.css/)):
  silver `#c0c0c0` beveled surfaces, navy `#000080` title bars, Tahoma / MS Sans
  Serif type, square corners, and no drop shadows (the raised/sunken 3D edge is
  the depth). It rides the existing family/scheme machinery unchanged —
  registered across the same four enumeration sites as the other families (the
  `types.ts` union, `parseFamily`, the FOUC allow-list in `theme-script.ts`, and
  the `ThemeSwitcher` `FAMILIES` picker, labelled "Classic"), with matching
  light/dark token parity, a per-scheme chart palette (as Retro), and icon-map
  key parity, all covered by the existing `theme-tokens` / `theme-core` contract
  tests now extended to the third family. Tokens live in three
  `[data-theme-family='chicago']` blocks in `theme.css` (family shape + bevel
  formulas, then per-scheme colors); the `dark` scheme is Win98's "High Contrast
  Black" so the light/dark toggle stays meaningful for an inherently light OS
  look. The 3D bevel — which a flat `--border` color cannot express — is a set of
  bevel-primitive tokens (`--button-highlight/face/shadow`, `--window-frame`)
  plus `--border-raised-*` / `--border-sunken-*` box-shadow formulas, applied to
  the high-traffic components (buttons, fields, cards, sidebar, tabs, focus) in a
  new `web-ui/src/app/chicago.css` — the one sanctioned exception to globals.css's
  token-only rule, scoped under `[data-theme-family='chicago']` and imported
  after `globals.css` so it stays inert for the other families. Icons reuse the
  Pixelarticons set, whose blocky glyphs read as period-correct chrome next to
  the beveled controls. ([validated by `Icon.test.tsx@812a55d1`](apps/web-ui/src/components/Icon.test.tsx#L64))
