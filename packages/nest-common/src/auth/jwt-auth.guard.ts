import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { JWT_GUARD_OPTIONS, JwtGuardOptions } from '../options';

export interface JwtPayload {
  sub: string;
  email: string;
  role: 'customer' | 'admin';
}

export type AuthenticatedRequest = Request & { user: JwtPayload; id: string };

const QUERY_TOKEN_KEY = 'allowQueryToken';
export const QUERY_TOKEN_PARAM = 'access_token';

/**
 * Permite enviar el token como `?access_token=` (solo para SSE: EventSource no admite cabeceras).
 * Kong acepta el mismo parámetro en esa ruta.
 */
export const AllowQueryToken = () => SetMetadata(QUERY_TOKEN_KEY, true);

/** Valida el access token emitido por Auth (Kong ya lo validó: defensa en profundidad). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
    @Inject(JWT_GUARD_OPTIONS) private readonly options: JwtGuardOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extract(req, context);
    if (!token) throw new UnauthorizedException('Token ausente');
    try {
      req.user = await this.jwt.verifyAsync<JwtPayload>(token, {
        secret: this.options.secret,
        issuer: this.options.issuer,
      });
      return true;
    } catch {
      throw new UnauthorizedException('Token inválido o expirado');
    }
  }

  private extract(req: Request, context: ExecutionContext): string | undefined {
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme === 'Bearer' && token) return token;
    const allowQuery = this.reflector.getAllAndOverride<boolean>(QUERY_TOKEN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const q = req.query?.[QUERY_TOKEN_PARAM];
    return allowQuery && typeof q === 'string' && q ? q : undefined;
  }
}
