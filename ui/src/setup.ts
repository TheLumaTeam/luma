import chalk from "chalk";
import * as inquirer from "@inquirer/prompts";
import ora from "ora";

async function getName() {
  return await inquirer.input({
    message: "What should we call you?",
  });
}

export async function setup() {
  if (!process.stdin.isTTY || process.env.CI) {
    console.log("Running in a non-TTY terminal/CI. Exiting...");
    return;
  }

  const poster = `
    __                         
   / /   __  ______ ___  ____ _
  / /   / / / / __ \`__ \\/ __ \`/
 / /___/ /_/ / / / / / / /_/ / 
/_____/\\__,_/_/ /_/ /_/\\__,_/  
`;
  console.log(chalk.blue(poster));

  console.log(chalk.green("Welcome to Luma!"));

  console.log("Let's guide you through this setup");

  const spinner = ora("Running the setup...").start();

  await Bun.sleep(900);

  spinner.stop();

  const name = await getName();

  console.log(name);
}
