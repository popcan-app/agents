# hold

`Exec` turns the process into a command that cannot take disk space without writing it. A system call filter answers "not supported" to `fallocate` and to every `ioctl` of the `X` family, and "no such call" to `io_uring` and to calls of another architecture. It holds for every child and cannot be taken off. The command runs at the lowest priority.

`hold_linux.go` is in `unsafe-allowlist.txt`: `prctl` takes the filter by its address, and `golang.org/x/sys` has no function for that.

A Go program needs a few threads to start. In a container whose process limit is used up it fails instead of running the command unheld.
