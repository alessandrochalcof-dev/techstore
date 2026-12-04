// Package cache implementa la caché de productos en Redis.
//
// Detalle: clave catalog:product:{id}. Listados: catalog:list:{gen}:{query}, donde {gen} es un
// contador que se incrementa en cada escritura; así se invalidan todos los listados a la vez
// sin recorrer claves (las antiguas expiran por TTL).
package cache

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/redis/go-redis/v9"
)

// Cache es el puerto que usa el Service. get devuelve ok=false si no hay entrada.
type Cache interface {
	Get(ctx context.Context, key string, dst any) (bool, error)
	Set(ctx context.Context, key string, v any) error
	Delete(ctx context.Context, keys ...string) error
	ListGeneration(ctx context.Context) (int64, error)
	BumpListGeneration(ctx context.Context) error
}

const genKey = "catalog:list:gen"

type Redis struct {
	rdb *redis.Client
	ttl time.Duration
}

func NewRedis(rdb *redis.Client, ttl time.Duration) *Redis { return &Redis{rdb: rdb, ttl: ttl} }

func (c *Redis) Get(ctx context.Context, key string, dst any) (bool, error) {
	b, err := c.rdb.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, json.Unmarshal(b, dst)
}

func (c *Redis) Set(ctx context.Context, key string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.rdb.Set(ctx, key, b, c.ttl).Err()
}

func (c *Redis) Delete(ctx context.Context, keys ...string) error {
	return c.rdb.Del(ctx, keys...).Err()
}

func (c *Redis) ListGeneration(ctx context.Context) (int64, error) {
	n, err := c.rdb.Get(ctx, genKey).Int64()
	if errors.Is(err, redis.Nil) {
		return 0, nil
	}
	return n, err
}

func (c *Redis) BumpListGeneration(ctx context.Context) error {
	return c.rdb.Incr(ctx, genKey).Err()
}
