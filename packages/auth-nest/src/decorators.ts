import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'techstore:roles';
export const QUERY_TOKEN_KEY = 'techstore:allowQueryToken';
export const QUERY_TOKEN_PARAM = 'access_token';

export type Role = 'customer' | 'admin';

/** Exige que el usuario tenga al menos uno de los roles del realm (se usa con RolesGuard). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Permite el token en `?access_token=` además de en `Authorization: Bearer`.
 * Solo para SSE: EventSource no puede enviar cabeceras.
 */
export const AllowQueryToken = () => SetMetadata(QUERY_TOKEN_KEY, true);
