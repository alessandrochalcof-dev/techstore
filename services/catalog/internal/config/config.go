// Package config carga la configuración desde variables de entorno.
package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"time"

	"github.com/techstore/authgo"
)

type Config struct {
	Port string
	// Certificado y llave del servidor HTTPS (obligatorios: catalog solo sirve HTTPS).
	TLSCert     string
	TLSKey      string
	DatabaseURL string
	RedisAddr   string
	RedisPass   string
	// Validación de tokens de Keycloak (KEYCLOAK_JWKS_URL, KEYCLOAK_ISSUER, KEYCLOAK_AUDIENCE).
	Auth     authgo.Config
	CacheTTL time.Duration
	LogLevel string
}

func Load() (Config, error) {
	c := Config{
		Port:      getenv("PORT", "8080"),
		TLSCert:   os.Getenv("TLS_CERT"),
		TLSKey:    os.Getenv("TLS_KEY"),
		RedisAddr: getenv("REDIS_ADDR", "localhost:6379"),
		RedisPass: os.Getenv("REDIS_PASSWORD"),
		LogLevel:  getenv("LOG_LEVEL", "info"),
	}
	if c.TLSCert == "" || c.TLSKey == "" {
		return c, fmt.Errorf("faltan TLS_CERT y TLS_KEY (catalog solo sirve HTTPS)")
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
		if c.DatabaseURL, err = postgresURL(user, pass, host, getenv("DB_PORT", "5432"), name); err != nil {
			return c, err
		}
	}
	if c.Auth, err = authgo.ConfigFromEnv(); err != nil {
		return c, err
	}
	return c, nil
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
