// Utilidades compartidas por las pruebas e2e: elegir un producto con stock suficiente para que
// las compras repetidas de las pruebas no agoten siempre el mismo artículo.
import { createRequire } from 'node:module';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

const require = createRequire(import.meta.url);
const API = process.env.E2E_API_URL ?? 'http://localhost:8000/api';
const GRPC = process.env.E2E_GRPC_ADDR ?? 'localhost:9080';

/** Cliente gRPC de CheckStock a través de Kong (ruta de demostración). */
export function inventoryClient() {
  const def = protoLoader.loadSync(require.resolve('@techstore/contracts/proto/inventory.proto'), {
    keepCase: false,
    longs: Number,
    defaults: true,
  });
  const Ctor = grpc.loadPackageDefinition(def).techstore.inventory.v1.InventoryService;
  return new Ctor(GRPC, grpc.credentials.createInsecure());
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
  try {
    const stock = await new Promise((resolve, reject) =>
      client.CheckStock(
        { items: candidates.map((p) => ({ productId: p.id, quantity: 1 })) },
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
