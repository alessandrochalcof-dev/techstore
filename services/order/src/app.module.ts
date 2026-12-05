import { randomUUID } from 'node:crypto';
import { DynamicModule, Module, Provider } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KeycloakAuthModule } from '@techstore/auth-nest';
import { MessagingModule, MetricsModule } from '@techstore/nest-common';
import { LoggerModule } from 'nestjs-pino';
import { CatalogClient } from './clients/catalog.client';
import { InventoryClient } from './clients/inventory.client';
import { AppConfig, CONFIG, loadConfig } from './config';
import { typeOrmOptions } from './database/typeorm-options';
import { HealthController } from './health/health.controller';
import { OrdersController } from './orders/orders.controller';
import { OrdersMetricsSource } from './orders/orders.metrics';
import { OrdersRepository } from './orders/orders.repository';
import { OrdersService } from './orders/orders.service';
import { SagaConsumer } from './orders/saga.consumer';

export const CORRELATION_HEADER = 'x-correlation-id';

@Module({})
export class AppModule {
  /** `overrides` permite a las pruebas sustituir clientes externos (catalog, inventory). */
  static forRoot(config: AppConfig = loadConfig(), overrides: Provider[] = []): DynamicModule {
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: process.env.LOG_LEVEL ?? 'info',
            messageKey: 'message',
            base: { service: 'order' },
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
        MessagingModule.forRoot(config.messaging),
        KeycloakAuthModule.forRoot(config.auth),
        TerminusModule,
        MetricsModule.forRoot('order'),
      ],
      controllers: [OrdersController, HealthController],
      providers: [
        { provide: CONFIG, useValue: config },
        CatalogClient,
        InventoryClient,
        OrdersRepository,
        OrdersMetricsSource,
        OrdersService,
        SagaConsumer,
        ...overrides,
      ],
    };
  }
}
