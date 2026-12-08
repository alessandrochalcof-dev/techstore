// Package seed crea el stock inicial de los productos del catálogo.
// Obtiene los productos por la API REST de catalog (cada servicio es dueño de su BD).
package seed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/techstore/inventory/internal/stock"
)

const DefaultStock = 25

// LowStock deja productos con poco stock para demostrar el caso "stock insuficiente".
var LowStock = map[string]int32{"GAM-SNY-PS5-SLIM": 1}

type catalogPage struct {
	Items []struct {
		ID  string `json:"id"`
		SKU string `json:"sku"`
	} `json:"items"`
	TotalPages int `json:"totalPages"`
}

// Stock inserta el stock que falte; devuelve (insertados, total de productos).
func Stock(ctx context.Context, store *stock.Store, catalogURL string) (int, int, error) {
	client := &http.Client{Timeout: 10 * time.Second}
	inserted, total := 0, 0
	for page := 1; ; page++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet,
			fmt.Sprintf("%s/api/products?page=%d&pageSize=100", catalogURL, page), nil)
		if err != nil {
			return 0, 0, err
		}
		res, err := client.Do(req)
		if err != nil {
			return 0, 0, fmt.Errorf("consultando catalog: %w", err)
		}
		var p catalogPage
		err = json.NewDecoder(res.Body).Decode(&p)
		res.Body.Close()
		if err != nil || res.StatusCode != http.StatusOK {
			return 0, 0, fmt.Errorf("respuesta de catalog inválida (status %d): %v", res.StatusCode, err)
		}
		for _, it := range p.Items {
			qty, ok := LowStock[it.SKU]
			if !ok {
				qty = DefaultStock
			}
			created, err := store.InsertIfMissing(ctx, it.ID, qty)
			if err != nil {
				return 0, 0, err
			}
			if created {
				inserted++
			}
			total++
		}
		if page >= p.TotalPages {
			// Un catálogo vacío significa que su seed aún no ha corrido: se devuelve error para
			// que quien lo lanza (el Job de Kubernetes) reintente, en vez de terminar sin stock.
			if total == 0 {
				return 0, 0, errors.New("el catálogo no tiene productos todavía (¿falta su seed?)")
			}
			return inserted, total, nil
		}
	}
}
