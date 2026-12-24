# hold

The program of the shell image that guards the host's disk, installed as `/usr/local/bin/hold`. Popcan calls it in two ways:

- `hold <command> [argument...]` becomes the command, at the lowest priority and under the filter of [`internal/hold`](../../internal/hold). Every command in the container starts like this.
- `hold --watch <folder> <floor> <disk> <files> <seconds>` is the container's main process and runs [`internal/watch`](../../internal/watch). It ends, and the container with it, with 3 when the disk runs full, with 4 when the time is over and with 1 when it cannot tell. On a file system that says late what was taken it starts itself once more as `hold --sync <folder>`, which syncs when asked.

The image gives it the mode 0711: a program its user cannot read is closed by the kernel to that user's other processes, so none takes it over before the filter holds.
