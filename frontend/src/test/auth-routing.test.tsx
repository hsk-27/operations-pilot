import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { ProtectedRoute } from '../components/ProtectedRoute';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { clearAuthTokens, getAccessToken } from '../lib/api';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Auth, Protected Routes & In-Memory Token Storage', () => {
  beforeEach(() => {
    clearAuthTokens(false);
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('redirects unauthenticated visitors from protected routes to /login', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ status: 'ok', database: 'up', mockAiMode: true }),
    );

    render(
      <MemoryRouter initialEntries={['/inventory']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/inventory"
              element={
                <ProtectedRoute>
                  <div>Inventory Secret View</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.queryByText('Inventory Secret View')).not.toBeInTheDocument();
  });

  it('logs in via form, keeps tokens strictly in memory (not Web Storage), and surfaces 401 errors', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return jsonResponse({ status: 'ok', database: 'up', mockAiMode: true });
      }
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } },
          401,
        );
      }
      return jsonResponse({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/inventory" element={<div>Inventory Dashboard</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await user.type(await screen.findByLabelText(/email/i), 'operator@opspilot.local');
    await user.type(screen.getByLabelText(/password/i), 'WrongPass123!');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/invalid email or password/i)).toBeInTheDocument();

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return jsonResponse({ status: 'ok', database: 'up', mockAiMode: true });
      }
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse({
          user: {
            id: 'u-1',
            email: 'operator@opspilot.local',
            name: 'Ops User',
            role: 'OPERATOR',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          accessToken: 'in-memory-access-token',
          csrfToken: 'csrf-token-value',
        });
      }
      return jsonResponse({}, 404);
    });

    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByText('Inventory Dashboard')).toBeInTheDocument();
    expect(getAccessToken()).toBe('in-memory-access-token');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('registers a user without sending a client-selected role', async () => {
    const user = userEvent.setup();
    let sentBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/auth/register')) {
        sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse(
          {
            user: {
              id: 'u-2',
              email: 'alex@example.com',
              name: 'Alex Rivera',
              role: 'VIEWER',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            accessToken: 'reg-access-token',
            csrfToken: 'reg-csrf',
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <AuthProvider>
          <Routes>
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/inventory" element={<div>Registered Inventory</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await user.type(await screen.findByLabelText(/full name/i), 'Alex Rivera');
    await user.type(screen.getByLabelText(/email/i), 'alex@example.com');
    await user.type(screen.getByLabelText(/password/i), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /register/i }));

    expect(await screen.findByText('Registered Inventory')).toBeInTheDocument();
    expect(sentBody).toEqual({
      name: 'Alex Rivera',
      email: 'alex@example.com',
      password: 'StrongPass123!',
    });
    expect(sentBody).not.toHaveProperty('role');
  });

  it('hydrates from cookie refresh when opspilot_csrf cookie is present and blocks VIEWER from audit route', async () => {
    document.cookie = 'opspilot_csrf=existing-csrf; path=/';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse({
          user: {
            id: 'u-v',
            email: 'viewer@opspilot.local',
            name: 'Viewer',
            role: 'VIEWER',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          accessToken: 'hydrated-token',
          csrfToken: 'existing-csrf',
        });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: 'u-v',
            email: 'viewer@opspilot.local',
            name: 'Viewer',
            role: 'VIEWER',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        });
      }
      return jsonResponse({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/audit-logs']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/audit-logs"
              element={
                <ProtectedRoute allowedRoles={['ADMIN', 'OPERATOR']}>
                  <div>Secret Audit Logs</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/access restricted/i)).toBeInTheDocument();
    });
    expect(screen.queryByText('Secret Audit Logs')).not.toBeInTheDocument();
  });
});
