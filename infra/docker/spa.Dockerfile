# syntax=docker/dockerfile:1.7
# Imagen común de los microfrontends: build con webpack y servidor estático nginx.
# Uso: docker build -f infra/docker/spa.Dockerfile --build-arg APP=shell .
# Las URLs públicas (Kong y remotes) se fijan en build porque las resuelve el navegador.

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS deps
ARG APP
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ui/package.json packages/ui/
COPY packages/session/package.json packages/session/
COPY apps/${APP}/package.json apps/${APP}/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile --filter "@techstore/${APP}..."

FROM deps AS build
ARG APP
ARG API_URL=https://localhost/api
ARG SHELL_URL=https://localhost
ARG MFE_CATALOG_URL=https://localhost/mfe/catalog
ARG MFE_CART_URL=https://localhost/mfe/cart
ARG MFE_ORDERS_URL=https://localhost/mfe/orders
ARG KEYCLOAK_REALM_URL=https://localhost:8180/realms/techstore
ENV KEYCLOAK_REALM_URL=${KEYCLOAK_REALM_URL} API_URL=${API_URL} SHELL_URL=${SHELL_URL} MFE_CATALOG_URL=${MFE_CATALOG_URL} \
    MFE_CART_URL=${MFE_CART_URL} MFE_ORDERS_URL=${MFE_ORDERS_URL}
COPY tsconfig.base.json ./
COPY packages/ui packages/ui
COPY packages/session packages/session
COPY apps/${APP} apps/${APP}
RUN pnpm --filter "@techstore/${APP}" build && mv apps/${APP}/dist /out

FROM nginx:1.27-alpine AS runtime
# Parches de seguridad de los paquetes de Alpine publicados después de la imagen base.
RUN apk upgrade --no-cache
COPY infra/nginx/spa.conf /etc/nginx/conf.d/default.conf
COPY --from=build /out /usr/share/nginx/html
# Solo HTTPS (el WAF valida este certificado con la CA local); certificado montado en runtime.
EXPOSE 8443
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD curl -fsS --cacert /etc/techstore/tls/ca.crt https://localhost:8443/health || exit 1
