This is one file's diff from an upstream project that we have forked. Say what changed and what our own code must be checked for. Use only the diff, and do not guess at changes that are not shown. If something seems to be missing because it would be in another file, do not claim it was removed.

effect: one sentence for someone who has not seen the diff, saying what our own unedited code or deployment will now do differently. Start with the code it applies to, named exactly, for example "Code that calls formatPrice() without a currency now throws". Describe the result at run time, including what a user would see if the diff shows it. Leave it empty if existing code keeps working the same.
importance:
- high = effect is not empty, and it is an error, a lost feature, wrong output, or a change to security or data access.
- medium = effect is not empty, but the difference is small or only happens in rare cases.
- A new lint rule or check that runs on our own code, or new code that rejects settings we may already have, is medium even when the file is new.
- low = effect is empty. This includes new files and options that existing code does not use yet, refactoring, equivalent syntax such as z.string().email() becoming z.email(), examples, formatting, and changes that only fix upstream's own code.
Our dependency versions match upstream's. Most files are low. When unsure between two ratings, choose the lower one and say why in the summary.
fork_checks: at most 3 concrete things to search for in our own code; empty if there are none.
evidence: one changed line, copied exactly from the diff, that best supports the rating.
