import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { AppConfig, CONFIG } from '../config';

export interface JwtPayload {
  sub: string;
  email: string;
  role: 'customer' | 'admin';
}

export type AuthenticatedRequest = Request & { user: JwtPayload; id: string };

/** Valida el access token emitido por Auth (Kong ya lo validó: defensa en profundidad). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Token ausente');
    try {
      req.user = await this.jwt.verifyAsync<JwtPayload>(token, {
        secret: this.config.jwt.accessSecret,
        issuer: this.config.jwt.issuer,
      });
      return true;
    } catch {
      throw new UnauthorizedException('Token inválido o expirado');
    }
  }
}
