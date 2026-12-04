import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import './index.css';
import { BasePathContext } from './basePath';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { ProductListPage } from './pages/ProductListPage';

export interface CatalogAppProps {
  /** Ruta donde el host monta el remote (p. ej. /catalog). */
  basePath: string;
}

/** Punto de entrada expuesto vía Module Federation (mfeCatalog/App). */
export default function App({ basePath }: CatalogAppProps) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <BasePathContext.Provider value={basePath.replace(/\/$/, '')}>
        <Routes>
          <Route index element={<ProductListPage />} />
          <Route path=":id" element={<ProductDetailPage />} />
        </Routes>
      </BasePathContext.Provider>
    </QueryClientProvider>
  );
}
