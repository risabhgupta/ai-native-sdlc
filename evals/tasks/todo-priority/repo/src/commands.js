import { load, save } from "./store.js";

/** Runs one command against the list saved in `file` and returns what to print. */
export function run(file, [command, ...args]) {
  const items = load(file);
  switch (command) {
    case "add": {
      const text = args.join(" ");
      if (!text) throw new Error("Nothing to add");
      const id = Math.max(0, ...items.map((item) => item.id)) + 1;
      save(file, [...items, { id, text, done: false }]);
      return `Added ${id}`;
    }
    case "done": {
      const item = items.find(({ id }) => id === Number(args[0]));
      if (!item) throw new Error(`No item ${args[0]}`);
      item.done = true;
      save(file, items);
      return `Done: ${item.text}`;
    }
    case "list":
      return items
        .filter(({ done }) => !done)
        .map(({ id, text }) => `${id}. ${text}`)
        .join("\n");
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}
