import { createContext, useContext } from 'react';

export const BasePathContext = createContext('/orders');
export const useBasePath = () => useContext(BasePathContext);
