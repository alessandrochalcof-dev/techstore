import { createContext, useContext } from 'react';

export const BasePathContext = createContext('/catalog');
export const useBasePath = () => useContext(BasePathContext);
