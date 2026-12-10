#!/usr/bin/env node
import { run } from "./commands.js";

try {
  console.log(run(process.env.TODO_FILE ?? "todo.json", process.argv.slice(2)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
