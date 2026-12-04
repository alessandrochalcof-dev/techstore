# syntax=docker/dockerfile:1.7
# Contexto de build: raíz del monorepo (ver infra/docker-compose.yml).

FROM golang:1.26-alpine AS build
# Se respeta la estructura del monorepo: go.mod usa `replace` hacia ../../packages/auth-go.
WORKDIR /src/services/inventory
COPY packages/auth-go/ /src/packages/auth-go/
COPY services/inventory/go.mod services/inventory/go.sum ./
# `extra_ca` (opcional): CA adicional para redes con proxy TLS corporativo.
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export SSL_CERT_FILE=/run/secrets/extra_ca; fi; \
    go mod download
COPY services/inventory/ ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/inventory ./cmd/inventory

FROM gcr.io/distroless/static-debian12:nonroot AS runtime
COPY --from=build /out/inventory /inventory
EXPOSE 50051 8081
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 CMD ["/inventory", "healthcheck"]
ENTRYPOINT ["/inventory"]
CMD ["serve"]
