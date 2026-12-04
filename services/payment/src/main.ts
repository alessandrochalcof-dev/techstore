import './tracing';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { httpsOptionsFromEnv } from '@techstore/nest-common';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule.forRoot(config), {
    bufferLogs: true,
    // Solo HTTPS: Kong, Prometheus y el healthcheck validan el certificado con la CA local.
    httpsOptions: httpsOptionsFromEnv(process.env),
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
}

void bootstrap();
