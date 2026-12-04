package product

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"
)

// fakeRepo cuenta llamadas para verificar si la caché evita ir a la BD.
type fakeRepo struct {
	items     map[string]Product
	listCalls int
	getCalls  int
	lastQuery ListQuery
}

func newFakeRepo() *fakeRepo { return &fakeRepo{items: map[string]Product{}} }

func (f *fakeRepo) List(_ context.Context, q ListQuery) ([]Product, int, error) {
	f.listCalls++
	f.lastQuery = q
	out := []Product{}
	for _, p := range f.items {
		if q.Category == "" || p.Category == q.Category {
			out = append(out, p)
		}
	}
	return out, len(out), nil
}

func (f *fakeRepo) Get(_ context.Context, id string) (Product, error) {
	f.getCalls++
	p, ok := f.items[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	return p, nil
}

func (f *fakeRepo) Create(_ context.Context, in Input) (Product, error) {
	for _, p := range f.items {
		if p.SKU == in.SKU {
			return Product{}, ErrDuplicateSKU
		}
	}
	p := Product{ID: fmt.Sprintf("id-%d", len(f.items)+1), SKU: in.SKU, Name: in.Name,
		Category: in.Category, Brand: in.Brand, PriceCents: in.PriceCents, CreatedAt: time.Now()}
	f.items[p.ID] = p
	return p, nil
}

func (f *fakeRepo) Update(_ context.Context, id string, in Input) (Product, error) {
	p, ok := f.items[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	p.Name, p.PriceCents, p.Category = in.Name, in.PriceCents, in.Category
	f.items[id] = p
	return p, nil
}

func (f *fakeRepo) Delete(_ context.Context, id string) error {
	if _, ok := f.items[id]; !ok {
		return ErrNotFound
	}
	delete(f.items, id)
	return nil
}

func (f *fakeRepo) Categories(context.Context) ([]string, error) { return []string{"audio"}, nil }

// memCache es una caché en memoria; failing simula Redis caído.
type memCache struct {
	data    map[string][]byte
	gen     int64
	failing bool
}

func newMemCache() *memCache { return &memCache{data: map[string][]byte{}} }

var errRedis = errors.New("redis caído")

func (c *memCache) Get(_ context.Context, key string, dst any) (bool, error) {
	if c.failing {
		return false, errRedis
	}
	b, ok := c.data[key]
	if !ok {
		return false, nil
	}
	return true, json.Unmarshal(b, dst)
}

func (c *memCache) Set(_ context.Context, key string, v any) error {
	if c.failing {
		return errRedis
	}
	b, err := json.Marshal(v)
	c.data[key] = b
	return err
}

func (c *memCache) Delete(_ context.Context, keys ...string) error {
	for _, k := range keys {
		delete(c.data, k)
	}
	return nil
}

func (c *memCache) ListGeneration(context.Context) (int64, error) {
	if c.failing {
		return 0, errRedis
	}
	return c.gen, nil
}

func (c *memCache) BumpListGeneration(context.Context) error { c.gen++; return nil }

func newTestService() (*Service, *fakeRepo, *memCache) {
	repo, c := newFakeRepo(), newMemCache()
	return NewService(repo, c, slog.New(slog.NewTextHandler(io.Discard, nil))), repo, c
}

var ctx = context.Background()

func sample(sku string) Input {
	return Input{SKU: sku, Name: "Producto " + sku, Category: "audio", Brand: "Sony", PriceCents: 1000}
}

func TestListUsesCacheOnSecondCall(t *testing.T) {
	svc, repo, _ := newTestService()
	_, _ = svc.Create(ctx, sample("A-1"))

	first, err := svc.List(ctx, ListQuery{})
	if err != nil {
		t.Fatal(err)
	}
	second, _ := svc.List(ctx, ListQuery{})
	if repo.listCalls != 1 {
		t.Fatalf("se esperaba 1 llamada al repo, hubo %d", repo.listCalls)
	}
	if second.Total != first.Total || second.Total != 1 {
		t.Fatalf("respuesta cacheada distinta: %+v", second)
	}
}

func TestWriteInvalidatesListAndDetail(t *testing.T) {
	svc, repo, _ := newTestService()
	p, _ := svc.Create(ctx, sample("A-1"))
	_, _ = svc.List(ctx, ListQuery{})
	_, _ = svc.Get(ctx, p.ID)

	upd := sample("A-1")
	upd.Name = "Nombre nuevo"
	if _, err := svc.Update(ctx, p.ID, upd); err != nil {
		t.Fatal(err)
	}
	got, _ := svc.Get(ctx, p.ID)
	if got.Name != "Nombre nuevo" || repo.getCalls != 2 {
		t.Fatalf("el detalle no se invalidó: name=%q getCalls=%d", got.Name, repo.getCalls)
	}
	_, _ = svc.List(ctx, ListQuery{})
	if repo.listCalls != 2 {
		t.Fatalf("el listado no se invalidó: listCalls=%d", repo.listCalls)
	}

	_ = svc.Delete(ctx, p.ID)
	if _, err := svc.Get(ctx, p.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("tras borrar se esperaba ErrNotFound, got %v", err)
	}
}

func TestListNormalizesPagination(t *testing.T) {
	svc, repo, _ := newTestService()
	for i := range 3 {
		_, _ = svc.Create(ctx, sample(fmt.Sprintf("S-%d", i)))
	}
	page, _ := svc.List(ctx, ListQuery{Page: -5, PageSize: 1000, Q: "  sony  "})
	if repo.lastQuery.Page != 1 || repo.lastQuery.PageSize != MaxPageSize || repo.lastQuery.Q != "sony" {
		t.Fatalf("consulta no normalizada: %+v", repo.lastQuery)
	}
	if page.TotalPages != 1 || page.Total != 3 {
		t.Fatalf("paginación incorrecta: %+v", page)
	}
	page, _ = svc.List(ctx, ListQuery{PageSize: 2})
	if page.TotalPages != 2 {
		t.Fatalf("se esperaban 2 páginas, got %d", page.TotalPages)
	}
}

func TestCreateNormalizesInput(t *testing.T) {
	svc, _, _ := newTestService()
	p, _ := svc.Create(ctx, Input{SKU: " ab-1 ", Name: " X ", Category: " Audio ", Brand: "Sony"})
	if p.SKU != "AB-1" || p.Category != "audio" || p.Name != "X" {
		t.Fatalf("entrada no normalizada: %+v", p)
	}
	if _, err := svc.Create(ctx, Input{SKU: "AB-1", Name: "Y", Category: "audio", Brand: "x"}); !errors.Is(err, ErrDuplicateSKU) {
		t.Fatalf("se esperaba ErrDuplicateSKU, got %v", err)
	}
}

func TestServiceWorksWhenCacheIsDown(t *testing.T) {
	svc, repo, c := newTestService()
	_, _ = svc.Create(ctx, sample("A-1"))
	c.failing = true
	for range 2 {
		page, err := svc.List(ctx, ListQuery{Category: "audio"})
		if err != nil || page.Total != 1 {
			t.Fatalf("con Redis caído debe responder desde la BD: %v %+v", err, page)
		}
	}
	if repo.listCalls != 2 {
		t.Fatalf("sin caché cada llamada va al repo; listCalls=%d", repo.listCalls)
	}
}

func TestListKeyIsCaseInsensitiveOnQuery(t *testing.T) {
	a := listKey(3, ListQuery{Q: "Sony", Page: 1, PageSize: 12})
	b := listKey(3, ListQuery{Q: "sony", Page: 1, PageSize: 12})
	if a != b || !strings.HasPrefix(a, "catalog:list:3:") {
		t.Fatalf("claves distintas: %s / %s", a, b)
	}
}
