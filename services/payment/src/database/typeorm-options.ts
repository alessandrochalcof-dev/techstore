import { OutboxEvent, ProcessedEvent } from '@techstore/nest-common';
import { DataSourceOptions } from 'typeorm';
import { AppConfig } from '../config';
import { Payment } from '../payments/payment.entity';
import { CreatePayments1733443200000 } from './migrations/1733443200000-CreatePayments';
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
    entities: [Payment, OutboxEvent, ProcessedEvent],
    migrations: [CreatePayments1733443200000, AddOutboxTraceContext1764892800000],
    migrationsRun: db.migrationsRun ?? true,
    synchronize: false,
  };
}
