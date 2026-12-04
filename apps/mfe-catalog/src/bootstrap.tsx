// Modo standalone (desarrollo del remote en :3001): monta el App con su propio router.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <div className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/catalog/*" element={<App basePath="/catalog" />} />
          <Route path="*" element={<Navigate to="/catalog" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  </StrictMode>,
);
