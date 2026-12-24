/**
 * The Garden's shared pieces: loading a read, running a write, page refresh
 * and profile scope, and theme-aware elements. Styles are inline and use
 * Desktop's own CSS variables: a runtime plugin's class names are not in the
 * host's compiled stylesheet.
 */
import { createContext, useCallback, useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { errorText, type Garden, type Rest, type RestOptions } from './api.ts';

export const SCREENS = [
  { key: 'overview', path: '/garden', title: 'Overview' },
  { key: 'memories', path: '/garden-memories', title: 'Memories' },
  { key: 'persona', path: '/garden-persona', title: 'Persona & prompts' },
  { key: 'people', path: '/garden-people', title: 'People' },
  { key: 'sessions', path: '/garden-sessions', title: 'Sessions' },
  { key: 'inner-life', path: '/garden-inner-life', title: 'Inner life' },
  { key: 'automata', path: '/garden-automata', title: 'Automata' },
  { key: 'settings', path: '/garden-settings', title: 'Settings' },
] as const;
export type ScreenKey = (typeof SCREENS)[number]['key'];

const RefreshEpoch = createContext(0);

const muted: CSSProperties = { color: 'var(--ui-text-tertiary, #888)' };
const box: CSSProperties = {
  border: '1px solid var(--ui-border, rgba(127,127,127,0.25))',
  background: 'var(--ui-bg-secondary, rgba(127,127,127,0.05))',
  borderRadius: 6,
  padding: '8px 10px',
  margin: '6px 0',
};
export const controlStyle: CSSProperties = {
  border: '1px solid var(--ui-border, rgba(127,127,127,0.35))',
  background: 'var(--ui-bg-tertiary, rgba(127,127,127,0.12))',
  color: 'var(--ui-text-primary, inherit)',
  borderRadius: 5,
  padding: '3px 8px',
  fontSize: '0.85rem',
};
export const inputStyle: CSSProperties = {
  ...controlStyle,
  background: 'var(--ui-bg-primary, transparent)',
};

export type BadgeTone = 'ok' | 'warn' | 'danger' | 'info' | 'muted';

const BADGE_COLORS: Readonly<Record<BadgeTone, CSSProperties>> = {
  ok: { color: '#2ea043', borderColor: 'rgba(46,160,67,0.45)', background: 'rgba(46,160,67,0.12)' },
  warn: { color: '#d29922', borderColor: 'rgba(210,153,34,0.45)', background: 'rgba(210,153,34,0.12)' },
  danger: { color: 'var(--ui-text-danger, #e5534b)', borderColor: 'rgba(229,83,75,0.45)', background: 'rgba(229,83,75,0.12)' },
  info: { color: '#58a6ff', borderColor: 'rgba(88,166,255,0.45)', background: 'rgba(88,166,255,0.12)' },
  muted: { color: 'var(--ui-text-tertiary, #888)', borderColor: 'var(--ui-border, rgba(127,127,127,0.3))', background: 'rgba(127,127,127,0.08)' },
};

export function Badge({ tone = 'muted', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span style={{
      display: 'inline-block',
      fontSize: '0.75rem',
      lineHeight: 1.3,
      padding: '1px 6px',
      borderRadius: 999,
      border: '1px solid',
      marginRight: 4,
      ...BADGE_COLORS[tone],
    }}>
      {children}
    </span>
  );
}

export function statusTone(status: string | undefined): BadgeTone {
  if (status === undefined) return 'muted';
  const s = status.toLowerCase();
  if (s === 'healthy' || s === 'completed' || s === 'succeeded' || s === 'ok' || s === 'verified' || s === 'ready' || s === 'fresh' || s === 'on' || s === 'enabled') return 'ok';
  if (s === 'failed' || s === 'degraded' || s === 'denied' || s === 'rejected' || s === 'unavailable' || s === 'error') return 'danger';
  if (s === 'running' || s === 'active' || s === 'pending' || s === 'stale' || s === 'building' || s === 'unverified' || s === 'silenced' || s === 'hosted') return 'warn';
  if (s === 'in-core' || s === 'queued') return 'info';
  return 'muted';
}

export function StatGrid({ items }: { items: readonly (readonly [string, ReactNode, BadgeTone?])[] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, margin: '8px 0' }}>
      {items.map(([label, value, tone]) => (
        <div key={label} style={{ ...box, margin: 0 }}>
          <div style={{ ...muted, fontSize: '0.75rem', marginBottom: 2 }}>{label}</div>
          <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>
            {tone === undefined ? value : <Badge tone={tone}>{value}</Badge>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '6px 0' }}>{children}</div>;
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      style={{
        ...controlStyle,
        fontWeight: active ? 600 : 400,
        borderColor: active ? '#58a6ff' : 'var(--ui-border, rgba(127,127,127,0.35))',
        background: active ? 'rgba(88,166,255,0.16)' : 'var(--ui-bg-tertiary, rgba(127,127,127,0.08))',
      }}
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

export function Page({ garden, screen, children }: { garden: Garden; screen: ScreenKey; children: ReactNode }) {
  const title = SCREENS.find((s) => s.key === screen)?.title ?? 'Garden';
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  return (
    <RefreshEpoch.Provider value={refreshEpoch}>
      <div style={{ padding: '12px 16px', overflow: 'auto', height: '100%', boxSizing: 'border-box' }} data-garden-screen={screen}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
          <nav aria-label="Garden" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {SCREENS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-current={s.key === screen ? 'page' : undefined}
                onClick={() => garden.navigate(s.path)}
                style={{
                  ...controlStyle,
                  fontWeight: s.key === screen ? 600 : 400,
                  borderColor: s.key === screen ? '#58a6ff' : 'var(--ui-border, rgba(127,127,127,0.35))',
                  background: s.key === screen ? 'rgba(88,166,255,0.16)' : 'var(--ui-bg-tertiary, rgba(127,127,127,0.08))',
                }}
              >
                {s.title}
              </button>
            ))}
          </nav>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {garden.profile !== undefined && garden.profile !== null && garden.profile !== '' && (
              <Badge tone="info">profile: {garden.profile}</Badge>
            )}
            <button type="button" style={controlStyle} onClick={() => setRefreshEpoch((n) => n + 1)}>Refresh</button>
          </div>
        </div>
        <h1 style={{ fontSize: '1.1rem', margin: '4px 0 10px' }}>{title}</h1>
        {children}
      </div>
    </RefreshEpoch.Provider>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ margin: '14px 0' }}>
      <h2 style={{ fontSize: '0.95rem', margin: '0 0 6px' }}>{title}</h2>
      {children}
    </section>
  );
}

export function Card({ children, label }: { children: ReactNode; label?: string }) {
  return <div style={box} aria-label={label}>{children}</div>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <span style={muted}>{children}</span>;
}

export function Failure({ error }: { error: string | null }) {
  return error === null ? null : <p role="alert" style={{ color: 'var(--ui-text-danger, #e5534b)' }}>{error}</p>;
}

/** The read's state: loading, its error, or the screen. */
export function Show<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  if (loaded.error !== null) return <Failure error={loaded.error} />;
  if (loaded.data === null) return <Muted>Loading…</Muted>;
  return <>{children(loaded.data)}</>;
}

export function Empty({ what }: { what: string }) {
  return <p><Muted>No {what}.</Muted></p>;
}

/** Rows of label and value. */
export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '3px 12px', margin: 0 }}>
      {rows.map(([label, value]) => (
        <div key={label} style={{ display: 'contents' }}>
          <dt style={muted}>{label}</dt>
          <dd style={{ margin: 0 }}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RestartNeeded() {
  return <p role="status"><strong>Restart Lite to apply the saved settings.</strong> The running companion still uses the settings it started with.</p>;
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
