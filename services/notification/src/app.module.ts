import { randomUUID } from 'node:crypto';
import { DynamicModule, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { KeycloakAuthModule } from '@techstore/auth-nest';
import { MessagingModule, MetricsModule } from '@techstore/nest-common';
import Redis from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig, CONFIG, REDIS, loadConfig } from './config';
import { HealthController } from './health/health.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';

@Module({})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  static forRoot(config: AppConfig = loadConfig()): DynamicModule {
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: process.env.LOG_LEVEL ?? 'info',
            messageKey: 'message',
            base: { service: 'notification' },
            genReqId: (req, res) => {
              const id = (req.headers['x-correlation-id'] as string | undefined) ?? randomUUID();
              res.setHeader('x-correlation-id', id);
              return id;
            },
            customProps: (req) => ({ correlationId: req.id }),
            redact: ['req.headers.authorization', 'req.query.access_token'],
            autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
          },
        }),
        MessagingModule.forRoot(config.messaging),
        KeycloakAuthModule.forRoot(config.auth),
        TerminusModule,
        MetricsModule.forRoot('notification'),
      ],
      controllers: [NotificationsController, HealthController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: REDIS, useFactory: () => new Redis(config.redisUrl, { lazyConnect: false }) },
        NotificationsService,
      ],
    };
  }

  async onApplicationShutdown() {
    await this.redis.quit();
  }
}
