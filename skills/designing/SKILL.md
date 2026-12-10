---
name: designing
description: Writes the technical design for an approved plan, with exact interfaces that tests can be written against. Used by the step that writes or revises the design.
---

# Designing

Two people work from this design without talking to each other: one writes acceptance tests from the interfaces section, the other writes the code. A name, type or error that is vague here becomes a failing test later.

## Find the pattern first

Look for the closest existing feature and follow its structure, names, error handling and tests. Where you depart from it, record that as a decision with the reason. Trace who calls the code you change. A changed signature, return value or stored format affects every caller, and each belongs in the file list or in the reason why it is safe.

## Interfaces

For everything a test or another module touches, give:

- the module path and exported name, exactly as they will be imported
- parameters, with types, defaults and which are optional
- the return value, including what is returned when there is nothing
- each error: its type and exact message, or the status code and body
- output formats, with one literal example

Include interfaces that exist and stay the same if tests need them. Make time, randomness and network access replaceable from outside, so that behaviour depending on them can be tested.

## Decisions

Record a choice where a competent colleague might have chosen otherwise. Name the alternative and the trade-off that decided it. Leave out choices with one sensible answer.

## Smallest change that fits

Solve the problem in the plan, not its likely successors. Prefer changing existing code over adding a layer beside it, and what is already installed over a new dependency. Keep clean-up out, unless the change is impossible without it.

## Rollout

Cover what applies: data in the old format, old and new versions running at the same time, how to undo the change, and steps only a person can take.

Do not write function bodies. If the signature and the criteria determine the body, the developer does not need it. If they do not, the design is missing a rule: state the rule.
