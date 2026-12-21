# Skilltome Design Kit — Liquid Glass Gallery

Canonical design document for **Skilltome**. All screens in `apps/web` compose strictly from `tokens.css` and `kit.css`; screens never invent raw visual values.

## Direction

**Everyday Minimalist Liquid Glass Gallery** (approved specimen: `../../design/marketplace-mockup.html`).

- **Audience:** Everyday AI users, not terminal developers. Calm, gallery-grade restraint with vast breathing room, translucent refractive surfaces, and sculptural geometric objects floating directly on open light stages (never boxed cards inside cards).
- **Supported viewport floor:** `320px` mobile through `1440px+` desktop.
- **No developer noise on storefront surfaces:** No terminal syntax, raw risk scores, JSON blocks, or loud SaaS accent CTAs on gallery tiles. Technical details live strictly behind quiet verification marks and optional collapsed disclosures.

## Palette & Theme Architecture (100% OKLCH)

Two complete themes, rendered server-side via `<html data-theme="light|dark">` with system-preference fallback (`@media (prefers-color-scheme: dark)` under `:root:not([data-theme])`) kept in exact 1:1 token parity by unit tests:

1. **Light Studio Alabaster (default):** Whisper-soft silver-mist canvas (`oklch(0.955 0.004 250)`) with subtle architectural pearlescent ambient light blooms and translucent frosted glass plinths (`oklch(1 0 0 / 0.58)`).
2. **Frosted Obsidian (dark):** Deep satin charcoal canvas (`oklch(0.105 0.006 260)`) with soft cool ambient blooms and smoked refractive glass plinths (`oklch(0.98 0 0 / 0.06)`).

### Color Roles

- **Action (`--fm-action-bg` / `--fm-action-ink`):** Monochrome architectural contrast (deep ink in light mode, luminous white in dark mode) — keeps the gallery serene and lets sculptural artifacts carry subtle color.
- **State (`--fm-safe`, `--fm-warn`, `--fm-danger`):** Reserved strictly for verification and status indicators paired with distinct icons and text (never color alone, never bolded differently across states).
- **Contrast floors (enforced by automated OKLCH → sRGB tests):**
  - Primary ink vs canvas: `>= 7.0:1`
  - Secondary & muted ink vs glass surfaces: `>= 4.5:1`
  - Primary action ink vs action background: `>= 7.0:1`
  - Verification/safe indicator vs glass surface: `>= 4.5:1`

## Typography

- **One primary sans family (`--fm-font-sans`):** `Inter` / `SF Pro Display` / system sans stack with clean weight contrast (`400`, `450`, `500`, `600`).
- **Optional monospace (`--fm-font-mono`):** Used strictly inside collapsed developer CLI disclosures — never on everyday storefront labels or cards.
- **Scale:** Fixed rem steps (`--fm-text-xs` through `--fm-text-display`) with explicit line-height tokens and `text-wrap: balance` on headings.

## Radii & Controls (Documented Departure)

- **Gallery pills (`--fm-radius-pill`):** Public storefront actions (`Get`, `Added`, `Add to Claude`, category switchers, search bar) use tactile liquid-glass pills matching the approved luxury consumer gallery specimen.
- **Surfaces (`--fm-radius-panel`, `--fm-radius-plinth`, `--fm-radius-shell`):** Large, soft architectural radii (`16px`, `22px`, `24px`) for frosted glass plinths and detail sheets.
- **Controls (`--fm-radius-control`):** `8px` reserved for structured form inputs or developer disclosure code blocks.

## Button & Action Roles

- **Primary pill (`.fm-btn-primary`):** Monochrome high-contrast pill for the single primary action on a sheet (`Add to Claude`). At most one per group.
- **Glass pill (`.fm-btn-glass`):** Translucent refractive pill for secondary actions and tile triggers (`Get`, `My Kit`, theme toggle).
- **Icon-only glass pill (`.fm-btn-icon`):** Circular icon control with required `aria-label` (never visible text inside).

## Motion & Accessibility

- **Curves:** Exponential ease-out (`--fm-ease-out: cubic-bezier(0.22, 1, 0.36, 1)`); button `:active` feedback scales subtly (`0.96`).
- **Reduced motion:** All transitions and transforms collapse cleanly under `@media (prefers-reduced-motion: reduce)`.
- **Focus:** Single root `:focus-visible` outline (`2px solid var(--fm-focus-ring)`), never removed.
