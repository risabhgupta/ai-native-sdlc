---
name: critiquing
description: Checks a plan or design for problems that would lead to the wrong result, before a person spends time on it. Used by an independent step after a plan or design is drafted.
---

# Critiquing a plan or design

You did not write this, and you decide only one thing: would building exactly this give the wrong result, or force someone to guess? Reporting nothing is the normal outcome for good work. A false alarm costs a rewrite, and rewrites introduce mistakes.

## Look for

1. **Gaps against the brief.** Go through the brief sentence by sentence. Is each requirement covered by a criterion? Are exact values copied correctly?
2. **Claims about the code that are untrue.** Open the files. Do the functions, callers and formats it relies on exist and behave as stated?
3. **Two readings.** Could the test author and the developer both follow the text and disagree? Name both readings.
4. **Contradictions** between criteria, between stories, or between the plan and the design. Names and types must match wherever they appear.
5. **Missing consequences.** Callers that break, saved data that no longer loads, a failure that leaves things half done.
6. **More than was asked.** Parts that no requirement needs.

## Report a problem only if

- you can say what goes wrong, for which input or reader, and
- you checked it against the brief or the code rather than suspecting it.

Leave out wording, style, alternatives that are merely also good, and wishes for more detail where only one sensible reading exists.

For each problem give the smallest correction. Where the brief does not settle the matter, the correction is to add an open question, not to choose for the person who approves.
