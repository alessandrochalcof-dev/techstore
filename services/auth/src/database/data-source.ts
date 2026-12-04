import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { loadConfig } from '../config';
import { typeOrmOptions } from './typeorm-options';

/** DataSource para la CLI de TypeORM (`pnpm migration:run`). */
export default new DataSource(typeOrmOptions(loadConfig().db));
