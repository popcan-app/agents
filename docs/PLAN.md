# Plan

## Goals

- Run Popcan's skills in Bun, apart from the server and, as far as the kernel allows, from each other.
- Keep every decision in the server; keep this repository small enough to read.
- Give the same bundle bytes for the same commit, so the server can vendor them.

## Non-goals

- Deciding what a script may do, storing anything, or talking to the network.
- A sandbox inside one JavaScript realm.

## State

- The runner with protocols 1 and 2, the supervisor, the image without a shell, Landlock and the attacks against them, bundle sessions for skills with packages of their own (DECISIONS 14) and the shell image `images/shell` (DECISIONS 16) are done. Popcan pins both images by digest; packages are on there.
- Open: a first tagged release. Until then the images are built from `main`.

## Follow-ups

- A limit for `/tmp` per session, if one skill filling it turns out to matter.
