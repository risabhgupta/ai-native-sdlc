---
name: planning
description: Turns a brief or ticket into a delivery plan of small stories with testable acceptance criteria. Used by the step that writes or revises the plan.
---

# Planning

The plan is read by a person who approves it in a few minutes, then by a test author and a developer who each see only the plan and the design. What you leave open, they will decide differently from each other.

## Before writing

Find the code the brief is about, and how the same kind of thing is done there already. Check that what the brief assumes is true: the function exists, the reported behaviour follows from the code. If it is not, say so under open questions instead of planning around it.

## Stories

- A story changes something a user or a calling program can observe. Setup, configuration and documentation belong to the story that needs them.
- Split where a reviewer could accept one part and reject the other. If they could not, it is one story.
- Make the first story the thinnest path that works from end to end, then add variations: further business rules, data types, error handling, speed. Do not split by layer (database, then API, then interface), because no layer can be accepted alone.
- "Manage X" hides several stories: create, change, remove, list.
- Order matters. A story may build on earlier ones, never on later ones.

## Acceptance criteria

State the situation and the result, with real values: "`slugify("!!!")` returns `untitled`" rather than "handles invalid titles". If the wording would change when the implementation changes, it describes the implementation, so rewrite it.

Copy exact values from the brief word for word: messages, limits, names, formats.

Then look for what the brief implies but does not say, and settle each in a criterion or an open question:

- empty, missing, duplicate and very large input
- the boundary itself, when there is a limit
- data saved before this change
- what stays unchanged, when behaviour is replaced
- what happens on failure, and what is left behind

## Non-goals, risks and questions

A non-goal is something a reader could reasonably expect that you leave out. "Must not crash" is not one.

An open question is one whose answer would change the stories. Give the assumption you planned with, so that approving the plan also answers the question.

## Length

A plan much longer than its brief is usually repeating it. For a small fix, one story with two to four criteria is complete.
