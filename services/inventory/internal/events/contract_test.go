package events

// Prueba de contrato: Inventory consume y produce eventos según packages/contracts
// (fixtures y JSON Schema exportados desde los esquemas zod).

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/techstore/inventory/internal/stock"
)

var contractsDir = filepath.Join("..", "..", "..", "..", "packages", "contracts")

func readContract(t *testing.T, parts ...string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(append([]string{contractsDir}, parts...)...))
	if err != nil {
		t.Fatalf("leyendo contrato: %v", err)
	}
	return b
}

type invalidCase struct {
	Name  string          `json:"name"`
	Event json.RawMessage `json:"event"`
}

func invalidCases(t *testing.T, key string) []invalidCase {
	var cases []invalidCase
	if err := json.Unmarshal(readContract(t, "fixtures", "invalid", key+".v1.json"), &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

func TestContractConsumesOrderCreated(t *testing.T) {
	_, p, err := DecodeOrderCreated(readContract(t, "fixtures", "valid", "order.created.v1.json"))
	if err != nil {
		t.Fatalf("el ejemplo publicado debe aceptarse: %v", err)
	}
	if len(p.Items) != 1 || p.Items[0].Quantity != 2 || p.Total != 3998 {
		t.Fatalf("payload mal decodificado: %+v", p)
	}
	for _, c := range invalidCases(t, OrderCreated) {
		if _, _, err := DecodeOrderCreated(c.Event); err == nil {
			t.Errorf("%s: debía rechazarse", c.Name)
		}
	}
}

func TestContractConsumesPaymentEvents(t *testing.T) {
	for _, key := range []string{PaymentApproved, PaymentFailed} {
		id, err := decodeOrderID(readContract(t, "fixtures", "valid", key+".v1.json"), key)
		if err != nil || id != "11111111-1111-4111-8111-111111111111" {
			t.Fatalf("%s: ejemplo publicado rechazado: %v", key, err)
		}
		for _, c := range invalidCases(t, key) {
			if _, err := decodeOrderID(c.Event, key); err == nil {
				t.Errorf("%s / %s: debía rechazarse", key, c.Name)
			}
		}
	}
}

func TestContractProducesStockEvents(t *testing.T) {
	_, p, err := DecodeOrderCreated(readContract(t, "fixtures", "valid", "order.created.v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, res := range []stock.ReserveResult{{Reserved: true}, {Reserved: false, Reason: "stock insuficiente"}} {
		env, err := ResultEvent("corr", p, res)
		if err != nil {
			t.Fatal(err)
		}
		c := jsonschema.NewCompiler()
		var doc any
		if err := json.Unmarshal(readContract(t, "schemas", env.Type+".v1.json"), &doc); err != nil {
			t.Fatal(err)
		}
		if err := c.AddResource("schema.json", doc); err != nil {
			t.Fatal(err)
		}
		schema, err := c.Compile("schema.json")
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(env)
		var inst any
		_ = json.Unmarshal(raw, &inst)
		if err := schema.Validate(inst); err != nil {
			t.Errorf("%s no cumple el esquema: %v", env.Type, err)
		}
	}
}
