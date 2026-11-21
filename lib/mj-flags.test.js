#!/usr/bin/env node
// lib/mj-flags.test.js
//
// The flag composer's contract — the ONE place MJ's parameters are
// resolved.
//
// WHY THIS FILE EXISTS SEPARATELY
//
// The composer is the thing every duplicated-flag bug in this repo
// passed through: the `--ar` that was emitted twice (the config won),
// the `--style raw` + `--raw` pair, the `--s 250` that overrode the
// artist's `--stylize 50`, the `--sref` that appeared alongside the
// user's own reference. Each was a real render that came back wrong,
// and each was caught by reading the COMPOSED COMMAND rather than
// assuming it.
//
// So the rules are pinned here, in the file that owns them.
//
// Coverage:
//   1. resolveDefaults — which defaults string a run uses
//   2. --ar is resolved exactly once and emitted LAST
//   3. --sref is resolved exactly once
//   4. --style / --raw / --s / --stylize are ONE coupled slot
//   5. --profile and --chaos are resolved exactly once
//   6. --hd is dropped on the v6 line
//   7. the override's whole point: the house master's prose and its
//      --edit identity anchor do NOT leak into a pack that owns its
//      own suffix
//
//   node lib/mj-flags.test.js
//
// Exit: 0 all green · 1 a failure

'use strict';

const path = require('node:path');
const { buildFullPrompt, resolveDefaults, splitAr, arFromDefaults } = require('./mj-flags.js');

let passed = 0, failed = 0;
const failures = [];
function assert(label, actual, expected) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else {
        failed++; failures.push({ label, actual: a, expected: e });
        process.stderr.write(`  ✗ ${label}\n    expected: ${e}\n    got:      ${a}\n`);
    }
}
function assertTrue(label, cond, detail) {
    if (cond) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else {
        failed++; failures.push({ label, actual: String(detail || 'false'), expected: 'true' });
        process.stderr.write(`  ✗ ${label}${detail ? ' — ' + detail : ''}\n`);
    }
}

process.stderr.write('\n[mj-flags.test]\n\n');

// ---------------------------------------------------------------------------
process.stderr.write('1. resolveDefaults picks the run\'s defaults\n');

const HOUSE = 'house look prose --chaos 5 --ar 16:9 --raw --profile a13mc1d --stylize 21 --hd';
// A house master that carries the two things that MUST NOT leak into a
// pack of architectural illustrations: the look's prose and the
// artist's identity anchor.
const HOUSE_WITH_IDENTITY = 'handmade 2D linocut print texture, cream paper --chaos 5 --ar 16:9 --raw --profile a13mc1d --edit https://s.mj.run/3Hv2HR2n3Zs --stylize 21 --hd';

assert('no flag means the house master',
    resolveDefaults(['--prompt-file', 'x.md'], HOUSE), HOUSE);
assert('the override wins',
    resolveDefaults(['--defaults', '--ar 4:3 --raw --profile ub2pnlv'], HOUSE),
    '--ar 4:3 --raw --profile ub2pnlv');
assert('an EMPTY override means no defaults at all',
    resolveDefaults(['--defaults', ''], HOUSE), '');
assert('an empty argv is the house master',
    resolveDefaults([], HOUSE), HOUSE);
assert('a non-array argv is the house master',
    resolveDefaults(null, HOUSE), HOUSE);

// A flag with no value is a TYPO, not an override. Falling back is the
// safe reading: silently wiping the house master because someone typed
// `--defaults` and forgot the value would be a very quiet disaster.
assert('a valueless --defaults falls back',
    resolveDefaults(['--defaults'], HOUSE), HOUSE);
assert('a --defaults followed by another flag is still the value',
    resolveDefaults(['--defaults', '--dry-run'], HOUSE), '--dry-run');

// The first occurrence wins, so a repeated flag cannot silently change
// meaning halfway down a long command line.
assert('the first --defaults wins',
    resolveDefaults(['--defaults', 'A', '--defaults', 'B'], HOUSE), 'A');

// ---------------------------------------------------------------------------
process.stderr.write('\n2. --ar is resolved exactly once and emitted LAST\n');

assertTrue('the master ratio is emitted once',
    (buildFullPrompt('a room', null, HOUSE).match(/--ar/g) || []).length === 1);
assertTrue('the master ratio is last',
    buildFullPrompt('a room', null, HOUSE).trim().endsWith('--ar 16:9'));
assertTrue('a prompt keeps its own ratio',
    buildFullPrompt('a room --ar 4:3', '4:3', HOUSE).includes('--ar 4:3')
    && !buildFullPrompt('a room --ar 4:3', '4:3', HOUSE).includes('--ar 16:9'));
