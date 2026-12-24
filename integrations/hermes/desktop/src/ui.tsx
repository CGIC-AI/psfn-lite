/**
 * The Garden's shared pieces: loading a read, running a write, page refresh
 * and profile scope, and PSFN Framework Garden visual primitives. Styling uses
 * a scoped `.psfn-garden` stylesheet mounted into `document.head` so hover,
 * focus, dark-mode adaptation, and warm botanical tokens work cleanly inside
 * Hermes Desktop.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { errorText, type Garden, type Rest, type RestOptions } from './api.ts';
import { readThemeMode, useGardenStyles, writeThemeMode, type ThemeMode } from './theme.ts';

export const SCREENS = [
  { key: 'overview', path: '/garden', title: 'Overview', gardenName: 'The Trunk', subtitle: 'Companion posture, heartbeat, concerns, and recent turns.' },
  { key: 'memories', path: '/garden-memories', title: 'Memories', gardenName: 'The Roots', subtitle: 'Stored memories, redactions, and deletion proposals.' },
  { key: 'persona', path: '/garden-persona', title: 'Persona & prompts', gardenName: 'The Seeds & Soil', subtitle: 'Identity card, prompt layers, values, and north star.' },
  { key: 'people', path: '/garden-people', title: 'People', gardenName: 'The Visitors', subtitle: 'Contacts, biographical claims, and relationship proposals.' },
  { key: 'sessions', path: '/garden-sessions', title: 'Sessions', gardenName: 'The Branches', subtitle: 'Conversation spaces, recorded turns, and tool provenance.' },
  { key: 'inner-life', path: '/garden-inner-life', title: 'Inner life', gardenName: 'The Rhythms', subtitle: 'Free time, introspection consent, reflections, concerns, and schedules.' },
  { key: 'automata', path: '/garden-automata', title: 'Automata', gardenName: 'Durable Workers', subtitle: 'Automata Bus health, coverage, runs, findings, and lessons.' },
  { key: 'settings', path: '/garden-settings', title: 'Settings', gardenName: 'The Climate', subtitle: 'Model posture, capability tier, and owner scheduler configuration.' },
] as const;
export type ScreenKey = (typeof SCREENS)[number]['key'];

const RefreshEpoch = createContext(0);

export type BadgeTone = 'ok' | 'warn' | 'danger' | 'info' | 'muted';

export function Badge({ tone = 'muted', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`g-badge g-badge--${tone}`}>{children}</span>;
}

export function statusTone(status: string | undefined): BadgeTone {
  if (status === undefined) return 'muted';
  const s = status.toLowerCase();
  if (s === 'healthy' || s === 'completed' || s === 'succeeded' || s === 'ok' || s === 'verified' || s === 'ready' || s === 'fresh' || s === 'on' || s === 'enabled' || s === 'current') return 'ok';
  if (s === 'failed' || s === 'degraded' || s === 'denied' || s === 'rejected' || s === 'unavailable' || s === 'error' || s === 'blocked') return 'danger';
  if (s === 'running' || s === 'active' || s === 'pending' || s === 'stale' || s === 'building' || s === 'unverified' || s === 'silenced' || s === 'hosted' || s === 'paused') return 'warn';
  if (s === 'in-core' || s === 'queued' || s === 'emotional' || s === 'relational') return 'info';
  return 'muted';
}

export function memoryTypeTone(type: string | undefined): BadgeTone {
  if (type === undefined) return 'muted';
  const t = type.toLowerCase();
  if (t === 'episodic' || t === 'semantic') return 'ok';
  if (t === 'emotional' || t === 'relational') return 'info';
  if (t === 'boundary') return 'danger';
  if (t === 'reflection') return 'warn';
  return 'muted';
}

export function StatGrid({ items }: { items: readonly (readonly [string, ReactNode, BadgeTone?])[] }) {
  return (
    <div className="g-metric-grid">
      {items.map(([label, value, tone]) => (
        <div key={label} className="g-metric">
          <div className="g-metric-label">{label}</div>
          <div className={tone === undefined ? 'g-metric-value' : 'g-metric-value g-metric-value--badge'}>
            {tone === undefined ? value : <Badge tone={tone}>{value}</Badge>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="g-toolbar">{children}</div>;
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={active ? 'g-chip g-chip--active' : 'g-chip'}
    >
      {children}
    </button>
  );
}

export interface Loaded<T> {
  readonly data: T | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly reload: () => void;
}

/** One read; `path` null loads nothing. Reloads automatically on page Refresh or profile scope change. */
export function useLoad<T>(rest: Rest, path: string | null, scopeKey?: string): Loaded<T> {
  const refreshEpoch = useContext(RefreshEpoch);
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: path !== null });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (path === null) return undefined;
    let current = true;
    setState((previous) => ({ ...previous, loading: true }));
    void rest<T>(path).then(
      (data) => {
        if (current) setState({ data, error: null, loading: false });
      },
      (error: unknown) => {
        if (current) setState({ data: null, error: errorText(error), loading: false });
      },
    );
    return () => {
      current = false;
    };
  }, [rest, path, generation, refreshEpoch, scopeKey]);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);
  return { ...state, reload };
}

