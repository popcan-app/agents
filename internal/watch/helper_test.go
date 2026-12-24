package watch

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestAnotherProcessSyncs(t *testing.T) {
	t.Parallel()
	h, err := startHelper([]string{"cat"})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := h.Sync(); err != nil {
			t.Error(err)
		}
	}
	if h, err = startHelper([]string{"false"}); err != nil {
		t.Fatal(err)
	}
	if h.Sync() == nil {
		t.Error("nobody synced")
	}
	if _, err := startHelper([]string{"/no/such/program"}); err == nil {
		t.Error("there is none")
	}
}

func TestServe(t *testing.T) {
	t.Parallel()
	broken := errors.New("broken")
	for _, c := range []struct {
		sync error
		want int
	}{{nil, 3}, {broken, 0}} {
		var answers bytes.Buffer
		err := serve(func() error { return c.sync }, strings.NewReader("abc"), &answers)
		if !errors.Is(err, c.sync) || answers.Len() != c.want {
			t.Error(err, answers.Len())
		}
	}
}
