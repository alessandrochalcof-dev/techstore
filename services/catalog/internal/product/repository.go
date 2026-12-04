package product

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository es el puerto de persistencia que usa el Service.
type Repository interface {
	List(ctx context.Context, q ListQuery) ([]Product, int, error)
	Get(ctx context.Context, id string) (Product, error)
	Create(ctx context.Context, in Input) (Product, error)
	Update(ctx context.Context, id string, in Input) (Product, error)
	Delete(ctx context.Context, id string) error
	Categories(ctx context.Context) ([]string, error)
}

type PgRepository struct{ db *pgxpool.Pool }

func NewPgRepository(db *pgxpool.Pool) *PgRepository { return &PgRepository{db: db} }

const columns = `id, sku, name, description, category, brand, price_cents, image_url, created_at, updated_at`

func scan(row pgx.Row) (Product, error) {
	var p Product
	err := row.Scan(&p.ID, &p.SKU, &p.Name, &p.Description, &p.Category, &p.Brand,
		&p.PriceCents, &p.ImageURL, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrNotFound
	}
	return p, err
}

func (r *PgRepository) List(ctx context.Context, q ListQuery) ([]Product, int, error) {
	var where []string
	var args []any
	if q.Q != "" {
		args = append(args, "%"+escapeLike(q.Q)+"%")
		where = append(where, fmt.Sprintf("(name || ' ' || brand || ' ' || description) ILIKE $%d", len(args)))
	}
	if q.Category != "" {
		args = append(args, q.Category)
		where = append(where, fmt.Sprintf("category = $%d", len(args)))
	}
	cond := ""
	if len(where) > 0 {
		cond = " WHERE " + strings.Join(where, " AND ")
	}

	var total int
	if err := r.db.QueryRow(ctx, "SELECT count(*) FROM products"+cond, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	args = append(args, q.PageSize, (q.Page-1)*q.PageSize)
	sql := fmt.Sprintf("SELECT %s FROM products%s ORDER BY created_at DESC, id LIMIT $%d OFFSET $%d",
		columns, cond, len(args)-1, len(args))
	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []Product{}
	for rows.Next() {
		p, err := scan(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, p)
	}
	return items, total, rows.Err()
}

func (r *PgRepository) Get(ctx context.Context, id string) (Product, error) {
	return scan(r.db.QueryRow(ctx, "SELECT "+columns+" FROM products WHERE id = $1", id))
}

func (r *PgRepository) Create(ctx context.Context, in Input) (Product, error) {
	p, err := scan(r.db.QueryRow(ctx, `
		INSERT INTO products (sku, name, description, category, brand, price_cents, image_url)
		VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING `+columns,
		in.SKU, in.Name, in.Description, in.Category, in.Brand, in.PriceCents, in.ImageURL))
	return p, mapErr(err)
}

func (r *PgRepository) Update(ctx context.Context, id string, in Input) (Product, error) {
	p, err := scan(r.db.QueryRow(ctx, `
		UPDATE products SET sku=$2, name=$3, description=$4, category=$5, brand=$6,
		       price_cents=$7, image_url=$8, updated_at=now()
		WHERE id = $1 RETURNING `+columns,
		id, in.SKU, in.Name, in.Description, in.Category, in.Brand, in.PriceCents, in.ImageURL))
	return p, mapErr(err)
}

func (r *PgRepository) Delete(ctx context.Context, id string) error {
	tag, err := r.db.Exec(ctx, "DELETE FROM products WHERE id = $1", id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (r *PgRepository) Categories(ctx context.Context) ([]string, error) {
	rows, err := r.db.Query(ctx, "SELECT DISTINCT category FROM products ORDER BY category")
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

func mapErr(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrDuplicateSKU
	}
	return err
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
