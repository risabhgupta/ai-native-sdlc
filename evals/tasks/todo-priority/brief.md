Priorities for the to-do list

People want to mark what matters. Our command-line to-do list should support a priority on each item: high, normal or low.

- `add <text> --priority high` sets it; without the option an item is normal.
- An unknown priority is refused with the message `Unknown priority: <value>` and nothing is added.
- `list` shows the most important items first. Items of the same priority stay in the order they were added. Items that are not normal show their priority in brackets after the text, for example `1. Pay rent (high)`. The number is the item's id and does not change.
- `list --priority low` shows only items of that priority.
- People already have saved lists without priorities. Those must keep working, with every item counted as normal.
