// Everything a test makes in the temporary directory goes into one directory of its own, marked as
// test data (scripts/lib/disposable.mjs). A run that is killed leaves only that, and the repositories
// in it do not keep an ended team's folder. Imported by the helpers, and directly by tests that make a
// repository without them. tmpdir() reads the variable each time, so it need not come first.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error A plain script without types.
import { markDisposable } from "../../scripts/lib/disposable.mjs";

const directory = (markDisposable as (path: string) => string)(realpathSync(mkdtempSync(join(tmpdir(), "atrium-tests-"))));
process.env.TMPDIR = directory;
process.once("exit", () => { try { rmSync(directory, { recursive: true, force: true }); } catch { /* Marked, so it goes with the team's folder. */ } });
