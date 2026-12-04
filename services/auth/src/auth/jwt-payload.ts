import { Role } from '../users/role.enum';

export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
}

export const CONFIG = Symbol('APP_CONFIG');