export interface Write {
  readonly busy: boolean;
  readonly error: string | null;
  readonly run: <T>(path: string, options: RestOptions, then?: (answer: T) => void) => void;
}

/** A write: one at a time, its failure shown where it was asked for. */
export function useWrite(rest: Rest): Write {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(<T,>(path: string, options: RestOptions, then?: (answer: T) => void) => {
    setBusy(true);
    setError(null);
    void rest<T>(path, options).then(
      (answer) => {
        setBusy(false);
        then?.(answer);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(errorText(failure));
      },
    );
  }, [rest]);
  return { busy, error, run };
}

function GardenGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20V9" />
      <path d="M12 13C12 9 8.5 6 4.5 6C4.5 10.5 7.5 13.5 12 13Z" />
      <path d="M12 11C12 7 15.5 4 19.5 4C19.5 8.5 16.5 11.5 12 11Z" />
      <path d="M8 20H16" />
    </svg>
  );
}

function RefreshGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

const NEXT_THEME: Readonly<Record<ThemeMode, ThemeMode>> = {
  auto: 'light',
  light: 'dark',
  dark: 'auto',
};

const THEME_LABEL: Readonly<Record<ThemeMode, string>> = {
  auto: 'Theme: Auto',
  light: 'Theme: Parchment',
  dark: 'Theme: Dusk',
};

export function Page({ garden, screen, children }: { garden: Garden; screen: ScreenKey; children: ReactNode }) {
  useGardenStyles();
  const meta = SCREENS.find((s) => s.key === screen) ?? SCREENS[0];
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readThemeMode());

  const cycleTheme = () => {
    const next = NEXT_THEME[themeMode];
    setThemeMode(next);
    writeThemeMode(next);
  };

  return (
    <RefreshEpoch.Provider value={refreshEpoch}>
      <div className="psfn-garden g-page" data-garden-screen={screen} data-garden-mode={themeMode}>
        <header className="g-header">
          <div className="g-header-inner">
            <div className="g-header-top">
              <div className="g-brand-row">
                <div className="g-emblem" aria-hidden="true">
                  <GardenGlyph />
                  <span className="g-emblem-dot" />
                </div>
                <div className="g-title-group">
                  <div className="g-kicker">Garden · {meta.gardenName}</div>
                  <h1 className="g-page-title">{meta.title}</h1>
                  <p className="g-page-subtitle">{meta.subtitle}</p>
                </div>
              </div>
              <div className="g-header-actions">
                {garden.profile !== undefined && garden.profile !== null && garden.profile !== '' && (
                  <Badge tone="info">profile: {garden.profile}</Badge>
                )}
                <button type="button" className="g-btn" title="Switch Garden theme between host auto, sunlit Parchment, and Dusk conservatory" onClick={cycleTheme}>
                  {THEME_LABEL[themeMode]}
                </button>
                <button type="button" className="g-btn" onClick={() => setRefreshEpoch((n) => n + 1)}>
                  <RefreshGlyph />
                  Refresh
                </button>
              </div>
            </div>
            <div className="g-filigree" />
            <nav aria-label="Garden" className="g-nav">
              {SCREENS.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  aria-current={s.key === screen ? 'page' : undefined}
                  onClick={() => garden.navigate(s.path)}
                  className="g-nav-btn"
                >
                  {s.title}
                </button>
              ))}
            </nav>
          </div>
        </header>
        <main className="g-body">
          {children}
        </main>
      </div>
    </RefreshEpoch.Provider>
  );
}

