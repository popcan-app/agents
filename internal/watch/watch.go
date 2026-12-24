package watch

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	pause    = 20 * time.Millisecond
	syncAt   = 256 << 20
	settled  = 32 << 20
	syncings = 4
)

var (
	ErrFull = errors.New("the disk runs full")
	ErrOver = errors.New("the time is over")

	errLimits = errors.New("--watch needs a folder and four numbers")
)

// Limits are the bytes that stay free, the bytes and files that may go, and the time all may take.
type Limits struct {
	Floor, Disk, Files int64
	Time               time.Duration
}

// Room is how many bytes and files a disk still takes.
type Room struct{ Free, Files int64 }

type Disk interface {
	Room() (Room, error)
	// Written is what was written and may be missing in Room. It is 0 for a disk that knows at once.
	Written() int64
	Sync() error
}

func Parse(args []string) (string, Limits, error) {
	if len(args) != 5 {
		return "", Limits{}, errLimits
	}
	var n [4]int64
	for i := range n {
		v, err := strconv.ParseInt(args[i+1], 10, 64)
		if err != nil || v < 0 {
			return "", Limits{}, errLimits
		}
		n[i] = v
	}
	return args[0], Limits{Floor: n[0], Disk: n[1], Files: n[2], Time: time.Duration(n[3]) * time.Second}, nil
}

type synced struct {
	written, free int64
	err           error
}

func settle(d Disk) synced {
	var at int64
	for range syncings {
		at = d.Written()
		if err := d.Sync(); err != nil {
			return synced{err: fmt.Errorf("sync: %w", err)}
		}
		if d.Written()-at < settled {
			break
		}
	}
	room, err := d.Room()
	return synced{written: at, free: room.Free, err: err}
}

func Run(d Disk, l Limits) error {
	first, err := d.Room()
	if err != nil {
		return err
	}
	base, mark, asked := first.Free, d.Written(), false
	ask, answers := make(chan struct{}, 1), make(chan synced, 1)
	defer close(ask)
	go func() {
		for range ask {
			answers <- settle(d)
		}
	}()
	for end := time.Now().Add(l.Time); time.Now().Before(end); time.Sleep(pause) {
		select {
		case s := <-answers:
			if s.err != nil {
				return s.err
			}
			mark, base, asked = s.written, s.free, false
		default:
		}
		late := max(0, d.Written()-mark)
		now, err := d.Room()
		if err != nil {
			return err
		}
		free := min(now.Free, base-late)
		if free < l.Floor || first.Free-free > l.Disk || first.Files-now.Files > l.Files {
			return ErrFull
		}
		if late > syncAt && !asked {
			ask <- struct{}{}
			asked = true
		}
	}
	return ErrOver
}

// exact says whether the file system mounted at folder counts what was taken at once.
func exact(mounts, folder string) bool {
	for line := range strings.Lines(mounts) {
		mount, rest, _ := strings.Cut(line, " - ")
		m, kind := strings.Fields(mount), strings.Fields(rest)
		if len(m) < 5 || len(kind) == 0 || m[4] != folder {
			continue
		}
		switch kind[0] {
		case "ext2", "ext3", "ext4", "xfs":
			return true
		}
		return false
	}
	return false
}

// written adds what the busiest disk took, as one write passes several of them, to what still waits in memory.
func written(io, memory string) int64 {
	var disk, waiting int64
	for f := range strings.FieldsSeq(io) {
		if v, ok := strings.CutPrefix(f, "wbytes="); ok {
			n, _ := strconv.ParseInt(v, 10, 64)
			disk = max(disk, n)
		}
	}
	for line := range strings.Lines(memory) {
		if f := strings.Fields(line); len(f) == 2 && (f[0] == "file_dirty" || f[0] == "file_writeback") {
			n, _ := strconv.ParseInt(f[1], 10, 64)
			waiting += n
		}
	}
	return disk + waiting
}
