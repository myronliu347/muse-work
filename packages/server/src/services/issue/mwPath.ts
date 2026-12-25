import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Make the skill-local `mw` launcher available to Bash tool shells.
 *
 * npm's package `bin` field covers global/dependency installs, but the desktop
 * app runs a bundled server whose node_modules/.bin is not on the user's PATH.
 * Prepending the plugin script directory for child processes lets every
 * assistant / worker shell simply run `mw ...`.
 */
export function ensureMwOnPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../plugins/issue/skills/issue-management/scripts",
  );
  if (!fs.existsSync(path.join(dir, "mw"))) return undefined;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const current = env[pathKey] ?? "";
  const parts = current.split(path.delimiter).filter(Boolean);
  if (!parts.includes(dir)) env[pathKey] = [dir, ...parts].join(path.delimiter);
  return dir;
}
