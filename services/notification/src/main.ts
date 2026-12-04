import './tracing';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { httpsOptionsFromEnv } from '@techstore/nest-common';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { setupApp } from './setup-app';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule.forRoot(config), {
    bufferLogs: true,
    // Solo HTTPS: Kong, Prometheus y el healthcheck validan el certificado con la CA local.
    httpsOptions: httpsOptionsFromEnv(process.env),
  });
  setupApp(app);
  await app.listen(config.port, '0.0.0.0');
}

void bootstrap();
