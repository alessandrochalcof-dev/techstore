// Package config carga la configuración desde variables de entorno.
package config

import (
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/techstore/authgo"
)

type Config struct {
	GRPCPort string
	HTTPPort string
	// Certificado y llave TLS de gRPC y de HTTP /health y /metrics (obligatorios: nada va en claro).
	GRPCTLSCert string
	GRPCTLSKey  string
	DatabaseURL string
	// Aplicar migraciones al arrancar (DB_MIGRATIONS_RUN, true por defecto).
	MigrateOnStart bool
	AMQPURL        string
	Exchange       string
	RetryDelays    []time.Duration
	CatalogURL     string
	// Validación de tokens de Keycloak en gRPC (KEYCLOAK_JWKS_URL, KEYCLOAK_ISSUER, KEYCLOAK_AUDIENCE).
	Auth     authgo.Config
	LogLevel string
}

func Load() (Config, error) {
	c := Config{
		GRPCPort:    getenv("GRPC_PORT", "50051"),
		HTTPPort:    getenv("HTTP_PORT", "8081"),
		GRPCTLSCert: os.Getenv("GRPC_TLS_CERT"),
		GRPCTLSKey:  os.Getenv("GRPC_TLS_KEY"),
		AMQPURL:     os.Getenv("AMQP_URL"),
		Exchange:    getenv("RABBITMQ_EXCHANGE", "techstore.events"),
		CatalogURL:  getenv("CATALOG_URL", "http://catalog:8080"),
		LogLevel:    getenv("LOG_LEVEL", "info"),
	}
	if c.GRPCTLSCert == "" || c.GRPCTLSKey == "" {
		return c, fmt.Errorf("faltan GRPC_TLS_CERT y GRPC_TLS_KEY (gRPC solo con TLS)")
	}
	delays, err := parseDelays(getenv("RETRY_DELAYS", "1s,5s,25s"))
	if err != nil {
		return c, err
	}
	c.RetryDelays = delays

	if c.DatabaseURL, err = DatabaseURLFromEnv(); err != nil {
		return c, err
	}
	// En Kubernetes las migraciones las aplica un Job (comando `migrate`) antes de desplegar.
	c.MigrateOnStart = os.Getenv("DB_MIGRATIONS_RUN") != "false"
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

// DatabaseURLFromEnv devuelve la URL de PostgreSQL (DATABASE_URL o DB_HOST/DB_USER/DB_PASSWORD/
// DB_NAME). Es lo único que necesita el comando `migrate`.
func DatabaseURLFromEnv() (string, error) {
	if u := os.Getenv("DATABASE_URL"); u != "" {
		return u, nil
	}
	host, user, pass, name := os.Getenv("DB_HOST"), os.Getenv("DB_USER"), os.Getenv("DB_PASSWORD"), os.Getenv("DB_NAME")
	if host == "" || user == "" || pass == "" || name == "" {
		return "", fmt.Errorf("faltan DATABASE_URL o DB_HOST/DB_USER/DB_PASSWORD/DB_NAME")
	}
	return postgresURL(user, pass, host, getenv("DB_PORT", "5432"), name)
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// postgresURL arma la URL de pgx con TLS: DB_SSLMODE (verify-full por defecto; disable solo
// en pruebas) y DB_SSLROOTCERT, la CA con la que se valida el certificado y el nombre del host.
func postgresURL(user, pass, host, port, name string) (string, error) {
	mode := getenv("DB_SSLMODE", "verify-full")
	q := url.Values{"sslmode": {mode}}
	switch mode {
	case "disable":
	case "verify-full":
		ca := os.Getenv("DB_SSLROOTCERT")
		if ca == "" {
			return "", fmt.Errorf("falta DB_SSLROOTCERT (CA de PostgreSQL) con DB_SSLMODE=verify-full")
		}
		q.Set("sslrootcert", ca)
	default:
		return "", fmt.Errorf("DB_SSLMODE inválido: %q (usa verify-full o disable)", mode)
	}
	u := url.URL{Scheme: "postgres", User: url.UserPassword(user, pass), Host: host + ":" + port, Path: "/" + name, RawQuery: q.Encode()}
	return u.String(), nil
}
