import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { KEYCLOAK_AUTH_OPTIONS, KeycloakAuthOptions } from './options';

/** Usuario autenticado a partir del access token de Keycloak. */
export interface AuthUser {
  /** Id estable del usuario en Keycloak (claim `sub`). */
  sub: string;
  email?: string;
  /** Roles del realm (`realm_access.roles`). */
  roles: string[];
  claims: JWTPayload;
}

export type AuthenticatedRequest = Request & { user: AuthUser };

/**
 * Valida el access token de Keycloak: firma RS256 con la JWKS del realm (cacheada y renovada
 * cuando aparece un `kid` desconocido, así soporta la rotación de claves), `iss` exacto,
 * `aud` que incluya la audiencia del API y `exp`. No confía en que Kong ya lo validó.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly keys: JWTVerifyGetKey;

  constructor(@Inject(KEYCLOAK_AUTH_OPTIONS) private readonly options: KeycloakAuthOptions) {
    this.keys =
      options.keyResolver ??
      createRemoteJWKSet(new URL(options.jwksUri), { cooldownDuration: 30_000 });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearer(req);
    if (!token) throw new UnauthorizedException('Token ausente');
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        algorithms: ['RS256'],
        issuer: this.options.issuer,
        audience: this.options.audience,
        requiredClaims: ['sub', 'exp'],
        clockTolerance: this.options.clockToleranceSeconds ?? 30,
      });
      req.user = toAuthUser(payload);
      return true;
    } catch {
      throw new UnauthorizedException('Token inválido o expirado');
    }
  }
}

export function toAuthUser(payload: JWTPayload): AuthUser {
  const realm = payload.realm_access as { roles?: unknown } | undefined;
  const roles = Array.isArray(realm?.roles)
    ? realm.roles.filter((r): r is string => typeof r === 'string')
    : [];
  return {
    sub: payload.sub as string,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    roles,
    claims: payload,
  };
}

/** Token de `Authorization: Bearer`. Nunca se acepta en la query string (quedaría en logs). */
function extractBearer(req: Request): string | undefined {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  return scheme === 'Bearer' && token ? token : undefined;
}

/** Token Bearer de la petición (ya validado por JwtAuthGuard), para reenviarlo a otro servicio. */
export function bearerToken(req: Request): string {
  const token = extractBearer(req);
  if (!token) throw new UnauthorizedException('Token ausente');
  return token;
}
