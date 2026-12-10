---
name: writing-pull-requests
description: Writes the title, description and release notes of a pull request from its diff and review. Used by the delivery step.
---

# Writing pull requests

The reader decides whether to merge, and in a year someone searches the history to learn why the code is like this. Acceptance criteria, test results and open findings are added below your text, so do not repeat them.

## Title

One instruction that says what the change does and where: "Keep to-do items in order of priority". Not "Fix bug", "Updates" or "Phase 1".

## Summary

- Begin with the problem and who has it, then what is different now. One or two short paragraphs are usually enough.
- Explain the choice a reviewer is most likely to question, and what was considered instead.
- Say where to look closely: the riskiest part, and anything that behaves differently from before.
- Mention known limits, and steps needed before or after merging, such as migrations or settings.

Describe only what is in the diff. The plan says what was intended, the diff what was done. Where they differ, follow the diff and point it out. Do not list files, because the reader sees them.

## Release notes

Write for someone who uses the product and has never seen the code: what they can do now, or what no longer goes wrong. Put what they must change themselves first. An internal change has no release notes.
