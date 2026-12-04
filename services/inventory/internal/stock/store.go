// Package stock gestiona existencias y reservas por pedido en Postgres.
package stock

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrInvalidItems = errors.New("ítems inválidos")

type Item struct {
	ProductID string
	Quantity  int32
}

type Availability struct {
	ProductID string
	Requested int32
	Available int32
}

type ReserveResult struct {
	Reserved bool
	Reason   string
}

type Store struct{ db *pgxpool.Pool }

func NewStore(db *pgxpool.Pool) *Store { return &Store{db: db} }

func (s *Store) DB() *pgxpool.Pool { return s.db }

// merge agrupa ítems repetidos y los ordena por producto (orden fijo de bloqueo: evita deadlocks).
func merge(items []Item) ([]Item, error) {
	if len(items) == 0 {
		return nil, ErrInvalidItems
	}
	sum := map[string]int32{}
	for _, it := range items {
		if it.ProductID == "" || it.Quantity <= 0 {
			return nil, ErrInvalidItems
		}
		sum[it.ProductID] += it.Quantity
	}
	out := make([]Item, 0, len(sum))
	for id, q := range sum {
		out = append(out, Item{ProductID: id, Quantity: q})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ProductID < out[j].ProductID })
	return out, nil
}

func ids(items []Item) []string {
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.ProductID
	}
	return out
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func availableByID(ctx context.Context, q querier, sql string, items []Item) (map[string]int32, error) {
	rows, err := q.Query(ctx, sql, ids(items))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int32{}
	for rows.Next() {
		var id string
		var avail int32
		if err := rows.Scan(&id, &avail); err != nil {
			return nil, err
		}
		out[id] = avail
	}
	return out, rows.Err()
}

// Check indica si hay stock para todos los ítems, sin reservar.
func (s *Store) Check(ctx context.Context, items []Item) ([]Availability, bool, error) {
	merged, err := merge(items)
	if err != nil {
		return nil, false, err
	}
	avail, err := availableByID(ctx, s.db,
		"SELECT product_id::text, available FROM stock WHERE product_id = ANY($1::uuid[])", merged)
	if err != nil {
		return nil, false, err
	}
	ok := true
	out := make([]Availability, len(merged))
	for i, it := range merged {
		out[i] = Availability{ProductID: it.ProductID, Requested: it.Quantity, Available: avail[it.ProductID]}
		if avail[it.ProductID] < it.Quantity {
			ok = false
		}
	}
	return out, ok, nil
}

// Reserve reserva en su propia transacción.
func (s *Store) Reserve(ctx context.Context, orderID string, items []Item) (ReserveResult, error) {
	var res ReserveResult
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var err error
		res, err = ReserveTx(ctx, tx, orderID, items)
		return err
	})
	return res, err
}

// ReserveTx reserva todo o nada dentro de tx. Idempotente por orderID.
func ReserveTx(ctx context.Context, tx pgx.Tx, orderID string, items []Item) (ReserveResult, error) {
	merged, err := merge(items)
	if err != nil {
		return ReserveResult{}, err
	}
	var existing string
	err = tx.QueryRow(ctx, "SELECT status FROM reservations WHERE order_id = $1 LIMIT 1", orderID).Scan(&existing)
	switch {
	case err == nil && existing == "RESERVED":
		return ReserveResult{Reserved: true}, nil
	case err == nil:
		return ReserveResult{Reason: "la reserva del pedido ya fue liberada"}, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return ReserveResult{}, err
	}

	avail, err := availableByID(ctx, tx, `SELECT product_id::text, available FROM stock
		WHERE product_id = ANY($1::uuid[]) ORDER BY product_id FOR UPDATE`, merged)
	if err != nil {
		return ReserveResult{}, err
	}
	for _, it := range merged {
		a, found := avail[it.ProductID]
		if !found {
			return ReserveResult{Reason: fmt.Sprintf("producto %s sin registro de stock", it.ProductID)}, nil
		}
		if a < it.Quantity {
			return ReserveResult{Reason: fmt.Sprintf("stock insuficiente para %s: pedidos %d, disponibles %d",
				it.ProductID, it.Quantity, a)}, nil
		}
	}
	for _, it := range merged {
		if _, err := tx.Exec(ctx, `UPDATE stock SET available = available - $2, reserved = reserved + $2,
			updated_at = now() WHERE product_id = $1`, it.ProductID, it.Quantity); err != nil {
			return ReserveResult{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO reservations (order_id, product_id, quantity, status)
			VALUES ($1, $2, $3, 'RESERVED')`, orderID, it.ProductID, it.Quantity); err != nil {
			return ReserveResult{}, err
		}
	}
	return ReserveResult{Reserved: true}, nil
}

// Release devuelve al disponible lo reservado por el pedido (compensación).
// Idempotente: true si había algo que liberar.
func (s *Store) Release(ctx context.Context, orderID string) (bool, error) {
	return s.settle(ctx, orderID, "RELEASED", `UPDATE stock SET available = available + $2,
		reserved = reserved - $2, updated_at = now() WHERE product_id = $1`)
}

// Commit consolida la reserva de un pedido pagado: las unidades dejan de estar reservadas
// (ya vendidas). Idempotente: true si había algo que consolidar.
func (s *Store) Commit(ctx context.Context, orderID string) (bool, error) {
	return s.settle(ctx, orderID, "COMMITTED", `UPDATE stock SET reserved = reserved - $2,
		updated_at = now() WHERE product_id = $1`)
}

// settle cierra las reservas RESERVED del pedido con `status` y ajusta el stock con `stockSQL`.
func (s *Store) settle(ctx context.Context, orderID, status, stockSQL string) (bool, error) {
	changed := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE reservations SET status = $2, updated_at = now()
			WHERE order_id = $1 AND status = 'RESERVED' RETURNING product_id::text, quantity`, orderID, status)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Item, error) {
			var it Item
			return it, r.Scan(&it.ProductID, &it.Quantity)
		})
		if err != nil {
			return err
		}
		for _, it := range items {
			if _, err := tx.Exec(ctx, stockSQL, it.ProductID, it.Quantity); err != nil {
				return err
			}
		}
		changed = len(items) > 0
		return nil
	})
	return changed, err
}

// InsertIfMissing fija el stock disponible inicial de un producto si no existe (lo usa el seed).
func (s *Store) InsertIfMissing(ctx context.Context, productID string, available int32) (bool, error) {
	tag, err := s.db.Exec(ctx, `INSERT INTO stock (product_id, available) VALUES ($1, $2)
		ON CONFLICT (product_id) DO NOTHING`, productID, available)
	return tag.RowsAffected() == 1, err
}
