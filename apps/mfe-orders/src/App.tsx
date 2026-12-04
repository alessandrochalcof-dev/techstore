import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import './index.css';
import { BasePathContext } from './basePath';
import { LiveIndicator } from './components/LiveIndicator';
import { OrderDetailPage } from './pages/OrderDetailPage';
import { OrdersListPage } from './pages/OrdersListPage';
import { useOrderStream } from './useOrderStream';

export interface OrdersAppProps {
  basePath: string;
}

function OrdersRoutes() {
  const stream = useOrderStream();
  return (
    <div className="space-y-4">
      <LiveIndicator state={stream} />
      <Routes>
        <Route index element={<OrdersListPage />} />
        <Route path=":id" element={<OrderDetailPage />} />
      </Routes>
    </div>
  );
}

/** Punto de entrada expuesto vía Module Federation (mfeOrders/App). */
export default function App({ basePath }: OrdersAppProps) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // Sin polling: los cambios de estado llegan por SSE.
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 60_000 } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <BasePathContext.Provider value={basePath.replace(/\/$/, '')}>
        <OrdersRoutes />
      </BasePathContext.Provider>
    </QueryClientProvider>
  );
}
