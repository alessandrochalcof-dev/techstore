// Modo standalone (:3002): requiere el Shell en marcha, que provee la UI y la sesión.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App';
import { startCartRuntime } from './runtime';

startCartRuntime();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <div className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/cart/*" element={<App basePath="/cart" />} />
          <Route path="*" element={<Navigate to="/cart" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  </StrictMode>,
);
