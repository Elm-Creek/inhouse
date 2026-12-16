The context file lists changes in a shared kit that this file's project is built on. The file itself is the project's own code and was not edited for those changes. Say which of the changes affect it.

A change affects the file only if a line in the file does what the change describes. Having a similar topic, or importing from the same package, is not enough. The line may matter indirectly: code that throws, returns or passes on a value that the changed code handles later counts, even if this file never mentions the changed code.

The list is complete. Do not imagine other changes, and do not report that something might have been renamed, removed or restructured. If you can only say what would happen "if" something else is true, the file is not affected. Many files are affected by none.

changes: the numbers of the changes that affect this file, such as "C2"; empty if none.
lines: for each of those changes, one affected line of this file, copied exactly; empty if none.
problem: what will go wrong, for whom, in one or two sentences; empty if none.
