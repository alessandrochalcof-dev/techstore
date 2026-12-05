import { Platform } from 'react-native';
import { forceRefresh, getValidAccessToken } from '../auth/session';
import { env } from '../config/env';
import { createApiClient } from './client';

/** Cliente de la API (WAF → Kong → servicios) con el Bearer de la sesión y X-Client-Platform. */
export const api = createApiClient({
  baseUrl: env.apiUrl,
  os: Platform.OS,
  getAccessToken: getValidAccessToken,
  forceRefresh,
});

export { ApiError } from './client';
