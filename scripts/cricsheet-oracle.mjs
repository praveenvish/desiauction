import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * THE PIN IS PER MATCH, NOT PER ZIP. Cricsheet republishes these URLs every
 * day with the newest matches added, so a checksum of the whole archive broke
 * the nightly the first day after it was taken. `cricsheet-oracle.pins.json`
 * holds a checksum for each match file the oracle was certified on; matches
 * Cricsheet adds later are ignored, and a pinned match it corrects or removes
 * is reported as upstream drift.
 *
 * DRIFT IS A WARNING, NOT A FAILURE (audit 2026-12, OPS-08). It used to count
 * against the same 1% ceiling as a skip, so when Cricsheet republished its
 * archives on 4 Nov 2026 (6,967 of 7,053 pinned files changed) the nightly
 * went red at its first step for a month and nothing behind it ran — with no
 * change in the product. Upstream edits say nothing about our scoring: the
 * matches that still match their pins are checked as before, and a FAILURE or
 * too many skips among them still fails. Drift above 1% prints a warning (and
 * the nightly puts it in its summary): the oracle is then checking fewer
 * matches than it was certified on, and the pins should be regenerated.
 *
 * BUT NOT AT ANY DEPTH (review of OPS-08). Since the 4 Nov republish only
 * about 86 of the 7,053 pinned matches still match upstream: a green that
 * rests on ~1% of the certified corpus is not the certification. So the
 * oracle FAILS when it compared fewer than COMPARED_FLOOR of its pinned
 * matches, and every run says "compared N of M". It is its own nightly job,
 * so this red hides none of the drills; it stays red until the pins are
 * regenerated (below — that needs a download, so it is a founder step,
 * PRODUCTION_CHECKLIST §5). No pinned match left at all is the same failure.
 *
 * REGENERATING THE PINS (when the warning says so). Download both archives
 * once, then certify them; --write-pins writes the new pins only if every
 * match passes within the skip ceiling:
 *
 *   curl -fsSLO https://cricsheet.org/downloads/t20s_json.zip
 *   curl -fsSLO https://cricsheet.org/downloads/ipl_json.zip
 *   node scripts/cricsheet-oracle.mjs --zip t20s_json.zip --ipl ipl_json.zip --write-pins
 *
 * Read the FAIL and SKIP lines before committing the new
 * scripts/cricsheet-oracle.pins.json: a new failure is a scoring question,
 * not a pin to refresh.
 */
const ARCHIVES = [
  { key: "t20s", url: "https://cricsheet.org/downloads/t20s_json.zip", flag: "--zip" },
  { key: "ipl", url: "https://cricsheet.org/downloads/ipl_json.zip", flag: "--ipl" },
];
const CEILING = 0.01;
/** The least share of the pinned matches that must still be compared for a pass. */
const COMPARED_FLOOR = 0.5;
const args = process.argv.slice(2);
const temporary = mkdtempSync(join(tmpdir(), "ls1-oracle-"));
const root = fileURLToPath(new URL("../", import.meta.url));
const pinsPath = fileURLToPath(new URL("./cricsheet-oracle.pins.json", import.meta.url));
const writePins = args.includes("--write-pins");
const reportDestination = args.includes("--report")
  ? resolve(args[args.indexOf("--report") + 1])
  : join(tmpdir(), "ls1-cricsheet-oracle-report.json");
/** 64 bits of SHA-256: integrity against change, not a defence against forgery. */
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);

