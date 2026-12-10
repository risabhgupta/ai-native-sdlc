import { load, save } from "./store.js";

const PRIORITIES = ["high", "normal", "low"];

/** Takes `--priority value` out of the arguments. */
function takePriority(args) {
  const index = args.indexOf("--priority");
  if (index === -1) return { rest: args };
  const priority = args[index + 1];
  if (!PRIORITIES.includes(priority)) throw new Error(`Unknown priority: ${priority}`);
  return { priority, rest: args.toSpliced(index, 2) };
}

// Lists saved before priorities existed have none.
const priorityOf = (item) => item.priority ?? "normal";

/** Runs one command against the list saved in `file` and returns what to print. */
export function run(file, [command, ...args]) {
  const items = load(file);
  switch (command) {
    case "add": {
      const { priority = "normal", rest } = takePriority(args);
      const text = rest.join(" ");
      if (!text) throw new Error("Nothing to add");
      const id = Math.max(0, ...items.map((item) => item.id)) + 1;
      save(file, [...items, { id, text, done: false, priority }]);
      return `Added ${id}`;
    }
    case "done": {
      const item = items.find(({ id }) => id === Number(args[0]));
      if (!item) throw new Error(`No item ${args[0]}`);
      item.done = true;
      save(file, items);
      return `Done: ${item.text}`;
    }
    case "list": {
      const { priority } = takePriority(args);
      return items
        .filter((item) => !item.done && (!priority || priorityOf(item) === priority))
        .toSorted((a, b) => PRIORITIES.indexOf(priorityOf(a)) - PRIORITIES.indexOf(priorityOf(b)))
        .map((item) => `${item.id}. ${item.text}${priorityOf(item) === "normal" ? "" : ` (${priorityOf(item)})`}`)
        .join("\n");
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}
