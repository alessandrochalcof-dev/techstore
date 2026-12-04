declare const __API_URL__: string;
declare const __KEYCLOAK_REALM_URL__: string;

declare module 'mfeCatalog/App' {
  import type { ComponentType } from 'react';
  const App: ComponentType<{ basePath: string }>;
  export default App;
}

declare module 'mfeCart/App' {
  import type { ComponentType } from 'react';
  const App: ComponentType<{ basePath: string }>;
  export default App;
}

/** Runtime sin UI del carrito: escucha cart:item-added y publica cart:updated. */
declare module 'mfeCart/runtime' {
  export function startCartRuntime(): () => void;
}

declare module 'mfeOrders/App' {
  import type { ComponentType } from 'react';
  const App: ComponentType<{ basePath: string }>;
  export default App;
}
