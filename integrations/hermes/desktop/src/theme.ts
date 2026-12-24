/**
 * PSFN Framework "Garden" design language stylesheet, scoped strictly under
 * `.psfn-garden` so the light Garden inside Hermes Desktop shares the same
 * warm botanical conservatory palette, serif/sans/mono typography, hairline
 * metric strips, 4px semantic left-accent cards, and gold underline tabs
 * without affecting host chrome.
 *
 * Light mode matches the canonical Garden theme pack verbatim (`bark`,
 * `shadow`, `gold`, `moss`, `petal`, `wilt`); dark mode adapts the exact same
 * botanical hues onto a warm espresso-bark conservatory palette whenever
 * Hermes Desktop runs in dark mode, with an optional user override.
 */
import { useEffect } from 'react';

const STYLE_ELEMENT_ID = 'psfn-garden-styles';

export type ThemeMode = 'auto' | 'light' | 'dark';

const STORAGE_KEY = 'psfn_lite.garden.themeMode';

export function readThemeMode(): ThemeMode {
  if (typeof globalThis.localStorage === 'undefined') return 'auto';
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    return raw === 'light' || raw === 'dark' || raw === 'auto' ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

export function writeThemeMode(mode: ThemeMode): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage unavailability in sandboxed environments.
  }
}

