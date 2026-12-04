// Package grpcserver implementa InventoryService (inventory.proto) sobre stock.Store.
package grpcserver

import (
	"context"
	"errors"
	"log/slog"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	inventoryv1 "github.com/techstore/inventory/gen/inventory/v1"
	"github.com/techstore/inventory/internal/logx"
	"github.com/techstore/inventory/internal/stock"
)

type Server struct {
	inventoryv1.UnimplementedInventoryServiceServer
	store *stock.Store
	log   *slog.Logger
}

func New(store *stock.Store, log *slog.Logger) *Server { return &Server{store: store, log: log} }

func toItems(in []*inventoryv1.StockItem) ([]stock.Item, error) {
	out := make([]stock.Item, 0, len(in))
	for _, it := range in {
		if _, err := uuid.Parse(it.GetProductId()); err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "product_id inválido: %q", it.GetProductId())
		}
		out = append(out, stock.Item{ProductID: it.GetProductId(), Quantity: it.GetQuantity()})
	}
	return out, nil
}

func (s *Server) mapErr(ctx context.Context, err error) error {
	if errors.Is(err, stock.ErrInvalidItems) {
		return status.Error(codes.InvalidArgument, "se requiere al menos un ítem con cantidad > 0")
	}
	s.log.ErrorContext(ctx, "error gRPC", "error", err)
	return status.Error(codes.Internal, "error interno")
}

func (s *Server) CheckStock(ctx context.Context, req *inventoryv1.CheckStockRequest) (*inventoryv1.CheckStockResponse, error) {
	items, err := toItems(req.GetItems())
	if err != nil {
		return nil, err
	}
	avail, ok, err := s.store.Check(ctx, items)
	if err != nil {
		return nil, s.mapErr(ctx, err)
	}
	res := &inventoryv1.CheckStockResponse{Available: ok}
	for _, a := range avail {
		res.Items = append(res.Items, &inventoryv1.ItemAvailability{
			ProductId: a.ProductID, Requested: a.Requested, Available: a.Available})
	}
	return res, nil
}

func (s *Server) ReserveStock(ctx context.Context, req *inventoryv1.ReserveStockRequest) (*inventoryv1.ReserveStockResponse, error) {
	if _, err := uuid.Parse(req.GetOrderId()); err != nil {
		return nil, status.Error(codes.InvalidArgument, "order_id inválido")
	}
	items, err := toItems(req.GetItems())
	if err != nil {
		return nil, err
	}
	res, err := s.store.Reserve(ctx, req.GetOrderId(), items)
	if err != nil {
		return nil, s.mapErr(ctx, err)
	}
	return &inventoryv1.ReserveStockResponse{Reserved: res.Reserved, Reason: res.Reason}, nil
}

func (s *Server) ReleaseStock(ctx context.Context, req *inventoryv1.ReleaseStockRequest) (*inventoryv1.ReleaseStockResponse, error) {
	if _, err := uuid.Parse(req.GetOrderId()); err != nil {
		return nil, status.Error(codes.InvalidArgument, "order_id inválido")
	}
	released, err := s.store.Release(ctx, req.GetOrderId())
	if err != nil {
		return nil, s.mapErr(ctx, err)
	}
	return &inventoryv1.ReleaseStockResponse{Released: released}, nil
}

// LoggingInterceptor toma x-correlation-id de los metadatos y registra cada llamada en JSON.
func LoggingInterceptor(log *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, h grpc.UnaryHandler) (any, error) {
		if md, ok := metadata.FromIncomingContext(ctx); ok {
			if v := md.Get("x-correlation-id"); len(v) > 0 {
				ctx = logx.WithCorrelationID(ctx, v[0])
			}
		}
		res, err := h(ctx, req)
		log.InfoContext(ctx, "grpc call", "method", info.FullMethod, "code", status.Code(err).String())
		return res, err
	}
}
