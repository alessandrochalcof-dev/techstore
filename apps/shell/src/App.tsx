import { lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { RemoteBoundary } from './components/RemoteBoundary';
import { RequireAuth } from './components/RequireAuth';
import { AccountPage } from './pages/AccountPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';

// El remote se descarga en runtime (remoteEntry.js) solo al entrar en /catalog.
const CatalogApp = lazy(() => import('mfeCatalog/App'));
const CartApp = lazy(() => import('mfeCart/App'));
const OrdersApp = lazy(() => import('mfeOrders/App'));

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route
          path="account"
          element={
            <RequireAuth>
              <AccountPage />
            </RequireAuth>
          }
        />
        <Route
          path="catalog/*"
          element={
            <RemoteBoundary name="Catálogo">
              <CatalogApp basePath="/catalog" />
            </RemoteBoundary>
          }
        />
        <Route
          path="cart/*"
          element={
            <RemoteBoundary name="Carrito">
              <CartApp basePath="/cart" />
            </RemoteBoundary>
          }
        />
        <Route
          path="orders/*"
          element={
            <RequireAuth>
              <RemoteBoundary name="Pedidos">
                <OrdersApp basePath="/orders" />
              </RemoteBoundary>
            </RequireAuth>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
