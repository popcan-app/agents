# watch

`Run` returns when the disk under a folder runs full, when too many files were made or when the time is over. The container ends with it, and with the container every process and the growth of its volumes.

It asks the file system itself, so a deleted file that is still open counts. ext4 and xfs know at once what was taken. Others, such as btrfs, say it late: there what the container wrote since the last sync counts as taken, and `Run` syncs when that grows. A sync may take long, and a process cannot end before its sync does, so another process does it (`Serve`), started before the first command.

When it cannot ask any more it returns too: a disk nobody watches is not left to the commands.
