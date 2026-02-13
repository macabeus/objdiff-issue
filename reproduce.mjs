/**
 * Minimal reproduction of WASM state bug in objdiff-wasm.
 *
 * When a file is parsed as 'base' (one-sided diff) before being parsed as
 * 'target' (two-sided diff), the subsequent comparison may return incorrect
 * results — reporting a perfect match when the code actually differs.
 *
 * Usage:
 *   node reproduce.mjs              # Run without pre-parse (correct behavior)
 *   node reproduce.mjs --preparse   # Run with pre-parse (shows bug)
 */
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Initialise objdiff-wasm ─────────────────────────────────────────────────
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = input.toString();
  if (url.includes('.wasm')) {
    const buffer = await readFile(fileURLToPath(url));
    return new Response(buffer, {
      headers: { 'content-type': 'application/wasm' },
    });
  }
  return originalFetch(input);
};

const objdiff = await import('objdiff-wasm');
objdiff.init('error');
globalThis.fetch = originalFetch;

// ── Helpers ─────────────────────────────────────────────────────────────────
function createDiffConfig() {
  return new objdiff.diff.DiffConfig();
}

const MAPPING_CONFIG = {
  mappings: [],
  selectingLeft: undefined,
  selectingRight: undefined,
};

async function parseObjectFile(filePath, side) {
  const buffer = await readFile(filePath);
  return objdiff.diff.Object.parse(
    new Uint8Array(buffer),
    createDiffConfig(),
    side,
  );
}

/**
 * Count matching vs. differing instruction rows for a symbol.
 */
function countDiffs(leftDiff, rightDiff, symbolName) {
  const config = createDiffConfig();
  const leftSym = leftDiff.findSymbol(symbolName, undefined);
  const rightSym = rightDiff.findSymbol(symbolName, undefined);

  if (!leftSym || !rightSym) {
    throw new Error(`Symbol "${symbolName}" not found on one or both sides`);
  }

  const leftDisplay = objdiff.display.displaySymbol(leftDiff, leftSym.id);
  const rightDisplay = objdiff.display.displaySymbol(rightDiff, rightSym.id);
  const rowCount = Math.max(leftDisplay.rowCount, rightDisplay.rowCount);

  let matching = 0;
  let different = 0;

  for (let row = 0; row < rowCount; row++) {
    try {
      const leftRow = objdiff.display.displayInstructionRow(
        leftDiff,
        leftSym.id,
        row,
        config,
      );
      const rightRow = objdiff.display.displayInstructionRow(
        rightDiff,
        rightSym.id,
        row,
        config,
      );

      const hasDiff =
        leftRow.diffKind !== 'none' || rightRow.diffKind !== 'none';
      if (hasDiff) {
        different++;
      } else {
        matching++;
      }
    } catch {
      different++;
    }
  }

  return { matching, different };
}

// ── File paths ──────────────────────────────────────────────────────────────
const currentO = path.join(__dirname, 'fixtures', 'current.o');
const targetO = path.join(__dirname, 'fixtures', 'target.o');
const SYMBOL = 'func_800B3F64_1E1014';

// ── Optionally pre-parse the target as 'base' (triggers the bug) ────────────
const preparse = process.argv.includes('--preparse');

if (preparse) {
  console.log('Pre-parsing target.o as "base" (one-sided diff)...');
  const preParsed = await parseObjectFile(targetO, 'base');
  objdiff.diff.runDiff(preParsed, undefined, createDiffConfig(), MAPPING_CONFIG);
  console.log('Done.\n');
} else {
  console.log('Skipping pre-parse step.\n');
}

// ── Run the actual comparison ───────────────────────────────────────────────
console.log('Comparing current.o (base) vs target.o (target)...');

const currentObj = await parseObjectFile(currentO, 'base');
const targetObj = await parseObjectFile(targetO, 'target');
const { left, right } = objdiff.diff.runDiff(
  currentObj,
  targetObj,
  createDiffConfig(),
  MAPPING_CONFIG,
);

const result = countDiffs(left, right, SYMBOL);

console.log(`  Matching:    ${result.matching}`);
console.log(`  Different:   ${result.different}`);

if (result.different === 0) {
  console.log('\n⚠  No differences reported — but the .o files contain different code!');
} else {
  console.log('\n✓  Differences correctly detected.');
}
