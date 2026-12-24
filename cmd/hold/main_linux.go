package main

import (
	"errors"
	"fmt"
	"os"

	"github.com/popcan-app/agents/internal/hold"
	"github.com/popcan-app/agents/internal/watch"
)

func main() {
	code, err := run(os.Args[1:])
	if err == nil {
		os.Exit(code)
	}
	fmt.Fprintln(os.Stderr, "hold:", err)
	os.Exit(code)
}

func run(args []string) (int, error) {
	switch {
	case len(args) == 0:
		return 1, errors.New("no command")
	case args[0] == "--sync" && len(args) == 2:
		if err := watch.Serve(args[1], os.Stdin, os.Stdout); err != nil {
			return 1, err
		}
		return 0, nil
	case args[0] != "--watch":
		return 1, hold.Exec(args)
	}
	folder, limits, err := watch.Parse(args[1:])
	if err != nil {
		return 1, err
	}
	disk, err := watch.Open(folder, "/proc/self/exe", "--sync", folder)
	if err != nil {
		return 1, err
	}
	switch err = watch.Run(disk, limits); {
	case errors.Is(err, watch.ErrFull):
		return 3, err
	case errors.Is(err, watch.ErrOver):
		return 4, err
	}
	return 1, err
}
