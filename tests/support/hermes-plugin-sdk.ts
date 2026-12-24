/**
 * A stand-in for Hermes Desktop's `@hermes/plugin-sdk` (vitest.config.ts
 * aliases the specifier here). The area names are Desktop's own at Hermes
 * 2bd378e: apps/desktop/src/app/routes.ts (`routes`, `sidebar.nav`),
 * apps/desktop/src/sdk/areas.ts (`panes`) and apps/desktop/src/lib/
 * transcript-directives.ts (`transcript.directives`). `host.navigate` records
 * the paths it was asked for; `host.state` provides observable profile and
 * connection atoms matching Hermes Desktop's SDK.
 */
export const ROUTES_AREA = 'routes';
export const SIDEBAR_NAV_AREA = 'sidebar.nav';
export const PANES_AREA = 'panes';
export const TRANSCRIPT_DIRECTIVE_AREA = 'transcript.directives';

export const navigations: string[] = [];

function createTestAtom<T>(initial: T) {
  let current = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: (): T => current,
    set: (next: T): void => {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of listeners) listener(current);
    },
    subscribe: (listener: (value: T) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const testProfileAtom = createTestAtom('');
export const testConnectionIdAtom = createTestAtom<string | null>(null);

export const host = {
  navigate(path: string): void {
    navigations.push(path);
  },
  state: {
    profile: testProfileAtom,
    connectionId: testConnectionIdAtom,
  },
};
