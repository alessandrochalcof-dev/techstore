// Prueba de contrato: Payment consume order.created y stock.reserved según packages/contracts.
import { RoutingKeys, contractFixtures, type RoutingKey } from '@techstore/contracts';
import { PermanentError } from '@techstore/nest-common';
import type { ConsumeMessage } from 'amqplib';
import { decode } from '../src/payments/payments.consumer';

const msg = (body: unknown) => ({ content: Buffer.from(JSON.stringify(body)) }) as ConsumeMessage;
const consumed: RoutingKey[] = [RoutingKeys.OrderCreated, RoutingKeys.StockReserved];

describe('contrato de eventos (consumer Payment)', () => {
  it.each(consumed)('%s: acepta el ejemplo publicado', (key) => {
    const event = contractFixtures.valid(key);
    expect(decode(key, msg(event))).toEqual(event);
  });

  it.each(consumed)('%s: rechaza como permanente lo que rompe el contrato', (key) => {
    for (const { event } of contractFixtures.invalid(key))
      expect(() => decode(key, msg(event))).toThrow(PermanentError);
  });
});
