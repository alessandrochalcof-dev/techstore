// Modo standalone (:3003): requiere el Shell en marcha, que provee la UI y la sesión.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <div className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/orders/*" element={<App basePath="/orders" />} />
          <Route path="*" element={<Navigate to="/orders" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  </StrictMode>,
);
