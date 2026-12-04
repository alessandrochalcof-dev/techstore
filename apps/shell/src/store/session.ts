import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Tokens } from '../api/http';

export interface SessionUser {
  id: string;
  email: string;
  role: 'customer' | 'admin';
}

interface SessionState {
  tokens: Tokens | null;
  user: SessionUser | null;
  setTokens: (tokens: Tokens) => void;
  setUser: (user: SessionUser) => void;
  logout: () => void;
}

/** Sesión del usuario: solo vive en el Shell (los MFEs no acceden a ella). */
export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      tokens: null,
      user: null,
      setTokens: (tokens) => set({ tokens }),
      setUser: (user) => set({ user }),
      logout: () => set({ tokens: null, user: null }),
    }),
    { name: 'techstore.session', storage: createJSONStorage(() => localStorage) },
  ),
);
