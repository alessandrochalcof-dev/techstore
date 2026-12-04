CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE products (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sku         varchar(64)  NOT NULL UNIQUE,
    name        varchar(200) NOT NULL,
    description text         NOT NULL DEFAULT '',
    category    varchar(64)  NOT NULL,
    brand       varchar(100) NOT NULL,
    price_cents integer      NOT NULL CHECK (price_cents >= 0),
    image_url   varchar(500) NOT NULL DEFAULT '',
    created_at  timestamptz  NOT NULL DEFAULT now(),
    updated_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX idx_products_category ON products (category);
CREATE INDEX idx_products_created_at ON products (created_at DESC, id);
-- Búsqueda por texto parcial (ILIKE) acelerada con trigramas.
CREATE INDEX idx_products_search_trgm ON products
    USING gin ((name || ' ' || brand || ' ' || description) gin_trgm_ops);
