import {
  Controller,
  DynamicModule,
  Get,
  Header,
  MiddlewareConsumer,
  Module,
  NestModule,
} from '@nestjs/common';
import { httpMetricsMiddleware, initMetrics, metricsRegistry } from './metrics';

@Controller()
export class MetricsController {
  @Get('metrics')
  @Header('Content-Type', metricsRegistry.contentType)
  metrics(): Promise<string> {
    return metricsRegistry.metrics();
  }
}

/** GET /metrics (Prometheus) y medición de todas las peticiones HTTP. */
@Module({})
export class MetricsModule implements NestModule {
  static forRoot(service: string): DynamicModule {
    initMetrics(service);
    return { module: MetricsModule, controllers: [MetricsController] };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(httpMetricsMiddleware).forRoutes('{*splat}');
  }
}
