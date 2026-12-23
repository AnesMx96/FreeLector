import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fixtureIds, generateFixture, sha256 } from "../src/lib/forensics/modules/verification/attack-suite.ts";

const args = process.argv.slice(2);
const list = args.length === 1 && args[0] === "--list";
if (args.length && !list && !(args.length === 2 && args[0] === "--out" && args[1]))
  throw new Error("Uso: node scripts/generate-forensics-fixtures.mjs [--list | --out directorio-nuevo]");
let directory;
if (!list) {
  directory = args.length ? resolve(args[1]) : await mkdtemp(join(tmpdir(), "freelector-corpus-"));
  if (args.length) await mkdir(directory);
  console.log(directory);
}
for (const id of fixtureIds) {
  const bytes = generateFixture(id);
  if (directory) await writeFile(join(directory, id + ".pdf"), bytes, { flag: "wx" });
  console.log(`${id}.pdf\t${bytes.length}\t${await sha256(bytes)}`);
}
