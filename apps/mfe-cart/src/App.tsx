import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import './index.css';
import { BasePathContext } from './basePath';
import { CartPage } from './pages/CartPage';
import { CheckoutPage } from './pages/CheckoutPage';

export interface CartAppProps {
  basePath: string;
}

/** Punto de entrada expuesto vía Module Federation (mfeCart/App). */
export default function App({ basePath }: CartAppProps) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <BasePathContext.Provider value={basePath.replace(/\/$/, '')}>
        <Routes>
          <Route index element={<CartPage />} />
          <Route path="checkout" element={<CheckoutPage />} />
        </Routes>
      </BasePathContext.Provider>
    </QueryClientProvider>
  );
}
