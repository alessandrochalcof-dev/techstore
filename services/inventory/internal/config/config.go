// Package config carga la configuración desde variables de entorno.
package config

import (
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/techstore/authgo"
)

type Config struct {
	GRPCPort    string
	HTTPPort    string
	DatabaseURL string
	AMQPURL     string
	Exchange    string
	RetryDelays []time.Duration
	CatalogURL  string
	// Validación de tokens de Keycloak en gRPC (KEYCLOAK_JWKS_URL, KEYCLOAK_ISSUER, KEYCLOAK_AUDIENCE).
	Auth     authgo.Config
	LogLevel string
}

func Load() (Config, error) {
	c := Config{
		GRPCPort:   getenv("GRPC_PORT", "50051"),
		HTTPPort:   getenv("HTTP_PORT", "8081"),
		AMQPURL:    os.Getenv("AMQP_URL"),
		Exchange:   getenv("RABBITMQ_EXCHANGE", "techstore.events"),
		CatalogURL: getenv("CATALOG_URL", "http://catalog:8080"),
		LogLevel:   getenv("LOG_LEVEL", "info"),
	}
	delays, err := parseDelays(getenv("RETRY_DELAYS", "1s,5s,25s"))
	if err != nil {
		return c, err
	}
	c.RetryDelays = delays

	c.DatabaseURL = os.Getenv("DATABASE_URL")
	if c.DatabaseURL == "" {
		host, user, pass, name := os.Getenv("DB_HOST"), os.Getenv("DB_USER"), os.Getenv("DB_PASSWORD"), os.Getenv("DB_NAME")
		if host == "" || user == "" || pass == "" || name == "" {
			return c, fmt.Errorf("faltan DATABASE_URL o DB_HOST/DB_USER/DB_PASSWORD/DB_NAME")
		}
		c.DatabaseURL = fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=disable", user, pass, host, getenv("DB_PORT", "5432"), name)
	}
	if c.AMQPURL == "" {
		return c, fmt.Errorf("falta AMQP_URL")
	}
	if c.Auth, err = authgo.ConfigFromEnv(); err != nil {
		return c, err
	}
	return c, nil
}

// parseDelays convierte "1s,5s,25s" en la secuencia de esperas de los reintentos.
func parseDelays(s string) ([]time.Duration, error) {
	var out []time.Duration
	for _, part := range strings.Split(s, ",") {
		d, err := time.ParseDuration(strings.TrimSpace(part))
		if err != nil || d <= 0 {
			return nil, fmt.Errorf("RETRY_DELAYS inválido: %q", s)
		}
		out = append(out, d)
	}
	return out, nil
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
