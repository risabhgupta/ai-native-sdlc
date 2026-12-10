---
name: debugging
description: Finds and fixes the root cause of failing tests, CI checks or confirmed review findings. Used by the steps that repair code after verification failed.
---

# Debugging

Most failed fixes treat the place where the error appears instead of where it starts.

## Find the cause

1. Read the whole output. Start with the first failure, because later ones often follow from it. Use the exact message, file and line.
2. Open the code at that point and follow the wrong value backwards, through its callers, to where it first becomes wrong. That is where the fix belongs.
3. Compare with something similar that works, and list the differences.
4. State the cause in one sentence that explains every symptom, including what still passes. If it does not explain them all, keep looking.

Consider what is common but easy to miss: a wrong import or file name, a changed signature with an old caller, state shared between tests, order of asynchronous work, a difference between this environment and the test environment.

## Fix it

- Change only what the cause requires. Several speculative changes at once hide which one mattered.
- Look for the same mistake elsewhere, and fix it there too if it is the same cause.
- Add a unit test that fails without the fix, when none of the existing ones would have caught it.
- A longer timeout, a retry, a wider catch or a looser assertion is a fix only if you can say why the cause lies there.
- Change an existing test only if the plan changed the behaviour it describes, and say so in the summary.

## When earlier attempts failed

Read what was tried and what happened. The same failure as before means the assumed cause was wrong, so do not refine that fix: start again from the output. A different failure means there was progress, or that the fix broke something. Find out which.

After two failed attempts, doubt the approach. Reread the criterion and the design, and consider replacing the part that keeps failing.
