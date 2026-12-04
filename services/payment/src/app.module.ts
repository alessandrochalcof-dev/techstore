import { randomUUID } from 'node:crypto';
import { DynamicModule, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MessagingModule, MetricsModule } from '@techstore/nest-common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig, CONFIG, loadConfig } from './config';
import { typeOrmOptions } from './database/typeorm-options';
import { HealthController } from './health/health.controller';
import { PaymentsConsumer } from './payments/payments.consumer';
import { PaymentsService } from './payments/payments.service';

/** Payment Service: solo consumer + /health (sin API pública). */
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
            base: { service: 'payment' },
            genReqId: (req, res) => {
              const id = (req.headers['x-correlation-id'] as string | undefined) ?? randomUUID();
              res.setHeader('x-correlation-id', id);
              return id;
            },
            customProps: (req) => ({ correlationId: req.id }),
            autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
          },
        }),
        TypeOrmModule.forRoot(typeOrmOptions(config.db)),
        MessagingModule.forRoot(config.messaging),
        TerminusModule,
        MetricsModule.forRoot('payment'),
      ],
      controllers: [HealthController],
      providers: [{ provide: CONFIG, useValue: config }, PaymentsService, PaymentsConsumer],
    };
  }
}
