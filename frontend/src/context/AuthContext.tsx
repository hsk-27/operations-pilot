import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  apiFetch,
  clearAuthTokens,
  readCsrfToken,
  setAuthTokens,
  setSessionExpiredHandler,
  subscribeAuthBroadcast,
  tryRefreshAccessToken,
} from '../lib/api';
import type { AuthResponse, Role, User } from '../types/api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  hasRole: (...roles: Role[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const handleSessionExpired = useCallback(() => {
    setUser(null);
  }, []);

  useEffect(() => {
    setSessionExpiredHandler(handleSessionExpired);
  }, [handleSessionExpired]);

  // Coordinate refreshed tokens and sign-out across browser tabs via BroadcastChannel.
  useEffect(() => {
    return subscribeAuthBroadcast((message) => {
      if (message.type === 'signed_out') {
        clearAuthTokens(false);
        setUser(null);
      } else if (message.type === 'token_refreshed') {
        setAuthTokens(message.accessToken, message.csrfToken, false);
        void apiFetch<{ user: User }>('/api/auth/me', { skipAuthRefresh: true })
          .then((res) => setUser(res.user))
          .catch(() => {
            clearAuthTokens(false);
            setUser(null);
          });
      }
    });
  }, []);

  useEffect(() => {
    let active = true;
    async function hydrate() {
      // Avoid noisy 401/403 refresh calls on first visit when no CSRF cookie exists.
      if (!readCsrfToken()) {
        if (active) setLoading(false);
        return;
      }

      try {
        const refreshed = await tryRefreshAccessToken();
        if (!refreshed) {
          if (active) setUser(null);
          return;
        }
        const res = await apiFetch<{ user: User }>('/api/auth/me', { skipAuthRefresh: true });
        if (active) setUser(res.user);
      } catch {
        clearAuthTokens(false);
        if (active) setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      skipAuthRefresh: true,
    });
    setAuthTokens(res.accessToken, res.csrfToken);
    setUser(res.user);
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const res = await apiFetch<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
      skipAuthRefresh: true,
    });
    setAuthTokens(res.accessToken, res.csrfToken);
    setUser(res.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch<void>('/api/auth/logout', {
        method: 'POST',
        skipAuthRefresh: true,
        includeCsrf: true,
      });
    } catch {
      // Clear local auth state even if session was already revoked server-side.
    } finally {
      clearAuthTokens();
      setUser(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await apiFetch<void>('/api/auth/logout-all', {
        method: 'POST',
        skipAuthRefresh: true,
        includeCsrf: true,
      });
    } catch {
      // Clear local auth state even if session was already revoked server-side.
    } finally {
      clearAuthTokens();
      setUser(null);
    }
  }, []);

  const hasRole = useCallback(
    (...roles: Role[]) => (user ? roles.includes(user.role) : false),
    [user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, register, logout, logoutAll, hasRole }),
    [user, loading, login, register, logout, logoutAll, hasRole],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
