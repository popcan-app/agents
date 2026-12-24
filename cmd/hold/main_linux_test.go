package main

import (
	"errors"
	"math"
	"os"
	"strconv"
	"testing"

	"github.com/popcan-app/agents/internal/watch"
)

func TestMain(m *testing.M) {
	if len(os.Args) == 3 && os.Args[1] == "--sync" {
		main()
	}
	os.Exit(m.Run())
}

func TestRun(t *testing.T) {
	t.Parallel()
	huge := strconv.FormatInt(math.MaxInt64, 10)
	for _, c := range []struct {
		name string
		args []string
		code int
		err  error
	}{
		{"nothing to run", nil, 1, nil},
		{"no such command", []string{"no-such-command"}, 1, nil},
		{"a limit is missing", []string{"--watch", "/", "1", "1", "1"}, 1, nil},
		{"no such folder", []string{"--watch", "/no/such/folder", "1", "1", "1", "1"}, 1, nil},
		{"the disk is below the floor", []string{"--watch", t.TempDir(), huge, huge, huge, "60"}, 3, watch.ErrFull},
		{"the time is over", []string{"--watch", t.TempDir(), "0", huge, huge, "0"}, 4, watch.ErrOver},
	} {
		if code, err := run(c.args); code != c.code || err == nil || c.err != nil && !errors.Is(err, c.err) {
			t.Errorf("%s: %d %v", c.name, code, err)
		}
	}
}
