import { Inject, Injectable } from '@nestjs/common';
import { AppConfig, CONFIG } from '../config';

export interface CatalogProduct {
  id: string;
  name: string;
  priceCents: number;
}

export class CatalogUnavailableError extends Error {}

/** Cliente REST del Catalog Service: el precio se toma del catálogo, nunca del cliente. */
@Injectable()
export class CatalogClient {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /** Devuelve el producto o null si no existe. */
  async getProduct(id: string, correlationId: string): Promise<CatalogProduct | null> {
    let res: Response;
    try {
      res = await fetch(`${this.config.catalogUrl}/api/products/${id}`, {
        headers: { 'x-correlation-id': correlationId },
        signal: AbortSignal.timeout(3000),
      });
    } catch (err) {
      throw new CatalogUnavailableError((err as Error).message);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new CatalogUnavailableError(`catalog respondió ${res.status}`);
    const p = (await res.json()) as CatalogProduct;
    return { id: p.id, name: p.name, priceCents: p.priceCents };
  }
}
