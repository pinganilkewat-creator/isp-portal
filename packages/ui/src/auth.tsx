import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SubjectKind } from '@isp/shared';
import { createApiClient, type ApiClient } from './api';

export type AuthStatus = 'loading' | 'authed' | 'anon';

export interface AuthContextValue<TUser> {
  status: AuthStatus;
  user: TUser | null;
  api: ApiClient;
  /** Call after a successful login request. */
  signIn(session: { accessToken: string; user: TUser }): void;
  signOut(): Promise<void>;
  setUser(user: TUser): void;
}

const AuthContext = createContext<AuthContextValue<unknown> | null>(null);

export function AuthProvider({ kind, children }: { kind: SubjectKind; children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUserState] = useState<unknown>(null);

  // Keep one client for the app's lifetime so refreshes are de-duplicated.
  const apiRef = useRef<ApiClient | null>(null);
  apiRef.current ??= createApiClient({
    refreshPath: `/auth/${kind}/refresh`,
    onRefreshed: (u) => {
      setUserState(u);
      setStatus('authed');
    },
    onAuthLost: () => {
      setUserState(null);
      setStatus('anon');
    },
  });
  const api = apiRef.current;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let session = await api.refresh();
      // Another tab may have rotated the cookie at the same moment; try once more.
      if (!session) {
        await new Promise((r) => setTimeout(r, 400));
        session = await api.refresh();
      }
      if (!cancelled && !session) setStatus('anon');
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  const signIn = useCallback(
    (session: { accessToken: string; user: unknown }) => {
      api.setAccessToken(session.accessToken);
      setUserState(session.user);
      setStatus('authed');
    },
    [api],
  );

  const signOut = useCallback(async () => {
    try {
      await api.post(`/auth/${kind}/logout`);
    } finally {
      api.setAccessToken(null);
      setUserState(null);
      setStatus('anon');
    }
  }, [api, kind]);

  const value = useMemo<AuthContextValue<unknown>>(
    () => ({ status, user, api, signIn, signOut, setUser: setUserState }),
    [status, user, api, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth<TUser>(): AuthContextValue<TUser> {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx as AuthContextValue<TUser>;
}