export function Section({
  title,
  kicker,
  description,
  right,
  children,
}: {
  title: string;
  kicker?: string;
  description?: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="g-section">
      <div className="g-section-header">
        <div>
          {kicker !== undefined && <div className="g-kicker">{kicker}</div>}
          <h2 className="g-section-title">{title}</h2>
          {description !== undefined && <p className="g-section-desc">{description}</p>}
        </div>
        {right !== undefined && <div>{right}</div>}
      </div>
      {children}
    </section>
  );
}

export function Card({
  children,
  label,
  accent,
  selected = false,
  interactive = false,
}: {
  children: ReactNode;
  label?: string;
  accent?: BadgeTone;
  selected?: boolean;
  interactive?: boolean;
}) {
  const classes = ['g-card'];
  if (selected) classes.push('g-card--selected');
  else if (accent !== undefined) classes.push(`g-card--${accent}`);
  if (interactive) classes.push('g-card--interactive');
  return <div className={classes.join(' ')} aria-label={label}>{children}</div>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <span className="g-muted">{children}</span>;
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className="g-mono">{children}</span>;
}

export function Failure({ error }: { error: string | null }) {
  if (error === null) return null;
  const looksUnbound = error.startsWith('404 ') || error.includes('404 not a Garden route');
  return (
    <>
      <p role="alert" className="g-alert">{error}</p>
      {looksUnbound && (
        <div className="g-hint">
          This agent profile does not expose PSFN Lite Garden routes. Switch to a companion profile backed by PSFN Lite in Hermes Desktop.
        </div>
      )}
    </>
  );
}

/** The read's state: loading, its error, or the screen. */
export function Show<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  if (loaded.error !== null) return <Failure error={loaded.error} />;
  if (loaded.data === null) {
    return (
      <div className="g-loading">
        <span className="g-loading-dot" aria-hidden="true" />
        <span>Loading…</span>
      </div>
    );
  }
  return <>{children(loaded.data)}</>;
}

export function Empty({ what }: { what: string }) {
  return <div className="g-empty">No {what}.</div>;
}

/** Rows of label and value. */
export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="g-facts">
      {rows.map(([label, value]) => (
        <div key={label} className="g-fact-row">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RestartNeeded() {
  return (
    <p role="status" className="g-notice">
      <strong>Restart Lite to apply the saved settings.</strong> The running companion still uses the settings it started with.
    </p>
  );
}

export function when(epochMs: number | undefined | null): string {
  return epochMs === undefined || epochMs === null ? '—' : new Date(epochMs).toLocaleString();
}

export function whenIso(iso: string | undefined | null): string {
  if (iso === undefined || iso === null || iso === '') return '—';
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : new Date(parsed).toLocaleString();
}

export function duration(startMs: number | undefined, endMs: number | undefined): string {
  if (startMs === undefined || endMs === undefined || endMs < startMs) return '—';
  const ms = endMs - startMs;
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${minutes}m ${rem}s`;
}

export function intervalLabel(ms: number | undefined): string {
  if (ms === undefined || ms <= 0) return '—';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = ms / 60_000;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} hr` : `${hours.toFixed(1)} hr`;
}

export function clip(text: string, limit = 240): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
