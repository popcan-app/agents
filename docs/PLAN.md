# Plan

## Goals

- Run Popcan's skills in Bun, apart from the server and, as far as the kernel allows, from each other.
- Keep every decision in the server; keep this repository small enough to read.
- Give the same bundle bytes for the same commit, so the server can vendor them.

## Non-goals

- Deciding what a script may do, storing anything, or talking to the network.
- A sandbox inside one JavaScript realm.

## Phases

1. Runner with protocol 1, supervisor, tests: done. Protocol 2 (widget modules: sources, actions, hooks, links, capture, drawings): done; the server adopts it in popcan.
2. Image without a shell, Landlock, attacks against it, licence texts: done.
3. First release from GitHub Actions: open, waits for the GitHub repository.
4. Skills with packages of their own: the server resolves, vets and fetches them, a bundle session of the supervisor bundles them without a network, and the runner imports them from that bundle only (DECISIONS 14). Off on the server until the owner turns it on.
5. A shell for external agents: a second image, `images/shell` (DECISIONS 16). The agent CLIs themselves stay in containers of popcan and never come here.

## Follow-ups

- Run `make it` on a native amd64 machine: the image workflow does it on every push.
- A limit for `/tmp` per session, if one skill filling it turns out to matter.
