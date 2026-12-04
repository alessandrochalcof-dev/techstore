import { DynamicModule, Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { OutboxPublisher } from './messaging/outbox.publisher';
import { RabbitMqService } from './messaging/rabbitmq.service';
import { JWT_GUARD_OPTIONS, JwtGuardOptions, MESSAGING_OPTIONS, MessagingOptions } from './options';

/** Registra RabbitMqService (y OutboxPublisher si `options.outbox` está definido). */
@Global()
@Module({})
export class MessagingModule {
  static forRoot(options: MessagingOptions): DynamicModule {
    return {
      module: MessagingModule,
      providers: [
        { provide: MESSAGING_OPTIONS, useValue: options },
        RabbitMqService,
        ...(options.outbox ? [OutboxPublisher] : []),
      ],
      exports: [RabbitMqService, MESSAGING_OPTIONS],
    };
  }
}

/** Registra JwtAuthGuard con el secreto y el issuer del Auth Service. */
@Global()
@Module({})
export class JwtGuardModule {
  static forRoot(options: JwtGuardOptions): DynamicModule {
    return {
      module: JwtGuardModule,
      imports: [JwtModule.register({})],
      providers: [{ provide: JWT_GUARD_OPTIONS, useValue: options }, JwtAuthGuard],
      exports: [JwtAuthGuard, JWT_GUARD_OPTIONS, JwtModule],
    };
  }
}