assertTrue('the caller ratio beats the master',
    buildFullPrompt('a room', '9:16', HOUSE).includes('--ar 9:16')
    && !buildFullPrompt('a room', '9:16', HOUSE).includes('--ar 16:9'));
// The guard matches the FLAG, not a value: a prompt carrying a bare
// `--ar` still owns the slot.
assertTrue('a bare --ar in the prompt owns the slot',
    buildFullPrompt('a room --ar', null, HOUSE).match(/--ar/g).length === 1);

// ---------------------------------------------------------------------------
process.stderr.write('\n3. --sref is resolved exactly once\n');

assertTrue('a prompt\'s own --sref wins',
    buildFullPrompt('a room --sref 445203861', null, '--sref 667921269 --raw').includes('--sref 445203861')
    && !buildFullPrompt('a room --sref 445203861', null, '--sref 667921269 --raw').includes('667921269'));
assertTrue('the master --sref is used when the prompt has none',
    buildFullPrompt('a room', null, '--sref 667921269 --raw').includes('--sref 667921269'));
assertTrue('two --srefs never reach MJ',
    buildFullPrompt('a room --sref 445203861', null, '--sref 667921269 --raw').match(/--sref/g).length === 1);

// ---------------------------------------------------------------------------
process.stderr.write('\n4. --style / --raw / --s / --stylize are ONE coupled slot\n');

// The prompt owns the slot when it carries --raw OR --style. Then the
// config's --style AND its coupled --s must both go — two --s flags is
// the duplicated-flag class, and MJ honours the LAST one.
// --raw and --style are the SAME switch, so a prompt that carries either
// one owns the style slot entirely — and the master's coupled --s /
// --stylize goes with it. (Two --s flags is the duplicated-flag class:
// MJ honours the LAST one, so the master's value would silently win.)
assertTrue('a prompt with --raw kills the master\'s --style',
    !/--style\b/.test(buildFullPrompt('a room --raw', null, '--style raw --s 250')));
assertTrue('a prompt with --raw kills the master\'s --s',
    !/(^|\s)--s\s/.test(buildFullPrompt('a room --raw', null, '--style raw --s 250')));
assertTrue('a prompt with --stylize kills the master\'s --s',
    !buildFullPrompt('a room --raw --stylize 50', null, '--stylize 21').includes('--stylize 21'));
assertTrue('the master\'s --stylize is used when the prompt owns neither slot',
    buildFullPrompt('a room', null, '--stylize 21').includes('--stylize 21'));
assertTrue('a prompt with --style keeps the master\'s --raw out',
    !buildFullPrompt('a room --style weird', null, '--raw --s 250').includes('--raw'));
assertTrue('never two --raw',
    buildFullPrompt('a room --raw', null, '--raw --s 250').match(/--raw/g).length === 1);

// ---------------------------------------------------------------------------
process.stderr.write('\n5. --profile and --chaos are resolved exactly once\n');

assertTrue('a prompt\'s own --profile wins',
    buildFullPrompt('a room --profile ub2pnlv', null, '--profile a13mc1d').includes('--profile ub2pnlv')
    && !buildFullPrompt('a room --profile ub2pnlv', null, '--profile a13mc1d').includes('a13mc1d'));
assertTrue('a prompt\'s own --chaos wins',
    buildFullPrompt('a room --chaos 70', null, '--chaos 5').includes('--chaos 70')
    && !buildFullPrompt('a room --chaos 70', null, '--chaos 5').includes('--chaos 5'));

// ---------------------------------------------------------------------------
process.stderr.write('\n6. --hd is dropped on the v6 line\n');

// --hd is a v7/v8 flag and MJ REFUSES a v6 prompt that carries it
// (measured 2026-11-07 — every frame of the Kišna soba set was
// refused until it was dropped).
assertTrue('--hd is dropped when the prompt names v6',
    !buildFullPrompt('a room --v 6.1', null, HOUSE).includes('--hd'));
assertTrue('--hd stays for v8',
    buildFullPrompt('a room --v 8.2', null, HOUSE).includes('--hd'));
assertTrue('--hd stays when no version is named',
    buildFullPrompt('a room', null, HOUSE).includes('--hd'));

// ---------------------------------------------------------------------------
process.stderr.write('\n6b. --v is resolved exactly once\n');

// The MODEL VERSION is a slot like every other: a prompt that names its
// own keeps it, and the defaults' copy is dropped.
//
// This one was found by reading a composed command, not by a wrong
// render: the story pack's bullets carry `--v 8.2` (the source job's
// own flag) AND the run's `--defaults` string carried `--v 8.2` — so the
// composed prompt was `--v 8.2 --v 8.2 --ar 4:3`. The values agreed, so
// the render was fine. The duplicated-flag class does not announce itself
// when the values match, which is exactly why it needs a pin.
assertTrue('a prompt\'s own --v wins',
    buildFullPrompt('a room --v 8.2', null, '--v 8.2').match(/--v/g).length === 1);
