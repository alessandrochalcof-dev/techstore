package product

import (
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"strings"

	"github.com/techstore/catalog/internal/cache"
)

// Service aplica las reglas de negocio y la caché sobre el repositorio.
// Los fallos de Redis se registran pero no rompen la petición (la BD es la fuente de verdad).
type Service struct {
	repo  Repository
	cache cache.Cache
	log   *slog.Logger
}

func NewService(repo Repository, c cache.Cache, log *slog.Logger) *Service {
	return &Service{repo: repo, cache: c, log: log}
}

func productKey(id string) string { return "catalog:product:" + id }

func listKey(gen int64, q ListQuery) string {
	v := url.Values{}
	v.Set("q", strings.ToLower(q.Q))
	v.Set("category", q.Category)
	v.Set("page", fmt.Sprint(q.Page))
	v.Set("pageSize", fmt.Sprint(q.PageSize))
	return fmt.Sprintf("catalog:list:%d:%s", gen, v.Encode())
}

func (s *Service) List(ctx context.Context, q ListQuery) (Page, error) {
	q = q.Normalize()
	q.Q = strings.TrimSpace(q.Q)
	q.Category = strings.TrimSpace(q.Category)

	gen, err := s.cache.ListGeneration(ctx)
	cacheOK := s.warn(ctx, err, "leer generación de caché")
	key := listKey(gen, q)
	if cacheOK {
		var cached Page
		hit, err := s.cache.Get(ctx, key, &cached)
		if s.warn(ctx, err, "leer listado de caché") && hit {
			return cached, nil
		}
	}

	items, total, err := s.repo.List(ctx, q)
	if err != nil {
		return Page{}, err
	}
	page := Page{Items: items, Page: q.Page, PageSize: q.PageSize, Total: total,
		TotalPages: (total + q.PageSize - 1) / q.PageSize}
	if cacheOK {
		s.warn(ctx, s.cache.Set(ctx, key, page), "guardar listado en caché")
	}
	return page, nil
}

func (s *Service) Get(ctx context.Context, id string) (Product, error) {
	var p Product
	hit, err := s.cache.Get(ctx, productKey(id), &p)
	if s.warn(ctx, err, "leer producto de caché") && hit {
		return p, nil
	}
	p, err = s.repo.Get(ctx, id)
	if err != nil {
		return Product{}, err
	}
	s.warn(ctx, s.cache.Set(ctx, productKey(id), p), "guardar producto en caché")
	return p, nil
}

func (s *Service) Create(ctx context.Context, in Input) (Product, error) {
	p, err := s.repo.Create(ctx, normalize(in))
	if err != nil {
		return Product{}, err
	}
	s.invalidate(ctx, "")
	return p, nil
}

func (s *Service) Update(ctx context.Context, id string, in Input) (Product, error) {
	p, err := s.repo.Update(ctx, id, normalize(in))
	if err != nil {
		return Product{}, err
	}
	s.invalidate(ctx, id)
	return p, nil
}

func (s *Service) Delete(ctx context.Context, id string) error {
	if err := s.repo.Delete(ctx, id); err != nil {
		return err
	}
	s.invalidate(ctx, id)
	return nil
}

func (s *Service) Categories(ctx context.Context) ([]string, error) {
	return s.repo.Categories(ctx)
}

// invalidate borra el detalle (si hay id) y deja obsoletos todos los listados.
func (s *Service) invalidate(ctx context.Context, id string) {
	if id != "" {
		s.warn(ctx, s.cache.Delete(ctx, productKey(id)), "invalidar producto")
	}
	s.warn(ctx, s.cache.BumpListGeneration(ctx), "invalidar listados")
}

// warn registra un error de caché; devuelve true si no hubo error.
func (s *Service) warn(ctx context.Context, err error, what string) bool {
	if err != nil {
		s.log.WarnContext(ctx, "fallo de caché: "+what, "error", err)
		return false
	}
	return true
}

func normalize(in Input) Input {
	in.SKU = strings.ToUpper(strings.TrimSpace(in.SKU))
	in.Name = strings.TrimSpace(in.Name)
	in.Description = strings.TrimSpace(in.Description)
	in.Category = strings.ToLower(strings.TrimSpace(in.Category))
	in.Brand = strings.TrimSpace(in.Brand)
	in.ImageURL = strings.TrimSpace(in.ImageURL)
	return in
}
