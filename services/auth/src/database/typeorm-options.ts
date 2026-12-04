import { DataSourceOptions } from 'typeorm';
import { AppConfig } from '../config';
import { User } from '../users/user.entity';
import { CreateUsers1733270400000 } from './migrations/1733270400000-CreateUsers';

export function typeOrmOptions(db: AppConfig['db']): DataSourceOptions {
  return {
    type: 'postgres',
    host: db.host,
    port: db.port,
    username: db.user,
    password: db.password,
    database: db.name,
    entities: [User],
    migrations: [CreateUsers1733270400000],
    migrationsRun: true,
    synchronize: false,
  };
}
