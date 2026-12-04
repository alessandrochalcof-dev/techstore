// Package config carga la configuración desde variables de entorno.
package config

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

type Config struct {
	Port        string
	DatabaseURL string
	RedisAddr   string
	RedisPass   string
	JWTSecret   string
	JWTIssuer   string
	CacheTTL    time.Duration
	LogLevel    string
}

func Load() (Config, error) {
	c := Config{
		Port:      getenv("PORT", "8080"),
		RedisAddr: getenv("REDIS_ADDR", "localhost:6379"),
		RedisPass: os.Getenv("REDIS_PASSWORD"),
		JWTSecret: os.Getenv("JWT_SECRET"),
		JWTIssuer: getenv("JWT_ISSUER", "techstore-auth"),
		LogLevel:  getenv("LOG_LEVEL", "info"),
	}
	ttl, err := strconv.Atoi(getenv("CACHE_TTL_SECONDS", "300"))
	if err != nil || ttl <= 0 {
		return c, fmt.Errorf("CACHE_TTL_SECONDS inválido")
	}
	c.CacheTTL = time.Duration(ttl) * time.Second

	c.DatabaseURL = os.Getenv("DATABASE_URL")
	if c.DatabaseURL == "" {
		host, user, pass, name := os.Getenv("DB_HOST"), os.Getenv("DB_USER"), os.Getenv("DB_PASSWORD"), os.Getenv("DB_NAME")
		if host == "" || user == "" || pass == "" || name == "" {
			return c, fmt.Errorf("faltan DATABASE_URL o DB_HOST/DB_USER/DB_PASSWORD/DB_NAME")
		}
		c.DatabaseURL = fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=disable", user, pass, host, getenv("DB_PORT", "5432"), name)
	}
	if c.JWTSecret == "" {
		return c, fmt.Errorf("falta JWT_SECRET")
	}
	return c, nil
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
