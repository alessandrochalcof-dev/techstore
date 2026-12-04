import { Controller, Get, Inject } from '@nestjs/common';
import { HealthCheck, HealthCheckService, HealthIndicatorService } from '@nestjs/terminus';
import { RabbitMqService } from '@techstore/nest-common';
import type Redis from 'ioredis';
import { REDIS } from '../config';

@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly bus: RabbitMqService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  @HealthCheck()
  check() {
    return this.health.check([
      () => {
        const indicator = this.indicators.check('rabbitmq');
        return this.bus.isConnected() ? indicator.up() : indicator.down('desconectado');
      },
      async () => {
        const indicator = this.indicators.check('redis');
        try {
          await this.redis.ping();
          return indicator.up();
        } catch (err) {
          return indicator.down((err as Error).message);
        }
      },
    ]);
  }
}
