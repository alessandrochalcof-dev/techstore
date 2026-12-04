import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'techstore:roles';

export type Role = 'customer' | 'admin';

/** Exige que el usuario tenga al menos uno de los roles del realm (se usa con RolesGuard). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
