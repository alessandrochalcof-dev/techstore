// Package product contiene el dominio de productos: modelo, repositorio, servicio y handlers HTTP.
package product

import (
	"errors"
	"time"
)

var (
	ErrNotFound     = errors.New("producto no encontrado")
	ErrDuplicateSKU = errors.New("ya existe un producto con ese SKU")
)

type Product struct {
	ID          string    `json:"id"`
	SKU         string    `json:"sku"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Category    string    `json:"category"`
	Brand       string    `json:"brand"`
	PriceCents  int       `json:"priceCents"`
	ImageURL    string    `json:"imageUrl"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Input es el cuerpo de creación y edición (PUT reemplaza el recurso completo).
type Input struct {
	SKU         string `json:"sku" validate:"required,min=3,max=64"`
	Name        string `json:"name" validate:"required,min=2,max=200"`
	Description string `json:"description" validate:"max=5000"`
	Category    string `json:"category" validate:"required,min=2,max=64"`
	Brand       string `json:"brand" validate:"required,min=1,max=100"`
	PriceCents  int    `json:"priceCents" validate:"gte=0,lte=100000000"`
	ImageURL    string `json:"imageUrl" validate:"omitempty,url,max=500"`
}

type ListQuery struct {
	Q        string
	Category string
	Page     int
	PageSize int
}

const (
	DefaultPageSize = 12
	MaxPageSize     = 100
)

// Normalize aplica valores por defecto y límites de paginación.
func (q ListQuery) Normalize() ListQuery {
	if q.Page < 1 {
		q.Page = 1
	}
	if q.PageSize < 1 {
		q.PageSize = DefaultPageSize
	}
	if q.PageSize > MaxPageSize {
		q.PageSize = MaxPageSize
	}
	return q
}

type Page struct {
	Items      []Product `json:"items"`
	Page       int       `json:"page"`
	PageSize   int       `json:"pageSize"`
	Total      int       `json:"total"`
	TotalPages int       `json:"totalPages"`
}
