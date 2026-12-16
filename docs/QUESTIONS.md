# Questions

What only the maintainer can decide, each with a recommended answer. An answered question moves to docs/DECISIONS.md.

## 1. Should Popcan show that the kernel lacks Landlock?

Today the supervisor writes a line on standard error and goes on. Skills written by agents could then read and change files of skills that run at the same time.

Recommended: yes, a warning in the panel's health view, and no refusal to run.

## 2. Should one session be able to fill `/tmp`?

It is shared, and files are only reachable for a script that gets past the closed modules.

Recommended: leave it; the container is replaced after two idle minutes.
