import { DataSourceOptions } from 'typeorm';
import { AppConfig } from '../config';
import { Order, OrderItem } from '../orders/order.entity';
import { OutboxEvent, ProcessedEvent } from '@techstore/nest-common';
import { CreateOrders1733356800000 } from './migrations/1733356800000-CreateOrders';
import { AddShippingAddress1764806400000 } from './migrations/1764806400000-AddShippingAddress';
import { AddOutboxTraceContext1764892800000 } from './migrations/1764892800000-AddOutboxTraceContext';

export function typeOrmOptions(db: AppConfig['db']): DataSourceOptions {
  return {
    type: 'postgres',
    host: db.host,
    port: db.port,
    username: db.user,
    password: db.password,
    database: db.name,
    ssl: db.ssl ?? false,
    entities: [Order, OrderItem, OutboxEvent, ProcessedEvent],
    migrations: [
      CreateOrders1733356800000,
      AddShippingAddress1764806400000,
      AddOutboxTraceContext1764892800000,
    ],
    migrationsRun: db.migrationsRun ?? true,
    synchronize: false,
  };
}
