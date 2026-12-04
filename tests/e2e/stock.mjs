// Utilidades compartidas por las pruebas e2e: elegir un producto con stock suficiente para que
// las compras repetidas de las pruebas no agoten siempre el mismo artículo.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { keycloakToken } from './keycloak.mjs';

const require = createRequire(import.meta.url);
const API = process.env.E2E_API_URL ?? 'https://localhost:8000/api';
const GRPC = process.env.E2E_GRPC_ADDR ?? 'localhost:9080';
const CA_FILE = fileURLToPath(new URL('../../infra/certs/ca.crt', import.meta.url));

/** Metadatos gRPC con el token de Keycloak (Kong e Inventory lo exigen). */
export async function authMetadata() {
  const md = new grpc.Metadata();
  md.set('authorization', `Bearer ${await keycloakToken()}`);
  return md;
}

/** Cliente gRPC de CheckStock a través de Kong (ruta de demostración). */
export function inventoryClient() {
  const def = protoLoader.loadSync(require.resolve('@techstore/contracts/proto/inventory.proto'), {
    keepCase: false,
    longs: Number,
    defaults: true,
  });
  const Ctor = grpc.loadPackageDefinition(def).techstore.inventory.v1.InventoryService;
  // Kong sirve gRPC con TLS: se valida con la CA local (infra/certs/ca.crt).
  return new Ctor(GRPC, grpc.credentials.createSsl(readFileSync(CA_FILE)));
}

/**
 * Producto con más unidades disponibles (al menos `min`), con precio menor que `maxPriceCents`
 * para no chocar con el límite del pago simulado.
 */
export async function productInStock({ min = 1, maxPriceCents = 100000, exclude = [] } = {}) {
  const res = await fetch(`${API}/products?pageSize=100`);
  const { items } = await res.json();
  const candidates = items.filter((p) => p.priceCents <= maxPriceCents && !exclude.includes(p.id));
  const client = inventoryClient();
  const md = await authMetadata();
  try {
    const stock = await new Promise((resolve, reject) =>
      client.CheckStock(
        { items: candidates.map((p) => ({ productId: p.id, quantity: 1 })) },
        md,
        (err, r) => (err ? reject(err) : resolve(r.items)),
      ),
    );
    const available = new Map(stock.map((s) => [s.productId, s.available]));
    const best = candidates
      .map((p) => ({ ...p, available: available.get(p.id) ?? 0 }))
      .sort((a, b) => b.available - a.available)[0];
    if (!best || best.available < min)
      throw new Error(`Ningún producto con ${min} uds. (¿make seed?)`);
    return best;
  } finally {
    client.close();
  }
}