assertTrue('the master --v is used when the prompt has none',
    buildFullPrompt('a room', null, '--v 8.2').includes('--v 8.2'));
assertTrue('a prompt\'s --v 6.1 beats the master\'s --v 8.2',
    buildFullPrompt('a room --v 6.1', null, '--v 8.2').includes('--v 6.1')
    && !buildFullPrompt('a room --v 6.1', null, '--v 8.2').includes('--v 8.2'));
assertTrue('a bare --v in the prompt owns the slot',
    buildFullPrompt('a room --v', null, '--v 8.2').match(/--v/g).length === 1);
// The pack's own flags + the run's defaults, which is the shape that
// produced the duplicate: the pack carries --v 8.2 and the defaults
// carry --v 8.2.
assertTrue('the pack + defaults shape carries exactly one --v',
    buildFullPrompt('a room --v 8.2', '4:3', '--ar 4:3 --v 8.2').match(/--v/g).length === 1);

// ---------------------------------------------------------------------------
process.stderr.write('\n7. the override stops the house master leaking in\n');

// THE POINT of the override. The house master today carries the
// artist's `--edit` identity anchor and a linocut look. A pack of
// architectural illustrations must not inherit either: the master's
// prose would be appended to the pack's, and its --edit would drag a
// face into a frame that never asked for a person.
//
// The composition below goes through the REAL path — the submitter's
// own parser (which strips --ar off the text and re-appends it last)
// and then the composer — because that is what reaches Midjourney.
const { extractPrompts } = require('./mj-submitter.js');
const fs = require('node:fs');
const os = require('node:os');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-flags-'));
const PACK_PATH = path.join(TMP, 'pack.md');
fs.writeFileSync(PACK_PATH,
    '- isometric letter-shaped buildings on beige paper --ar 4:3 --raw --profile ub2pnlv --stylize 750 --hd\n');
const parsed = extractPrompts(PACK_PATH);
assert('the parser surfaced the pack\'s own ratio', parsed[0].ar, '4:3');

const withOverride = buildFullPrompt(parsed[0].text, parsed[0].ar, resolveDefaults([], ''));
assertTrue('the override keeps the master\'s prose out',
    !withOverride.includes('linocut'));
assertTrue('the override keeps the master\'s --edit out',
    !withOverride.includes('--edit'));
assertTrue('the override keeps the master\'s profile out',
    !withOverride.includes('a13mc1d'));
assertTrue('the override keeps the master\'s stylize out',
    !withOverride.includes('--stylize 21'));
assertTrue('the override still carries exactly one --ar',
    withOverride.match(/--ar/g).length === 1 && withOverride.trim().endsWith('--ar 4:3'));
assertTrue('the override keeps the pack\'s own --stylize',
    withOverride.includes('--stylize 750'));
assertTrue('the override keeps the pack\'s own --profile',
    withOverride.includes('--profile ub2pnlv'));
assertTrue('the override carries exactly one --hd',
    withOverride.match(/--hd/g).length === 1);

// WITHOUT the override the master DOES leak — which is the behaviour
// the override exists to stop. Pinned so the leak cannot be mistaken
// for a bug in the override.
const withHouse = buildFullPrompt(parsed[0].text, parsed[0].ar, HOUSE_WITH_IDENTITY);
assertTrue('without the override the house master DOES leak (the bug the override fixes)',
    withHouse.includes('linocut') && withHouse.includes('--edit'));

// And the leak is not a duplicate-flag bug — the house master's own
// slots are still resolved exactly once. The leak is PROSE, which is
// the whole reason an override is needed.
assertTrue('the house master still resolves --ar exactly once',
    withHouse.match(/--ar/g).length === 1);

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

// ---------------------------------------------------------------------------
process.stderr.write('\n8. the ratio helpers\n');

assert('splitAr takes the ratio off the text',
    splitAr('a room --ar 4:3'), { text: 'a room', ar: '4:3' });
assert('splitAr on a prompt with no ratio',
    splitAr('a room'), { text: 'a room', ar: null });
assert('arFromDefaults reads the master ratio',
    arFromDefaults('--ar 16:9 --raw'), '16:9');
assert('arFromDefaults on defaults with no ratio',
    arFromDefaults('--raw --s 21'), null);

// ---------------------------------------------------------------------------
process.stderr.write(`\n[mj-flags.test] passed: ${passed}, failed: ${failed}\n`);
if (failed > 0) {
    for (const f of failures) {
        process.stderr.write(`  FAILED: ${f.label}\n    expected: ${f.expected}\n    got:      ${f.actual}\n`);
    }
    process.exit(1);
}
process.exit(0);
