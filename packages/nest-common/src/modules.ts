import { DynamicModule, Global, Module } from '@nestjs/common';
import { OutboxPublisher } from './messaging/outbox.publisher';
import { RabbitMqService } from './messaging/rabbitmq.service';
import { MESSAGING_OPTIONS, MessagingOptions } from './options';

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
