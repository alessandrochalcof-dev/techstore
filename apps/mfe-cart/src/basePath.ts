import { createContext, useContext } from 'react';

export const BasePathContext = createContext('/cart');
export const useBasePath = () => useContext(BasePathContext);
