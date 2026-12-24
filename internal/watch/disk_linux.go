package watch

import (
	"fmt"
	"io"
	"os"

	"golang.org/x/sys/unix"
)

type folder struct {
	helper
	fd    int
	exact bool
}

// Open asks the file system that path is on. The command syncer has to run Serve for the same path.
func Open(path string, syncer ...string) (Disk, error) {
	fd, err := open(path)
	if err != nil {
		return nil, err
	}
	mounts, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	f := folder{fd: fd, exact: exact(string(mounts), path)}
	if !f.exact {
		if f.helper, err = startHelper(syncer); err != nil {
			return nil, err
		}
	}
	return f, nil
}

// Serve syncs the file system that path is on once for every byte asked, and answers with that byte.
func Serve(path string, asks io.Reader, answers io.Writer) error {
	fd, err := open(path)
	if err != nil {
		return err
	}
	return serve(func() error { return unix.Syncfs(fd) }, asks, answers)
}

func open(path string) (int, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return 0, fmt.Errorf("folder: %w", err)
	}
	return fd, nil
}

func (f folder) Room() (Room, error) {
	var s unix.Statfs_t
	if err := unix.Fstatfs(f.fd, &s); err != nil {
		return Room{}, fmt.Errorf("room: %w", err)
	}
	size := s.Frsize
	if size == 0 {
		size = s.Bsize
	}
	return Room{Free: int64(s.Bavail) * size, Files: int64(s.Ffree)}, nil
}

func (f folder) Written() int64 {
	if f.exact {
		return 0
	}
	io, _ := os.ReadFile("/sys/fs/cgroup/io.stat")
	memory, _ := os.ReadFile("/sys/fs/cgroup/memory.stat")
	return written(string(io), string(memory))
}
