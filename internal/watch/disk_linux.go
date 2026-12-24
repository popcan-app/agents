package watch

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

type folder struct {
	fd    int
	exact bool
}

// Open asks the file system that path is on.
func Open(path string) (Disk, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, fmt.Errorf("folder: %w", err)
	}
	mounts, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	return folder{fd: fd, exact: exact(string(mounts), path)}, nil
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

func (f folder) Sync() error { return unix.Syncfs(f.fd) }
