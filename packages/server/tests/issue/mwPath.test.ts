import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { ensureMwOnPath } from "../../src/services/issue/mwPath.js";

describe("ensureMwOnPath", () => {
  const old = process.env.PATH;

  afterEach(() => {
    process.env.PATH = old;
  });

  it("prepends the bundled skill scripts directory once", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const dir = ensureMwOnPath(env);
    expect(dir).toBeTruthy();
    expect(path.basename(dir!)).toBe("scripts");
    expect(fs.existsSync(path.join(dir!, "mw"))).toBe(true);
    expect(env.PATH?.split(path.delimiter)[0]).toBe(dir);
    ensureMwOnPath(env);
    expect(env.PATH?.split(path.delimiter).filter((part) => part === dir)).toHaveLength(1);
  });
});
