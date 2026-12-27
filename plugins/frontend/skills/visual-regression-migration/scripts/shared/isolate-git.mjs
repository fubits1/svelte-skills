import { execFileSync } from "node:child_process";

export function gitTestEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
}

export function initRepository(tree) {
  const env = gitTestEnv();
  const git = (...args) =>
    execFileSync("git", [
      "-C", tree, "--no-optional-locks",
      "-c", "user.name=Test Author",
      "-c", "user.email=author@example.invalid",
      "-c", "commit.gpgsign=false",
      "-c", "core.hooksPath=/dev/null",
      ...args,
    ], { env, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--quiet");
  return git;
}
