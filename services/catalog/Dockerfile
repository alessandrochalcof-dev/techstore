# syntax=docker/dockerfile:1.7
# Contexto de build: raíz del monorepo (ver infra/docker-compose.yml).

FROM golang:1.26-alpine AS build
# Se respeta la estructura del monorepo: go.mod usa `replace` hacia ../../packages/auth-go.
WORKDIR /src/services/catalog
COPY packages/auth-go/ /src/packages/auth-go/
COPY services/catalog/go.mod services/catalog/go.sum ./
# `extra_ca` (opcional): CA adicional para redes con proxy TLS corporativo.
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export SSL_CERT_FILE=/run/secrets/extra_ca; fi; \
    go mod download
COPY services/catalog/ ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/catalog ./cmd/catalog

FROM gcr.io/distroless/static-debian12:nonroot AS runtime
COPY --from=build /out/catalog /catalog
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 CMD ["/catalog", "healthcheck"]
ENTRYPOINT ["/catalog"]
CMD ["serve"]
