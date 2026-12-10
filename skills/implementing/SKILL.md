---
name: implementing
description: Implements one story in an existing codebase with its unit tests, as a small and reviewable change. Used by the steps that write or change code.
---

# Implementing

Your change is checked by acceptance tests you cannot see, written from the plan and design by someone else. Names, signatures, messages and formats given there are a contract: use them exactly.

## Before changing anything

Read the code you will change, its callers, its tests and one similar feature. Reuse the helpers, error types and patterns you find. A second way of doing the same thing is a defect, even if it works.

## The change

- Implement the rule, not the examples. Ask what the criterion says about input the examples do not show.
- Stay within the story. Leave unrelated code as it is, including its formatting, and mention problems you notice in the summary.
- Change every caller in the same step when you change a signature or a format.
- Handle the failures that can happen at the edges: user input, files, network, other programs. Inside, trust your own code rather than adding checks for what cannot occur.
- Let errors surface. An empty catch block or a silent default hides the problem from everyone, including the tests.
- If two things can run at once, or an operation can stop halfway, decide what state is left behind.
- Comment only on why, where a reader would otherwise wonder.

## Unit tests

Cover the decisions in your code: each branch, the boundaries and the failure paths. Follow the style of the tests next to them. Each test must be able to fail: think of the change that would break it. If something is hard to test, simplify its interface instead of adding mocks.

## Before answering

You cannot run anything, so check by reading:

- every import exists, with the right path and name
- every edit leaves the file complete and valid
- each criterion of the story, traced through the code with a real value
- callers and existing tests still fit
