# 3. Apply saved plans through a journal

**Status:** accepted, 2026-12-29

An installer that agents and CI can run needs an approval that means something, and it must not leave a project half changed.

**Plans are files.** `plan` writes nothing to the project. `apply` takes the saved plan, works out the changes again from the current files, and refuses if they differ. Approving a plan therefore approves exact bytes at exact paths. There is no `--yes` flag that installs whatever is found at that moment.

**The lock is the commit point.** Files are staged, a journal is written, files are replaced by atomic renames, and the lock is written last. Recovery compares the lock on disk with the journal to decide whether to finish or undo. The tests kill the process after every step.

**The lock is untrusted input.** It arrives with a cloned repository. Every path must be inside a host's skills folder, and scripts, hooks and similar are looked for in the actual bytes again before they are written.

**Limits.** Checks happen immediately before each write, but another program running as the same user could still swap a folder in between. Durability after a power cut depends on the filesystem. Windows does not allow syncing a folder.