try {
  const pins = writePins ? null : JSON.parse(readFileSync(pinsPath, "utf8"));
  const written = { downloaded: new Date().toISOString().slice(0, 10), archives: {} };
  const files = [];
  const drift = [];
  let ignored = 0;
  for (const archive of ARCHIVES) {
    const option = args.indexOf(archive.flag);
    let path;
    if (option !== -1) path = resolve(args[option + 1]);
    else {
      path = join(temporary, `${archive.key}.zip`);
      const response = await fetch(archive.url);
      if (!response.ok) throw new Error(`Download failed: ${archive.url}: ${response.status}`);
      writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    }
    const directory = join(temporary, archive.key);
    mkdirSync(directory);
    execFileSync("unzip", ["-q", path, "-d", directory]);
    const present = readdirSync(directory).filter((name) => name.endsWith(".json"));
    if (writePins) {
      written.archives[archive.key] = Object.fromEntries(
        present.sort().map((name) => [name, digest(join(directory, name))]),
      );
      files.push(...present.map((name) => join(directory, name)));
      continue;
    }
    const pinned = pins.archives[archive.key] ?? {};
    const available = new Set(present);
    ignored += present.filter((name) => !(name in pinned)).length;
    for (const [name, sum] of Object.entries(pinned)) {
      if (!available.has(name)) drift.push(`${archive.key}/${name} removed upstream`);
      else if (digest(join(directory, name)) !== sum)
        drift.push(`${archive.key}/${name} changed upstream`);
      else files.push(join(directory, name));
    }
  }
  if (!writePins && files.length === 0) throw new Error(`No pinned matches found (${pinsPath})`);
  files.sort();
  const report = join(temporary, "report.json");
  const config = join(temporary, "vitest.config.mjs");
  writeFileSync(
    config,
    `export default ${JSON.stringify({ test: { provide: { ls1Oracle: { files, report, preflight: args.includes("--preflight") } } } })}`,
  );
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@desiauction/core",
      "exec",
      "vitest",
      "run",
      "src/scoring/delivery/cricsheet.test.ts",
      "--config",
      config,
      "-t",
      args.includes("--preflight") ? "source preflight" : "full Cricsheet oracle",
    ],
    { cwd: root, stdio: "inherit" },
  );
  const summary = JSON.parse(readFileSync(report, "utf8"));
  const total = summary.total + drift.length;
  const skipped = summary.total === 0 ? 0 : summary.skips.length / summary.total;
  const drifted = drift.length / total;
  const compared = writePins ? 1 : summary.total / total;
  writeFileSync(
    reportDestination,
    JSON.stringify({ ...summary, drift, compared: summary.total, pinned: total }, null, 2),
  );
  console.log(
    `Cricsheet oracle: ${total} pinned; ${summary.total - summary.failures.length - summary.skips.length} passed; ${summary.failures.length} failures; ${summary.skips.length} skips (${(100 * skipped).toFixed(4)}% of those checked); ${drift.length} upstream drift, not checked (${(100 * drifted).toFixed(4)}%); ${ignored} newer matches ignored; ${summary.adjustedMatches} adjusted matches; ${summary.normalizations} inferred end adjustments.`,
  );
  console.log(`Report: ${reportDestination}`);
  for (const skip of summary.skips)
    console.log(`SKIP ${basename(skip.file)} ${skip.reason}: ${skip.evidence}`);
  for (const entry of drift) console.log(`DRIFT ${entry}`);
  for (const failure of summary.failures) console.log(`FAIL ${failure}`);
  if (drifted > CEILING) {
    // The `::warning::` prefix is a GitHub Actions annotation; elsewhere it is
    // just a loud line.
    console.log(
      `::warning::Cricsheet oracle: ${drift.length} of ${total} pinned matches changed or vanished upstream and were NOT checked; only ${summary.total} were. Regenerate the pins (scripts/cricsheet-oracle.mjs header).`,
    );
  }
  console.log(
    `Cricsheet oracle compared ${summary.total} of ${total} pinned matches; ${drift.length} skipped as upstream drift.`,
  );
  const deepEnough = compared >= COMPARED_FLOOR;
  if (!deepEnough) {
    console.log(
      `::error::Cricsheet oracle compared only ${summary.total} of ${total} pinned matches (${(100 * compared).toFixed(1)}%, floor ${String(100 * COMPARED_FLOOR)}%). That is not the corpus it was certified on: regenerate the pins (scripts/cricsheet-oracle.mjs header; needs a download, founder step).`,
    );
  }
  const passed =
    result.status === 0 && !summary.failures.length && skipped <= CEILING && deepEnough;
  if (!passed) process.exitCode = 1;
  else if (writePins) {
    writeFileSync(pinsPath, `${JSON.stringify(written, null, 2)}\n`);
    console.log(`Pinned ${summary.total} matches in ${pinsPath}`);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
