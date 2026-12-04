import { DataSourceOptions } from 'typeorm';
import { AppConfig } from '../config';
import { Order, OrderItem } from '../orders/order.entity';
import { OutboxEvent, ProcessedEvent } from '../outbox/outbox.entity';
import { CreateOrders1733356800000 } from './migrations/1733356800000-CreateOrders';

export function typeOrmOptions(db: AppConfig['db']): DataSourceOptions {
  return {
    type: 'postgres',
    host: db.host,
    port: db.port,
    username: db.user,
    password: db.password,
    database: db.name,
    entities: [Order, OrderItem, OutboxEvent, ProcessedEvent],
    migrations: [CreateOrders1733356800000],
    migrationsRun: true,
    synchronize: false,
  };
}
