import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { AppConfig, CONFIG } from '../config';

export interface StockItem {
  productId: string;
  quantity: number;
}

export interface CheckStockResult {
  available: boolean;
  items: { productId: string; requested: number; available: number }[];
}

type CheckStockFn = (
  req: { items: StockItem[] },
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  cb: (err: grpc.ServiceError | null, res: CheckStockResult) => void,
) => void;

/** Ruta del .proto compartido en packages/contracts (fuente única del contrato gRPC). */
export const INVENTORY_PROTO = require.resolve('@techstore/contracts/proto/inventory.proto');

/** Cliente gRPC de InventoryService (llamada síncrona del flujo de compra). */
@Injectable()
export class InventoryClient implements OnModuleInit, OnModuleDestroy {
  private readonly client: grpc.Client & { CheckStock: CheckStockFn };

  constructor(@Inject(CONFIG) config: AppConfig) {
    const definition = protoLoader.loadSync(INVENTORY_PROTO, {
      keepCase: false,
      longs: Number,
      enums: String,
      defaults: true,
    });
    const pkg = grpc.loadPackageDefinition(definition) as unknown as {
      techstore: { inventory: { v1: { InventoryService: grpc.ServiceClientConstructor } } };
    };
    const Ctor = pkg.techstore.inventory.v1.InventoryService;
    // TLS validando la CA y que el certificado sea del host de INVENTORY_GRPC_URL.
    const credentials =
      config.inventoryGrpcCa === null
        ? grpc.credentials.createInsecure()
        : grpc.credentials.createSsl(Buffer.from(config.inventoryGrpcCa));
    this.client = new Ctor(
      config.inventoryGrpcUrl,
      credentials,
    ) as unknown as InventoryClient['client'];
  }

  /**
   * Abre el canal (DNS, TCP y TLS) antes de que el servicio empiece a escuchar: sin esto la
   * conexión se establece con la primera compra, que puede agotar su plazo de 3 s en un proceso
   * recién arrancado. Si Inventory no responde a tiempo el servicio arranca igual.
   */
  onModuleInit(): Promise<void> {
    return new Promise((resolve) => this.client.waitForReady(Date.now() + 5000, () => resolve()));
  }

  /** `accessToken`: el token de Keycloak del usuario; Inventory lo exige en cada llamada gRPC. */
  checkStock(
    items: StockItem[],
    correlationId: string,
    accessToken: string,
    timeoutMs = 3000,
  ): Promise<CheckStockResult> {
    const metadata = new grpc.Metadata();
    metadata.set('x-correlation-id', correlationId);
    metadata.set('authorization', `Bearer ${accessToken}`);
    return new Promise((resolve, reject) =>
      this.client.CheckStock(
        { items },
        metadata,
        { deadline: Date.now() + timeoutMs },
        (err, res) => (err ? reject(err) : resolve(res)),
      ),
    );
  }

  onModuleDestroy() {
    this.client.close();
  }
}
