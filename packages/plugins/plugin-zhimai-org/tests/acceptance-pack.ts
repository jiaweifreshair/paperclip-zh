import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadHaohuCatalogPack } from "../src/packs/haohu-loader.js";

// Developers can exercise a local tenant export. Public CI only uses generated data.
const local = path.resolve(import.meta.dirname, "../../../../../皓湖电商运营");
const directory = process.env.ZHIMAI_TEST_PACK_DIR ||
  (!process.env.CI && existsSync(path.join(local, "catalog.json")) ? local : undefined);

const scenes = {
  admit: "A06 A07 A12 A13 C05 C06 C11 C12 C16 D09 D10 A15",
  creative: "I04 I05 I06 I07 I10 I14 I15 I16 I18 I19 L05 L06 L07 L08 L11 I23",
  live: "K11 Q04 Q06 Q07 Q08 Q09 L08 L11",
  return: "N10 O01 O02 O03 O04 O05 O06 O08 O10 O09 R02 R10 R12 E03",
  trade: "E03 E15 F13 K03 K06 K08 K09 K15 M01 M03 M05 M07 M15 N01 N03 N04 N05 N06 N07 N08 N09 N13 M16 R01 R10 R12",
};
const compute = new Set("C12 C16 L11 K11 Q04 Q06 O09 R10 R12 E15 F13 M03".split(" "));
const draft = new Set("A06 D09 D10 I04 I05 I06 I07 L05 I23 Q07 Q08 Q09 N10 O01 R02 E03 M01".split(" "));

export function acceptancePack() {
  if (directory) return loadHaohuCatalogPack(path.join(directory, "catalog.json"));
  const plans = Object.entries(scenes).map(([id, steps]) => ({
    id, name: `Test ${id}`, detail: "Synthetic acceptance fixture", codes: steps.split(" "),
  }));
  const units = Object.fromEntries(plans.flatMap(({ codes }) => codes.map((code) => [code, {
    name: `Test ${code}`, role: "tester", mode: compute.has(code) ? "compute" : draft.has(code) ? "draft" : "gate",
    skill: code, input: "input", output: "output", check: "check", fail: "fail",
  }])));
  const root = mkdtempSync(path.join(tmpdir(), "org-catalog-"));
  try {
    const file = path.join(root, "catalog.json");
    writeFileSync(file, JSON.stringify({ digest: "fixture-v1", roles: {}, units, scenes: plans }));
    return loadHaohuCatalogPack(file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function acceptanceAssets(workDir: string) {
  if (directory) return path.join(directory, "skills");
  const root = path.join(workDir, "skills");
  mkdirSync(root);
  for (const steps of Object.values(scenes)) {
    for (const code of steps.split(" ")) writeFileSync(path.join(root, code + ".md"), `# Fixture ${code}\n`);
  }
  return root;
}