const GARDEN_CSS = `
.psfn-garden {
  --g-bark-50: #ffffff;
  --g-bark-100: #faf8f3;
  --g-bark-200: #f4f1e8;
  --g-bark-300: #e6e0d2;
  --g-bark-400: #cec6b6;

  --g-shadow-400: #978e80;
  --g-shadow-500: #897f70;
  --g-shadow-600: #7a7162;
  --g-shadow-700: #5d564b;
  --g-shadow-800: #3d3931;
  --g-shadow-900: #26231e;

  --g-gold-50: #fbf5e4;
  --g-gold-100: #f5e9c8;
  --g-gold-200: #ead799;
  --g-gold-300: #dfc372;
  --g-gold-400: #cfaa47;
  --g-gold-500: #c29a2b;
  --g-gold-600: #9e7b1d;
  --g-gold-700: #7f6117;
  --g-gold-800: #604812;

  --g-moss-50: #eef5ee;
  --g-moss-100: #dceadc;
  --g-moss-200: #bad5bc;
  --g-moss-300: #8eb590;
  --g-moss-400: #669267;
  --g-moss-500: #4f7a52;
  --g-moss-600: #416845;
  --g-moss-700: #3a5c3c;
  --g-moss-800: #304b32;

  --g-petal-50: #f6edf3;
  --g-petal-100: #eedce8;
  --g-petal-200: #ddbbd0;
  --g-petal-300: #c58eae;
  --g-petal-400: #a9678d;
  --g-petal-500: #8a4f72;
  --g-petal-600: #76415f;
  --g-petal-700: #63364f;

  --g-wilt-50: #fbede9;
  --g-wilt-100: #f6dcd4;
  --g-wilt-200: #edbaab;
  --g-wilt-300: #da8974;
  --g-wilt-400: #c66850;
  --g-wilt-500: #b4523a;
  --g-wilt-600: #98412d;
  --g-wilt-700: #7e3526;
  --g-wilt-800: #662b20;

  --g-canvas: var(--g-bark-100);
  --g-surface: var(--g-bark-50);
  --g-sunken: var(--g-bark-200);
  --g-line: var(--g-bark-300);
  --g-ink: var(--g-shadow-900);
  --g-muted: var(--g-shadow-600);
  --g-primary-ink: #ffffff;

  --g-font-serif: 'Fraunces', 'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', Georgia, serif;
  --g-font-sans: 'Inter', var(--dt-font-sans, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
  --g-font-mono: 'IBM Plex Mono', var(--dt-font-mono, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace);

  --g-radius-card: 12px;
  --g-radius-control: 10px;
  --g-shadow-card: 0 1px 2px rgb(38 35 30 / 0.04), 0 1px 12px rgb(38 35 30 / 0.03);
  --g-shadow-raised: 0 8px 24px rgb(38 35 30 / 0.08), 0 2px 6px rgb(38 35 30 / 0.05);

  color-scheme: light;
  background: var(--g-canvas);
  color: var(--g-ink);
  font-family: var(--g-font-sans);
  font-size: 14px;
  line-height: 1.5;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}

:root.dark .psfn-garden[data-garden-mode="auto"],
:root[data-hermes-mode="dark"] .psfn-garden[data-garden-mode="auto"],
.psfn-garden[data-garden-mode="dark"] {
  --g-bark-50: #1e1b17;
  --g-bark-100: #151310;
  --g-bark-200: #26221c;
  --g-bark-300: #3a332a;
  --g-bark-400: #554b3d;

  --g-shadow-400: #786f60;
  --g-shadow-500: #938978;
  --g-shadow-600: #aea392;
  --g-shadow-700: #cfc6b6;
  --g-shadow-800: #e7e0d3;
  --g-shadow-900: #f4efe4;

  --g-gold-50: #282113;
  --g-gold-100: #352b18;
  --g-gold-200: #4c3d20;
  --g-gold-300: #765f2a;
  --g-gold-400: #b89438;
  --g-gold-500: #d1a942;
  --g-gold-600: #b68e28;
  --g-gold-700: #e7c86f;
  --g-gold-800: #f3dc98;

  --g-moss-50: #162318;
  --g-moss-100: #1d3020;
  --g-moss-200: #2b452f;
  --g-moss-300: #47724d;
  --g-moss-400: #68996e;
  --g-moss-500: #78ad7e;
  --g-moss-600: #4f7f54;
  --g-moss-700: #9ed0a3;
  --g-moss-800: #c6e9c9;

  --g-petal-50: #261821;
  --g-petal-100: #34202d;
  --g-petal-200: #4e2f44;
  --g-petal-300: #754767;
  --g-petal-400: #ad6d92;
  --g-petal-500: #c584aa;
  --g-petal-600: #8e5275;
  --g-petal-700: #e2aecb;

  --g-wilt-50: #2b1813;
  --g-wilt-100: #3b2019;
  --g-wilt-200: #572f25;
  --g-wilt-300: #874737;
  --g-wilt-400: #c66850;
  --g-wilt-500: #db7960;
  --g-wilt-600: #b4523a;
  --g-wilt-700: #eea390;
  --g-wilt-800: #f8cbbd;

  --g-primary-ink: #17140e;
  --g-shadow-card: 0 1px 2px rgb(0 0 0 / 0.34), 0 1px 12px rgb(0 0 0 / 0.22);
  --g-shadow-raised: 0 8px 24px rgb(0 0 0 / 0.44), 0 2px 6px rgb(0 0 0 / 0.28);

  color-scheme: dark;
}

.psfn-garden *,
.psfn-garden *::before,
.psfn-garden *::after {
  box-sizing: border-box;
}

.psfn-garden ::selection {
  background: var(--g-gold-100);
  color: var(--g-ink);
}

.psfn-garden::-webkit-scrollbar,
.psfn-garden *::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.psfn-garden::-webkit-scrollbar-track,
.psfn-garden *::-webkit-scrollbar-track {
  background: transparent;
}

.psfn-garden::-webkit-scrollbar-thumb,
.psfn-garden *::-webkit-scrollbar-thumb {
  background: var(--g-bark-400);
  border-radius: 999px;
}

/* Page shell */
.psfn-garden.g-page {
  height: 100%;
  overflow: auto;
  display: flex;
  flex-direction: column;
}

.psfn-garden.g-pane {
  height: 100%;
  overflow: auto;
  padding: 14px 14px 20px;
}

.psfn-garden.g-inline-card {
  background: transparent;
  margin: 4px 0;
}

/* Sticky frosted Garden header */
.psfn-garden .g-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background: color-mix(in srgb, var(--g-canvas) 93%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--g-line);
}

.psfn-garden .g-header-inner {
  max-width: 1180px;
  margin: 0 auto;
  padding: 14px 22px 0;
}

.psfn-garden .g-header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
}

.psfn-garden .g-brand-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.psfn-garden .g-emblem {
  position: relative;
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: 11px;
  border: 1px solid var(--g-gold-300);
  background: var(--g-gold-50);
  color: var(--g-gold-700);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--g-shadow-card);
}

.psfn-garden .g-emblem-dot {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--g-moss-500);
  border: 2px solid var(--g-canvas);
}

.psfn-garden .g-title-group {
  min-width: 0;
}

.psfn-garden .g-kicker {
  font-family: var(--g-font-sans);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--g-muted);
  margin: 0 0 2px;
}

.psfn-garden .g-page-title {
  font-family: var(--g-font-serif);
  font-size: clamp(1.375rem, 1.2rem + 0.55vw, 1.75rem);
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.015em;
  color: var(--g-ink);
  margin: 0;
  text-wrap: balance;
}

.psfn-garden .g-page-subtitle {
  margin: 3px 0 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--g-muted);
  max-width: 70ch;
}

.psfn-garden .g-header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.psfn-garden .g-filigree {
  height: 1px;
  margin-top: 12px;
  background: linear-gradient(to right, var(--g-gold-300), var(--g-line) 55%, transparent);
}

/* GardenTabBar (underline navigation) */
.psfn-garden .g-nav {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  gap: 2px;
  margin: 2px -4px -1px;
  padding: 0 4px;
  scrollbar-width: none;
}

.psfn-garden .g-nav::-webkit-scrollbar {
  display: none;
}

.psfn-garden .g-nav-btn {
  position: relative;
  flex: 0 0 auto;
  appearance: none;
  border: none;
  background: transparent;
  color: var(--g-muted);
  font-family: var(--g-font-sans);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
  padding: 10px 11px 11px;
  cursor: pointer;
  white-space: nowrap;
  border-radius: 8px 8px 0 0;
  transition: color 140ms ease, background-color 140ms ease;
}

.psfn-garden .g-nav-btn:hover {
  color: var(--g-ink);
  background: color-mix(in srgb, var(--g-gold-50) 65%, transparent);
}

.psfn-garden .g-nav-btn[aria-current="page"] {
  color: var(--g-ink);
  font-weight: 600;
}

.psfn-garden .g-nav-btn[aria-current="page"]::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 0;
  height: 2px;
  border-radius: 999px;
  background: var(--g-gold-500);
}

.psfn-garden .g-nav-btn:focus-visible {
  outline: 2px solid var(--g-gold-600);
  outline-offset: -2px;
}

/* Main content well */
.psfn-garden .g-body {
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
  padding: 18px 22px 36px;
}

/* Sections */
.psfn-garden .g-section {
  margin: 22px 0 0;
}

.psfn-garden .g-section:first-child {
  margin-top: 0;
}

.psfn-garden .g-section-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px 12px;
  padding-bottom: 9px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--g-line);
}

.psfn-garden .g-section-title {
  font-family: var(--g-font-serif);
  font-size: 1.075rem;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--g-ink);
  margin: 0;
}

.psfn-garden .g-section-desc {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--g-muted);
}

/* Cards */
.psfn-garden .g-card {
  background: var(--g-surface);
  border: 1px solid var(--g-line);
  border-radius: var(--g-radius-card);
  box-shadow: var(--g-shadow-card);
  padding: 13px 15px;
  margin: 8px 0;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}

.psfn-garden .g-card:focus-within {
  border-color: var(--g-gold-300);
  box-shadow: var(--g-shadow-raised);
}

.psfn-garden .g-card--ok {
  border-left: 4px solid var(--g-moss-400);
}

.psfn-garden .g-card--warn {
  border-left: 4px solid var(--g-gold-400);
}

.psfn-garden .g-card--danger {
  border-left: 4px solid var(--g-wilt-400);
}

.psfn-garden .g-card--info {
  border-left: 4px solid var(--g-petal-400);
}

.psfn-garden .g-card--muted {
  border-left: 4px solid var(--g-bark-400);
}

.psfn-garden .g-card--selected {
  background: var(--g-gold-50);
  border-color: var(--g-gold-300);
  border-left: 4px solid var(--g-gold-400);
}

@media (hover: hover) {
  .psfn-garden .g-card--interactive:hover {
    border-color: var(--g-gold-300);
    box-shadow: var(--g-shadow-raised);
  }
}

.psfn-garden .g-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.psfn-garden .g-card-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.psfn-garden .g-card-title strong {
  color: var(--g-ink);
  font-weight: 600;
}

.psfn-garden .g-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}

/* Hairline-divided Metric Strip (Garden StatGrid) */
.psfn-garden .g-metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(156px, 1fr));
  gap: 1px;
  background: var(--g-line);
  border: 1px solid var(--g-line);
  border-radius: var(--g-radius-card);
  overflow: hidden;
  box-shadow: var(--g-shadow-card);
  margin: 4px 0 14px;
}

.psfn-garden .g-metric {
  background: var(--g-surface);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.psfn-garden .g-metric-label {
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--g-muted);
}

.psfn-garden .g-metric-value {
  font-family: var(--g-font-serif);
  font-size: 1.25rem;
  font-weight: 500;
  line-height: 1.15;
  color: var(--g-ink);
  font-variant-numeric: tabular-nums;
  word-break: break-word;
}

.psfn-garden .g-metric-value--badge {
  font-family: var(--g-font-sans);
  font-size: 13px;
}

/* Multi-column layouts */
.psfn-garden .g-split {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.85fr);
  gap: 16px;
  align-items: start;
}

.psfn-garden .g-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 10px;
}

.psfn-garden .g-card-grid .g-card {
  margin: 0;
}

@media (max-width: 860px) {
  .psfn-garden .g-split {
    grid-template-columns: minmax(0, 1fr);
  }
  .psfn-garden .g-card-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .psfn-garden .g-header-inner {
    padding: 12px 14px 0;
  }
  .psfn-garden .g-body {
    padding: 14px 14px 28px;
  }
}

/* Status dot pills */
.psfn-garden .g-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 22px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--g-line);
  background: var(--g-sunken);
  color: var(--g-muted);
  font-family: var(--g-font-sans);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.01em;
  vertical-align: middle;
  margin-right: 4px;
}

.psfn-garden .g-badge::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex: 0 0 auto;
}

.psfn-garden .g-badge--ok {
  border-color: var(--g-moss-300);
  background: var(--g-moss-50);
  color: var(--g-moss-700);
}

.psfn-garden .g-badge--warn {
  border-color: var(--g-gold-300);
  background: var(--g-gold-50);
  color: var(--g-gold-700);
}

.psfn-garden .g-badge--danger {
  border-color: var(--g-wilt-300);
  background: var(--g-wilt-50);
  color: var(--g-wilt-700);
}

.psfn-garden .g-badge--info {
  border-color: var(--g-petal-200);
  background: var(--g-petal-50);
  color: var(--g-petal-700);
}

.psfn-garden .g-badge--muted {
  border-color: var(--g-line);
  background: var(--g-sunken);
  color: var(--g-muted);
}

/* Toolbar & segmented filter bar */
.psfn-garden .g-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  margin: 8px 0 12px;
  background: var(--g-surface);
  border: 1px solid var(--g-line);
  border-radius: var(--g-radius-card);
  box-shadow: var(--g-shadow-card);
}

/* Controls & buttons */
.psfn-garden .g-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 31px;
  padding: 5px 11px;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-line);
  background: var(--g-surface);
  color: var(--g-ink);
  font-family: var(--g-font-sans);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.25;
  cursor: pointer;
  box-shadow: 0 1px 2px rgb(38 35 30 / 0.03);
  transition: border-color 130ms ease, background-color 130ms ease, color 130ms ease, transform 80ms ease;
}

.psfn-garden .g-btn:hover:not(:disabled) {
  border-color: var(--g-gold-300);
  background: var(--g-gold-50);
  color: var(--g-ink);
}

.psfn-garden .g-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.psfn-garden .g-btn:focus-visible,
.psfn-garden .g-input:focus-visible,
.psfn-garden .g-select:focus-visible,
.psfn-garden .g-textarea:focus-visible,
.psfn-garden .g-chip:focus-visible {
  outline: 2px solid var(--g-gold-600);
  outline-offset: 2px;
}

.psfn-garden .g-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.psfn-garden .g-btn--primary {
  border-color: var(--g-gold-600);
  background: var(--g-gold-600);
  color: var(--g-primary-ink);
}

.psfn-garden .g-btn--primary:hover:not(:disabled) {
  border-color: var(--g-gold-500);
  background: var(--g-gold-500);
  color: var(--g-primary-ink);
}

.psfn-garden .g-btn--positive {
  border-color: var(--g-moss-300);
  background: var(--g-moss-50);
  color: var(--g-moss-700);
}

.psfn-garden .g-btn--positive:hover:not(:disabled) {
  border-color: var(--g-moss-400);
  background: var(--g-moss-100);
  color: var(--g-moss-800);
}

.psfn-garden .g-btn--danger {
  border-color: var(--g-wilt-300);
  background: var(--g-wilt-50);
  color: var(--g-wilt-700);
}

.psfn-garden .g-btn--danger:hover:not(:disabled) {
  border-color: var(--g-wilt-400);
  background: var(--g-wilt-100);
  color: var(--g-wilt-800);
}

/* Filter chips */
.psfn-garden .g-chip {
  display: inline-flex;
  align-items: center;
  min-height: 29px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--g-sunken);
  color: var(--g-muted);
  font-family: var(--g-font-sans);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  cursor: pointer;
  transition: background-color 130ms ease, border-color 130ms ease, color 130ms ease;
}

.psfn-garden .g-chip:hover {
  background: var(--g-gold-50);
  color: var(--g-ink);
}

.psfn-garden .g-chip--active {
  background: var(--g-gold-200);
  border-color: var(--g-gold-400);
  color: var(--g-ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(38 35 30 / 0.06);
}

/* Form inputs */
.psfn-garden .g-input,
.psfn-garden .g-select,
.psfn-garden .g-textarea {
  border: 1px solid var(--g-line);
  border-radius: var(--g-radius-control);
  background: var(--g-surface);
  color: var(--g-ink);
  font-family: var(--g-font-sans);
  font-size: 13px;
  line-height: 1.45;
  padding: 6px 10px;
  min-height: 31px;
  transition: border-color 130ms ease, box-shadow 130ms ease;
}

.psfn-garden .g-input::placeholder,
.psfn-garden .g-textarea::placeholder {
  color: var(--g-shadow-400);
}

.psfn-garden .g-input:focus,
.psfn-garden .g-select:focus,
.psfn-garden .g-textarea:focus {
  border-color: var(--g-gold-400);
}

.psfn-garden .g-textarea {
  width: 100%;
  resize: vertical;
}

.psfn-garden .g-textarea--mono {
  font-family: var(--g-font-mono);
  font-size: 12px;
  background: var(--g-sunken);
}

/* Text & metadata helpers */
.psfn-garden .g-muted {
  color: var(--g-muted);
  font-size: 12.5px;
}

.psfn-garden .g-mono {
  font-family: var(--g-font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  word-break: break-all;
}

.psfn-garden .g-prose {
  white-space: pre-wrap;
  color: var(--g-ink);
  line-height: 1.55;
  font-size: 13.5px;
}

.psfn-garden .g-quote {
  margin-top: 8px;
  padding: 8px 11px;
  border-radius: 8px;
  border-left: 3px solid var(--g-petal-300);
  background: var(--g-sunken);
  white-space: pre-wrap;
  font-size: 13px;
  line-height: 1.5;
  color: var(--g-shadow-800);
}

/* Definition list facts */
.psfn-garden .g-facts {
  display: grid;
  grid-template-columns: minmax(120px, max-content) minmax(0, 1fr);
  gap: 0;
  margin: 0;
}

.psfn-garden .g-fact-row {
  display: contents;
}

.psfn-garden .g-fact-row > dt,
.psfn-garden .g-fact-row > dd {
  padding: 6px 0;
  border-bottom: 1px solid var(--g-sunken);
}

.psfn-garden .g-fact-row:last-child > dt,
.psfn-garden .g-fact-row:last-child > dd {
  border-bottom: none;
  padding-bottom: 2px;
}

.psfn-garden .g-fact-row > dt {
  padding-right: 16px;
  font-size: 12px;
  font-weight: 600;
  color: var(--g-muted);
}

.psfn-garden .g-fact-row > dd {
  margin: 0;
  font-size: 13px;
  color: var(--g-ink);
  min-width: 0;
  word-break: break-word;
}

/* Clean lists */
.psfn-garden .g-list {
  list-style: none;
  margin: 0;
  padding: 0;
  background: var(--g-surface);
  border: 1px solid var(--g-line);
  border-radius: var(--g-radius-card);
  box-shadow: var(--g-shadow-card);
  overflow: hidden;
}

.psfn-garden .g-list > li {
  padding: 10px 14px;
  border-top: 1px solid var(--g-line);
  font-size: 13.5px;
}

.psfn-garden .g-list > li:first-child {
  border-top: none;
}

.psfn-garden .g-list > li:hover {
  background: var(--g-canvas);
}

.psfn-garden .g-evidence-list {
  margin: 6px 0 0;
  padding: 6px 10px 6px 24px;
  background: var(--g-sunken);
  border-radius: 8px;
  font-size: 12px;
  color: var(--g-muted);
}

.psfn-garden .g-evidence-list li {
  margin: 2px 0;
}

/* Empty, Loading, Error, Status banners */
.psfn-garden .g-empty {
  border: 1px dashed var(--g-line);
  border-radius: var(--g-radius-card);
  background: color-mix(in srgb, var(--g-surface) 72%, transparent);
  padding: 18px 16px;
  margin: 8px 0;
  text-align: center;
  color: var(--g-muted);
  font-size: 13px;
}

.psfn-garden .g-loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  margin: 8px 0;
  border: 1px dashed var(--g-line);
  border-radius: var(--g-radius-card);
  background: color-mix(in srgb, var(--g-surface) 75%, transparent);
  color: var(--g-muted);
  font-size: 13px;
}

.psfn-garden .g-loading-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--g-gold-500);
  animation: g-pulse 1.4s ease-in-out infinite;
}

@keyframes g-pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.88); }
  50% { opacity: 1; transform: scale(1); }
}

.psfn-garden .g-alert {
  margin: 10px 0;
  padding: 11px 14px;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-wilt-300);
  border-left: 4px solid var(--g-wilt-400);
  background: var(--g-wilt-50);
  color: var(--g-wilt-800);
  font-size: 13px;
  line-height: 1.45;
}

.psfn-garden .g-hint {
  margin: -4px 0 12px;
  padding: 9px 13px;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-gold-300);
  background: var(--g-gold-50);
  color: var(--g-gold-800);
  font-size: 12.5px;
  line-height: 1.45;
}

.psfn-garden .g-notice {
  margin: 10px 0 14px;
  padding: 11px 14px;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-gold-300);
  border-left: 4px solid var(--g-gold-500);
  background: var(--g-gold-50);
  color: var(--g-gold-800);
  font-size: 13px;
  line-height: 1.45;
}

.psfn-garden .g-undo-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 10px 0;
  padding: 10px 14px;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-moss-300);
  border-left: 4px solid var(--g-moss-400);
  background: var(--g-moss-50);
  color: var(--g-moss-800);
  font-size: 13px;
}

/* Diff viewer */
.psfn-garden .g-diff {
  margin: 10px 0 2px;
  padding: 10px 0;
  border-radius: var(--g-radius-control);
  border: 1px solid var(--g-line);
  background: var(--g-sunken);
  font-family: var(--g-font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre-wrap;
}

.psfn-garden .g-diff-line {
  padding: 1px 12px;
}

.psfn-garden .g-diff-line--added {
  background: var(--g-moss-50);
  color: var(--g-moss-800);
  border-left: 3px solid var(--g-moss-400);
}

.psfn-garden .g-diff-line--removed {
  background: var(--g-wilt-50);
  color: var(--g-wilt-800);
  border-left: 3px solid var(--g-wilt-400);
  text-decoration: line-through;
}

/* Emotion VAD bars */
.psfn-garden .g-meter-row {
  display: grid;
  grid-template-columns: 80px minmax(0, 1fr) 44px;
  align-items: center;
  gap: 10px;
  margin: 4px 0;
  font-size: 12px;
}

.psfn-garden .g-meter-track {
  height: 7px;
  border-radius: 999px;
  background: var(--g-sunken);
  overflow: hidden;
  border: 1px solid var(--g-line);
}

.psfn-garden .g-meter-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--g-gold-500);
}

.psfn-garden .g-meter-fill--petal {
  background: var(--g-petal-500);
}

.psfn-garden .g-meter-fill--moss {
  background: var(--g-moss-500);
}

/* Inline form stacking */
.psfn-garden .g-form-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--g-sunken);
}

.psfn-garden .g-form-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.psfn-garden .g-detail-well {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: var(--g-radius-control);
  background: var(--g-sunken);
  border: 1px solid var(--g-line);
}

@media (prefers-reduced-motion: reduce) {
  .psfn-garden .g-loading-dot {
    animation: none;
  }
  .psfn-garden .g-btn,
  .psfn-garden .g-card,
  .psfn-garden .g-nav-btn,
  .psfn-garden .g-chip {
    transition: none;
  }
}
`;

let styleMountCount = 0;

function mountGardenStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  styleMountCount += 1;
  if (document.getElementById(STYLE_ELEMENT_ID) === null) {
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = GARDEN_CSS;
    document.head.append(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    styleMountCount = Math.max(0, styleMountCount - 1);
    if (styleMountCount === 0) {
      document.getElementById(STYLE_ELEMENT_ID)?.remove();
    }
  };
}

/** Ensures the scoped Garden stylesheet is mounted for the lifetime of a Garden view. */
export function useGardenStyles(): void {
  useEffect(() => mountGardenStyles(), []);
}
