import { API_URL } from '../config';
import { useSession, type SessionUser } from '../store/session';
import { createApiClient, type Tokens } from './http';

export const http = createApiClient({
  baseUrl: API_URL,
  getTokens: () => useSession.getState().tokens,
  setTokens: (tokens) => useSession.getState().setTokens(tokens),
  onAuthFailure: () => useSession.getState().logout(),
});

export interface Credentials {
  email: string;
  password: string;
}

export const authApi = {
  register: (c: Credentials) =>
    http.request<SessionUser>('/auth/register', { body: c, auth: false }),
  login: (c: Credentials) => http.request<Tokens>('/auth/login', { body: c, auth: false }),
  me: () => http.request<SessionUser & { createdAt: string }>('/auth/me'),
};
