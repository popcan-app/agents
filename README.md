# agents

The runtime of [Popcan](https://popcan.app)'s skills: small TypeScript programs that drive Android phones on your own server. Each run of a skill is a separate [Bun](https://bun.sh) process with no network and no access to the phones; it can only ask the Popcan server, which decides.

- [`packages/runner`](packages/runner): runs one session of one skill
- [`packages/supervisor`](packages/supervisor): runs up to 32 of them over one pair of streams
- `ghcr.io/popcan-app/agents`: the image with both, for `linux/amd64` and `linux/arm64`
- `ghcr.io/popcan-app/agents:shell-main`: another image ([`images/shell`](images/shell)), a shell with Bun, ripgrep and `tsc` that Popcan gives external agents beside their draft; no skill runs in it

## Running the image

The server talks to the supervisor over the container's standard input and output:

```sh
podman run --rm -i --network none --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777,size=256m \
  --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 1024 --memory 2g ghcr.io/popcan-app/agents:main
```

The container is the wall between scripts and the server; run it with all of these flags. It needs no mounts, no environment variables and no privileges, and ends when its input closes.

## What is isolated and what is not

All sessions share one container and one user. Between them stand, in this order:

- **Landlock**, where the kernel has it: a session reads and writes only its own folder, cannot open TCP connections or look into other processes, and from Landlock ABI 6 (Linux 6.12) cannot send them signals.
- **A system call filter**: a session cannot change the limits or the priority of other processes, watch `/tmp` for names or leave shared memory behind.
- **An unreadable Bun binary**: the kernel then keeps the memory, pipes and environment of every process in the image closed to the others, without Landlock too.
- **Closed modules**: files, child processes, native code, workers and the like are taken away before a skill's code runs. This stops accidents and simple attacks; it is not a wall, and the others do not rely on it.

Not isolated:

- On a kernel without Landlock a script that gets past the closed modules can read, change and delete the files of other sessions and end them. Below ABI 6 it can still end them. The supervisor says so on its standard error when it starts.
- CPU, the space in `/tmp`, the number of processes and the container's total memory are shared: one script can slow the others down or make them fail.
- Process numbers and the names of running programs are visible on a kernel without Landlock.
- A hole in Bun, the Linux kernel or the container engine is outside what this repository can close.

The server never trusts a session, so none of this grants a script a capability it was not given. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the details.

## Developing

```sh
mise install
mise exec -- make check   # needs popcan-app/formula checked out beside this repository
mise exec -- make it      # builds the images and attacks them; needs Docker
```

## Licence

[Apache-2.0](LICENSE). Third-party parts are listed in [NOTICE](NOTICE). Contributions are accepted under the terms in [CONTRIBUTING.md](CONTRIBUTING.md).
