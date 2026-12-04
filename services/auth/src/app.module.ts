import { MetricsModule } from '@techstore/nest-common';
import { randomUUID } from 'node:crypto';
import { DynamicModule, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggerModule } from 'nestjs-pino';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { CONFIG } from './auth/jwt-payload';
import { AppConfig, loadConfig } from './config';
import { typeOrmOptions } from './database/typeorm-options';
import { HealthController } from './health/health.controller';
import { User } from './users/user.entity';

export const CORRELATION_HEADER = 'x-correlation-id';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig = loadConfig()): DynamicModule {
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: process.env.LOG_LEVEL ?? 'info',
            messageKey: 'message',
            base: { service: 'auth' },
            genReqId: (req, res) => {
              const id = (req.headers[CORRELATION_HEADER] as string | undefined) ?? randomUUID();
              res.setHeader(CORRELATION_HEADER, id);
              return id;
            },
            customProps: (req) => ({ correlationId: req.id }),
            redact: ['req.headers.authorization', 'req.headers.cookie'],
            autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
          },
        }),
        TypeOrmModule.forRoot(typeOrmOptions(config.db)),
        TypeOrmModule.forFeature([User]),
        JwtModule.register({}),
        TerminusModule,
        MetricsModule.forRoot('auth'),
      ],
      controllers: [AuthController, HealthController],
      providers: [{ provide: CONFIG, useValue: config }, AuthService, JwtAuthGuard, RolesGuard],
    };
  }
}
