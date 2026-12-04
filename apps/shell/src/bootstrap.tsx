import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { configureApi } from '@techstore/session';
import { App } from './App';
import { initSession } from './auth/oidc';
import { startCartRuntime } from './cart-runtime';
import { trackCartCount } from './components/useCartCount';
import { API_URL } from './config';
import './index.css';

configureApi(API_URL);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

void initSession().then(async ({ mountApp, returnTo }) => {
  // El iframe del silent renew solo completa el callback de OIDC.
  if (!mountApp) return;
  // Vuelta del login: se reemplaza /auth/callback?code=… por la ruta de origen.
  if (returnTo) window.history.replaceState(null, '', returnTo);
  trackCartCount();
  await startCartRuntime();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
});
