Report the same errors on every run of a large project, whatever the number of worker threads.

Worker threads reused what they had learned from one file while checking the next, so the errors in projects such as valibot, zod and type-fest changed with the way the files were scheduled.
