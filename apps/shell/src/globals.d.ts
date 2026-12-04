declare const __API_URL__: string;

declare module 'mfeCatalog/App' {
  import type { ComponentType } from 'react';
  const App: ComponentType<{ basePath: string }>;
  export default App;
}
