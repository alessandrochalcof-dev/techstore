package observability

import amqp "github.com/rabbitmq/amqp091-go"

// AMQPCarrier adapta las cabeceras de un mensaje AMQP a propagation.TextMapCarrier
// (traceparent/tracestate viajan junto a x-correlation-id).
type AMQPCarrier amqp.Table

func (c AMQPCarrier) Get(key string) string {
	switch v := c[key].(type) {
	case string:
		return v
	case []byte:
		return string(v)
	}
	return ""
}

func (c AMQPCarrier) Set(key, value string) { c[key] = value }

func (c AMQPCarrier) Keys() []string {
	keys := make([]string, 0, len(c))
	for k := range c {
		keys = append(keys, k)
	}
	return keys
}
