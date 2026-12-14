import chalk from "chalk";
import { spawn } from "bun";
import { getBinary } from "./server";

/**
 * `luma setup`: runs the core's setup (your name, model provider, API key,
 * model with a connection test, and default workspace) on this terminal.
 * The core owns the questions so the installer and this command stay in step.
 */
export async function setup() {
  if (!process.stdin.isTTY || process.env.CI) {
    console.log("Setup needs an interactive terminal. Run `luma setup` from one.");
    process.exitCode = 1;
    return;
  }

  console.log(chalk.green("Welcome to Luma! Let's get you set up.\n"));

  let code: number;
  try {
    const child = spawn([getBinary(), "setup"], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    code = await child.exited;
  } catch {
    console.error(
      chalk.red("Can't find the `luma-core` executable. If it isn't in PATH, set LUMA_BINARY to its location."),
    );
    process.exitCode = 1;
    return;
  }

  if (code !== 0) {
    console.error(chalk.red("\nSetup did not finish. Run `luma setup` to try again."));
    process.exitCode = code;
    return;
  }
  console.log(chalk.green("\nSetup complete. Run `luma` to start."));
}
