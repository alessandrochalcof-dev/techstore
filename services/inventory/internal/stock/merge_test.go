package stock

import (
	"errors"
	"testing"
)

func TestMergeGroupsAndSorts(t *testing.T) {
	got, err := merge([]Item{{"b", 1}, {"a", 2}, {"b", 3}})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != (Item{"a", 2}) || got[1] != (Item{"b", 4}) {
		t.Fatalf("merge incorrecto: %+v", got)
	}
}

func TestMergeRejectsInvalid(t *testing.T) {
	for _, items := range [][]Item{nil, {{"a", 0}}, {{"", 1}}, {{"a", -1}}} {
		if _, err := merge(items); !errors.Is(err, ErrInvalidItems) {
			t.Errorf("merge(%v): se esperaba ErrInvalidItems, got %v", items, err)
		}
	}
}
