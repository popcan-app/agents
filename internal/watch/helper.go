package watch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
)

// helper syncs in a process of its own: a process ends only after the kernel is done with its sync, and Run's has to
// end at once.
type helper struct {
	asks    io.Writer
	answers io.Reader
}

func startHelper(argv []string) (helper, error) {
	c := exec.CommandContext(context.Background(), argv[0], argv[1:]...)
	c.Env = []string{}
	asks, err := c.StdinPipe()
	if err != nil {
		return helper{}, err
	}
	answers, err := c.StdoutPipe()
	if err != nil {
		return helper{}, err
	}
	if err := c.Start(); err != nil {
		return helper{}, fmt.Errorf("helper: %w", err)
	}
	return helper{asks, answers}, nil
}

func (h helper) Sync() error {
	b := []byte{0}
	if _, err := h.asks.Write(b); err != nil {
		return err
	}
	_, err := io.ReadFull(h.answers, b)
	return err
}

func serve(sync func() error, asks io.Reader, answers io.Writer) error {
	b := []byte{0}
	for {
		if _, err := io.ReadFull(asks, b); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return err
		}
		if err := sync(); err != nil {
			return err
		}
		if _, err := answers.Write(b); err != nil {
			return err
		}
	}
}
