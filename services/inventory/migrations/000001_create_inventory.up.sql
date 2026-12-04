CREATE TABLE stock (
    product_id uuid PRIMARY KEY,
    available  integer     NOT NULL CHECK (available >= 0),
    reserved   integer     NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reservations (
    order_id   uuid        NOT NULL,
    product_id uuid        NOT NULL REFERENCES stock (product_id),
    quantity   integer     NOT NULL CHECK (quantity > 0),
    status     varchar(16) NOT NULL CHECK (status IN ('RESERVED', 'RELEASED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (order_id, product_id)
);

-- Idempotencia del consumer: un evento entrante se procesa una sola vez. Se guarda el evento
-- resultante para volver a publicarlo si el mensaje se reentrega tras el commit.
CREATE TABLE processed_events (
    event_id           uuid PRIMARY KEY,
    routing_key        varchar(64) NOT NULL,
    result_routing_key varchar(64) NOT NULL,
    result_body        jsonb       NOT NULL,
    processed_at       timestamptz NOT NULL DEFAULT now()
);
