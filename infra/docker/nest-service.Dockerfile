# syntax=docker/dockerfile:1.7
# Imagen multi-stage común a los servicios NestJS del monorepo.
# Uso: docker build -f infra/docker/nest-service.Dockerfile --build-arg SERVICE=order .
# Contexto de build: raíz del monorepo. `extra_ca` (secreto opcional): CA adicional para
# redes con proxy TLS corporativo.

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

# 1) Dependencias (capa cacheable: solo cambia con los manifests)
FROM base AS deps
ARG SERVICE
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/nest-common/package.json packages/nest-common/
COPY packages/auth-nest/package.json packages/auth-nest/
COPY services/${SERVICE}/package.json services/${SERVICE}/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile --filter "@techstore/${SERVICE}..."

# 2) Build (servicio + paquetes del workspace) y empaquetado con dependencias de producción
FROM deps AS build
ARG SERVICE
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/nest-common packages/nest-common
COPY packages/auth-nest packages/auth-nest
COPY services/${SERVICE} services/${SERVICE}
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter "@techstore/${SERVICE}..." build \
 && pnpm --filter "@techstore/${SERVICE}" deploy --prod --legacy /out \
 && cp -r services/${SERVICE}/dist /out/dist

# 3) Imagen final mínima, sin root
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
# El servicio solo necesita `node`: se quitan npm, npx, corepack y yarn (y sus dependencias, que
# es donde Trivy encuentra vulnerabilidades) y se actualizan los paquetes del sistema.
RUN apk upgrade --no-cache  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack            /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
# HTTPS a localhost (SAN del certificado), validado con la CA de NODE_EXTRA_CA_CERTS.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('https://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
