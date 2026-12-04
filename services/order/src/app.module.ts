import { randomUUID } from 'node:crypto';
import { DynamicModule, Module, Provider } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggerModule } from 'nestjs-pino';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { CatalogClient } from './clients/catalog.client';
import { InventoryClient } from './clients/inventory.client';
import { AppConfig, CONFIG, loadConfig } from './config';
import { typeOrmOptions } from './database/typeorm-options';
import { HealthController } from './health/health.controller';
import { RabbitMqService } from './messaging/rabbitmq.service';
import { OrdersController } from './orders/orders.controller';
import { OrdersRepository } from './orders/orders.repository';
import { OrdersService } from './orders/orders.service';
import { StockFailedConsumer } from './orders/stock-failed.consumer';
import { OutboxPublisher } from './outbox/outbox.publisher';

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
            autoLogging: { ignore: (req) => req.url === '/health' },
          },
        }),
        TypeOrmModule.forRoot(typeOrmOptions(config.db)),
        JwtModule.register({}),
        TerminusModule,
      ],
      controllers: [OrdersController, HealthController],
      providers: [
        { provide: CONFIG, useValue: config },
        JwtAuthGuard,
        RabbitMqService,
        CatalogClient,
        InventoryClient,
        OrdersRepository,
        OrdersService,
        StockFailedConsumer,
        OutboxPublisher,
        ...overrides,
      ],
    };
  }
}
