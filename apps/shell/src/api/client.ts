import { apiRequest, type SessionUser, type Tokens } from '@techstore/session';

export interface Credentials {
  email: string;
  password: string;
}

export const authApi = {
  register: (c: Credentials) => apiRequest<SessionUser>('/auth/register', { body: c, auth: false }),
  login: (c: Credentials) => apiRequest<Tokens>('/auth/login', { body: c, auth: false }),
  me: () => apiRequest<SessionUser & { createdAt: string }>('/auth/me'),
};
