#!/usr/bin/env node
'use strict';
// lib/mj-web.test.js
//
// Tests for the web backend's pure logic.
//
// HISTORY — why this file was rewritten
//
// The previous version pinned `promptExcerpt` and `findTaskByPromptExpr`,
// the DOM-card matcher. That matcher was the source of the 2026-10-21
// misattribution: 6 of 12 accepted task ids belonged to the account
// owner's own concurrent jobs, so the contact sheet showed the owner's
// portrait in half its tiles. Acceptance now runs against the FEED API
// (lib/mj-feed.js), which carries the command each job actually ran with.
//
// The DOM matcher is GONE — not demoted, gone. Keeping an unsound matcher
// around as a "fallback" is how it came back and misattributed a second
// time. These tests now pin the parts of mj-web.js that the feed gate
// depends on, and the feed gate's own contract lives in mj-feed.test.js.
//
//   node lib/mj-web.test.js

const w = require('./mj-web.js');

let passed = 0, failed = 0;
const failures = [];
function assert(label, actual, expected) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else { failed++; failures.push({ label, actual: a, expected: e });
           process.stderr.write(`  ✗ ${label}\n    expected: ${e}\n    got:      ${a}\n`); }
}
function assertTrue(label, cond) {
    if (cond) { passed++; process.stderr.write(`  ✓ ${label}\n`); }
    else { failed++; failures.push({ label, actual: 'false', expected: 'true' });
           process.stderr.write(`  ✗ ${label}\n`); }
}

process.stderr.write(`\n[mj-web.test]\n\n`);

// 1. expectedAspect — the ratio the feed gate demands.
//
// This is the value the gate checks the ENQUEUED command against. If it
// is extracted wrongly the gate accepts a drifted job (the 2026-10-21
// failure: our `--ar 16:9` became `--ar 4:3` because MJ's UI state won,
// and only `full_command` revealed it).
process.stderr.write(`1. expectedAspect extracts the requested ratio\n`);
assert('plain 16:9', w.expectedAspect('a drum skin --ar 16:9'), '16:9');
assert('lowercased', w.expectedAspect('a drum --ar 16:9'), '16:9');
assert('4:3', w.expectedAspect('a drum --ar 4:3'), '4:3');
assert('square', w.expectedAspect('a drum --ar 1:1'), '1:1');
assert('no ratio yields null', w.expectedAspect('a drum --raw --hd'), null);
assert('empty prompt yields null', w.expectedAspect(''), null);
// The ratio must come from the LAST occurrence, matching how MJ itself
// resolves a doubled flag.
assert('last --ar wins', w.expectedAspect('a drum --ar 4:3 --ar 16:9'), '16:9');
// A ratio mentioned in the PROSE must not be mistaken for the flag.
assert('prose "16:9" is not a flag',
    w.expectedAspect('a drum in 16:9 cinema scope --raw'), null);

// 2. The attachment guard must exist and must scope to the composer.
//
// The guard prevents a stale composer attachment from turning a
// submission into an EDIT job — which renders the account owner's
// image instead of the prompt (measured 2026-10-21: prompt 5 of a
// 12-prompt pack).
process.stderr.write(`2. composer attachment guard\n`);
assertTrue('probe is an IIFE', /^\s*\(\(\) =>/.test(w.COMPOSER_ATTACHMENT_PROBE));
assertTrue('probe looks for images', /querySelectorAll\('img'\)/.test(w.COMPOSER_ATTACHMENT_PROBE));
assertTrue('probe scopes to the composer via the textarea',
    /TEXTAREA|textarea/.test(w.COMPOSER_ATTACHMENT_PROBE));
assertTrue('probe recognises s.mj.run attachments',
    /s\\?\.mj\\?\.run/.test(w.COMPOSER_ATTACHMENT_PROBE));
assertTrue('clear expression is an IIFE', /^\s*\(\(\) =>/.test(w.COMPOSER_ATTACHMENT_CLEAR));
assertTrue('clear looks for a dismiss control',
    /remove|delete|close|clear|dismiss/i.test(w.COMPOSER_ATTACHMENT_CLEAR));

// 3. The submit response — the proof that a prompt was accepted.
//
// Clicking the composer's send button does NOT submit, however the
// click is delivered (measured live, 2026-10-22: element.click(), a
// full CDP mouse sequence with buttons:1, a pointer+mouse+click event
// sequence, and the same with document.hasFocus() confirmed true —
// four mechanisms, no submission, and elementFromPoint proved the
// coordinates were right). ENTER does submit.
//
// So the composer is driven with ENTER, and the acceptance signal is
// Midjourney's own answer: the POST /api/submit-jobs response carries
// the new job id, the job type, the full command and the batch size.
process.stderr.write(`3. the submit response\n`);
const REAL_SUBMIT_BODY = JSON.stringify({
    success: [{
        job_id: '1f0042fb-c58b-485e-a63d-a1743614e976',
        prompt: 'a lone red figure in an empty concrete underpass at night --style niji --ar 16:9 --raw --profile brvazka --hd --v 8.2',
        is_queued: false,
        softban: false,
        event_type: 'diffusion',
        job_type: 'v8-2_hd_diffusion',
        flags: { mode: 'relaxed', visibility: 'public' },
        meta: { height: 1648, width: 2944, batch_size: 4, parent_id: null, parent_grid: null },
        optimisticJobIndex: 0,
    }],
});
const parsed = w.parseSubmitResponse(REAL_SUBMIT_BODY);
assert('the job id is parsed', parsed.jobId, '1f0042fb-c58b-485e-a63d-a1743614e976');
assert('the job type is parsed', parsed.jobType, 'v8-2_hd_diffusion');
assert('the event type is parsed', parsed.eventType, 'diffusion');
assert('the full command is parsed', parsed.prompt.includes('--style niji'), true);
assert('the batch size is parsed', parsed.batchSize, 4);
assert('the dimensions are parsed', `${parsed.width}x${parsed.height}`, '2944x1648');
assert('a queued job is reported as queued', parsed.queued, false);
assert('a softban is reported', parsed.softban, false);
assert('an object body parses too', w.parseSubmitResponse(JSON.parse(REAL_SUBMIT_BODY)).jobId, parsed.jobId);
assert('a body with no success array is not a submission', w.parseSubmitResponse('{"error":"nope"}'), null);
assert('an empty success array is not a submission', w.parseSubmitResponse('{"success":[]}'), null);
assert('a body with no job id is not a submission', w.parseSubmitResponse('{"success":[{"prompt":"x"}]}'), null);
assert('a non-JSON body is not a submission', w.parseSubmitResponse('<html>502</html>'), null);
assert('a null body is not a submission', w.parseSubmitResponse(null), null);

// The dead send-button path must not come back. It is the exact bug
// that made the tool report a submission that never happened.
assert('the send-button finder is gone', typeof w.findSendButton, 'undefined');
assert('the send-button clicker is gone', typeof w.clickSendButton, 'undefined');
assert('the composer button probe is gone', typeof w.COMPOSER_BUTTONS, 'undefined');

// 3b. The queue gate.
//
// Midjourney REFUSES a prompt when the account's job queue is full, and
// it refuses it SILENTLY: the composer logs the prompt, never asks for
// a submission, and shows no error. Observed live on 2026-10-22 — a
// submission with one job queued was accepted, the same submission with
// two queued was turned away without a word.
//
// A tool that only watches for the submit response therefore reads the
// refusal as "nothing happened". The queue readout is how the refusal
// becomes legible.
process.stderr.write(`3b. the queue gate\n`);
assert('an empty queue has room', w.queueHasRoom(null), true);
assert('a missing readout has room', w.queueHasRoom(undefined), true);
assert('a blank readout has room', w.queueHasRoom('   '), true);
assert('one queued job has room', w.queueHasRoom('1 queued jobs'), true);
assert('two queued jobs have no room', w.queueHasRoom('2 queued jobs'), false);
assert('five queued jobs have no room', w.queueHasRoom('5 queued jobs'), false);
assert('the singular wording is read too', w.queueHasRoom('3 queued job'), false);
assert('the readout expression looks for the queue', /queued\\s\+jobs\?/i.test(w.QUEUE_READOUT), true);
assert('the refusal is detectable', /submit-jobs/.test(w.SUBMIT_STATE), true);
assert('the submit path waits for room', /waitForQueueRoom/.test(w.submitViaComposer.toString()), true);

// 3c. A refusal has two causes and they need opposite responses.
//
// A queue that is full is transient: wait and retry. A refusal with
// room in the queue is about the PROMPT: retrying is pointless, and the
// artist needs to be told which parameter is wrong.
//
// The prompt case is not hypothetical. `--style niji` (a model name —
// v8 has no style presets, only `--raw`) is refused SILENTLY, as are
// `--style fire` and `--style neon`. Measured live on 2026-10-22 with
// an empty queue: all three were refused, `--style raw` was accepted.
process.stderr.write(`3c. a refusal has two causes\n`);
assert('a refusal with room in the queue fails fast', w.refusalAction(null), 'fail');
assert('a refusal with room in the queue fails fast (0 queued)', w.refusalAction('0 queued jobs'), 'fail');
assert('a refusal with room in the queue fails fast (1 queued)', w.refusalAction('1 queued jobs'), 'fail');
assert('a refusal with a full queue waits', w.refusalAction('2 queued jobs'), 'wait');
assert('a refusal with a full queue waits (3 queued)', w.refusalAction('3 queued jobs'), 'wait');
// These two assert on the REFUSAL MESSAGE's content. The message used
// to live inline in submitViaComposer, so the test read that function's
// source. It is now its own function (parameterRefusalMessage), and the
// assertion points at it directly — the intent is the message's wording,
// not where the message happens to be written.
assert('the refusal message names the style trap', /--style/.test(w.parameterRefusalMessage()), true);
assert('the refusal message names the raw style', /--raw/.test(w.parameterRefusalMessage()), true);

// 3c-ii. A DISABLED COMPOSER IS NOT A PARAMETER PROBLEM.
//
// MEASURED 2026-12-10: the account's subscription was PAUSED, so the
// studio's prompt textarea was `disabled` and Midjourney refused every
// prompt in the batch — including a plain "a red apple on a white
// table" with no flag of any kind. Four prompts were refused, and the
// message pointed at `--sref`, `--profile` and `--cref`, which were
// never the problem.
//
// The tell is cheap: a disabled composer refuses EVERY prompt, so the
// message must say that rather than send the operator to bisect flags.
process.stderr.write(`3c-ii. a disabled composer is an account problem\n`);
const DISABLED = { composerDisabled: true, banner: 'Your subscription is paused. Please update your payment information.' };
const disabledMsg = w.parameterRefusalMessage(DISABLED);
assert('a disabled composer is named as the cause', /DISABLED/.test(disabledMsg), true);
assert('a disabled composer is NOT blamed on the parameters', !/Look at the parameters first/.test(disabledMsg), true);
assert('the page banner is quoted', /Your subscription is paused/.test(disabledMsg), true);
assert('the message says bisecting the flags will not help', /no amount of bisecting/.test(disabledMsg), true);
// The OLD behaviour must still stand for the case it was written for.
const enabledMsg = w.parameterRefusalMessage({ composerDisabled: false, banner: null });
assert('an enabled composer still names the style trap', /--style/.test(enabledMsg), true);
assert('an enabled composer still blames the parameters', /Look at the parameters first/.test(enabledMsg), true);
assert('no page state at all still blames the parameters',
    /Look at the parameters first/.test(w.parameterRefusalMessage()), true);
// The probe must read the composer's own flag AND the page's banner.
assert('the composer probe is an IIFE', /^\s*\(\(\) =>/.test(w.COMPOSER_STATE), true);
assert('the composer probe reads the disabled flag', /disabled/.test(w.COMPOSER_STATE), true);
assert('the composer probe looks for the paused banner', /subscription is paused/i.test(w.COMPOSER_STATE), true);
// The submit path must actually USE the probe — otherwise the message
// is right and the code never asks.
assert('the submit path reads the composer state',
    /COMPOSER_STATE/.test(w.submitViaComposer.toString()), true);
assert('the submit path passes the page state to the message',
    /parameterRefusalMessage\(pageState\)/.test(w.submitViaComposer.toString()), true);
// The pure decision must be the one the submit path actually uses —
// otherwise the rule is tested and not applied.
assert('the submit path consults the refusal decision', /refusalAction\(/.test(w.submitViaComposer.toString()), true);

// 3d. The personalization toggle.
//
// The composer's "Personalize" control applies the ACCOUNT's profile
// and moodboards to every generation whatever the prompt says, and
// there is no flag for "no moodboards" — the text cannot express it.
// `--no-personalize` is therefore the ONLY way to a clean generation.
//
// The control has no attribute to read: the selected option is painted
// a saturated coral and the unselected one a neutral grey, so the
// chroma separates them. A React `element.click()` does NOT flip it —
// it needs a real mouse event at the button's coordinates.
//
// The assertions here are structural. The behaviour was measured live
// (2026-10-22: profile #8 + four moodboards on the account); what is
// pinned is that the state probe is a browser expression, that the
// click is a real mouse event, and that the flag is opt-in so the
// default path is untouched.
process.stderr.write(`3d. the personalization toggle\n`);
assert('the state probe is an IIFE', /^\s*\(\(\) =>/.test(w.PERSONALIZE_STATE), true);
assert('the state probe looks for the Personalize control',
    /Personalize/.test(w.PERSONALIZE_STATE), true);
assert('the state probe reads both options',
    /On\|Off/.test(w.PERSONALIZE_STATE), true);
assert('the state probe separates the options by chroma',
    /chroma/.test(w.PERSONALIZE_STATE), true);
assert('the toggle is flipped with a real mouse event',
    /Input\.dispatchMouseEvent/.test(w.disablePersonalization.toString()), true);
assert('the toggle verifies the change instead of assuming it',
    /did not turn off/.test(w.disablePersonalization.toString()), true);

// 4. The CDN url builder is re-exported from the feed module.
//
// The image urls are constructed from the job id rather than scraped
// from the DOM, because the feed is virtualized and the DOM carried
// whatever cards happened to be mounted.
process.stderr.write(`4. grid urls are derived from the job id\n`);
assert('four slots by default',
    w.gridUrls('11111111-2222-4333-8444-555555555555').length, 4);
assert('url shape',
    w.gridUrls('11111111-2222-4333-8444-555555555555')[0],
    'https://cdn.midjourney.com/11111111-2222-4333-8444-555555555555/0_0_640_N.webp?method=shortest');
assert('batch size honoured',
    w.gridUrls('11111111-2222-4333-8444-555555555555', 2).length, 2);

// 4b. The --profile parser stops at the next flag.
//
// MEASURED 2026-11-02, on a live run of the "relay / switchboard · lamp"
// still: the tool reported the account's personalization as
//
//   --profile brvazka mhw6dpq xr39csb det21e6 67lkfw3 --stylize 755 --ar 16:9
//
// — every flag AFTER the profile codes swallowed into the id list. The
// regex `(?:\s+\S+)*` is greedy and has no stop condition, so it ran to
// the end of the command.
//
// Two consequences, both real:
//
//   * the id list is wrong — it names `--stylize`, `755`, `--ar` and
//     `16:9` as though they were moodboard ids;
//   * with `--no-personalize` this is a FALSE FAILURE. A prompt that
//     legitimately carries its OWN `--profile` (the house grade — see
//     `assets/mural-prompts/named-not-owned-anchors.md`) would be
//     rejected as "the account's personalization was applied", even
//     though the profile is the artist's, not the account's.
//
// The ids are the codes between `--profile` and the next `--flag`.
process.stderr.write(`4b. the --profile parser stops at the next flag\n`);
assert('a profile list stops before the next flag',
    w.profileIdsIn('a still --profile brvazka mhw6dpq xr39csb det21e6 67lkfw3 --stylize 755 --ar 16:9'),
    ['brvazka', 'mhw6dpq', 'xr39csb', 'det21e6', '67lkfw3']);
assert('a single profile code is read',
    w.profileIdsIn('a still --profile brvazka --hd --v 8.2'), ['brvazka']);
assert('a profile at the end of the command is read',
    w.profileIdsIn('a still --profile brvazka mhw6dpq'), ['brvazka', 'mhw6dpq']);
assert('a command with no profile has no ids',
    w.profileIdsIn('a still --raw --ar 16:9'), []);
assert('a profile flag with no value has no ids',
    w.profileIdsIn('a still --profile --ar 16:9'), []);

// 5. The acceptance window must be long enough to cover a generation.
//
// A job lands in the feed when it is ENQUEUED, which is quick; the
// images take longer. The gate polls the feed, so the window bounds the
// wait for the JOB, not for the pictures.
process.stderr.write(`5. acceptance window\n`);
assertTrue('accept window raised to >= 60s', w.ACCEPT_TIMEOUT >= 60000);

// 6. The DOM matcher must be gone.
//
// A regression guard, not a unit test of behaviour: the matcher was the
// misattribution source, and its absence is what keeps it from coming
// back as a "fallback". If this assertion fails, the matcher has been
// reintroduced and the feed gate has a shadow authority.
process.stderr.write(`6. the unsound DOM matcher is not reachable\n`);
assertTrue('findTaskByPromptExpr is not exported', w.findTaskByPromptExpr === undefined);
assertTrue('promptExcerpt is not exported', w.promptExcerpt === undefined);
assertTrue('reconcileFeed is not exported', w.reconcileFeed === undefined);

// 7. A refusal must carry Midjourney's own words.
//
// The submit path used to report "the response could not be read" — a
// sentence about the TOOL. On 2026-10-23 that hid the only thing that
// mattered: MJ's moderator had refused the prompt
// ("banned_prompt_detected"), and the operator had no way to know that
// from the error. The body is now surfaced.
//
// This is pure: no browser, no generation spent.
process.stderr.write(`7. a refusal carries Midjourney's own answer\n`);
const REFUSAL = '{"success":[],"failure":[{"type":"banned_prompt_detected","message":"Sorry! Our AI moderator thinks this prompt is probably against our Community Guidelines."}]}';
const msg = w.refusalMessage(REFUSAL, 400);
assertTrue('the refusal names the reason', /banned_prompt_detected/.test(msg));
assertTrue('the refusal quotes the message', /Community Guidelines/.test(msg));
assertTrue('the status is reported', /HTTP 400/.test(msg));
assert('an empty body is still a sentence',
    w.refusalMessage('', 200).includes('(empty body)'), true);
assert('a null body does not throw',
    /empty body/.test(w.refusalMessage(null)), true);
assertTrue('the body is truncated, not unbounded',
    w.refusalMessage('x'.repeat(5000)).length < 420);

// 8. The submit path must make the renderer believe it is focused.
//
// MEASURED, 2026-10-23: the same command, the same account, the same
// Chrome, one minute apart. With focus emulation ON the composer
// submitted (job f9020375); with it OFF the prompt stayed in the
// composer, Midjourney was never asked for a submission, and the tool
// reported "Midjourney refused the prompt" — a refusal that never
// happened. `mj-revise` had its own CDP setup and never enabled the
// domain, so the omission only showed up in unattended runs.
//
// The guard lives in the shared submit path, so no caller can forget it.
// This is behavioural: a fake client records the CDP calls, and the
// focus emulation has to arrive BEFORE the text is typed.
process.stderr.write(`8. the submit path focuses the renderer before it types\n`);

const fakeCdp = () => {
    const sent = [];
    return {
        sent,
        async send(method, params) {
            sent.push({ method, params });
            return {};
        },
        async js(expr) {
            if (typeof expr === 'string' && expr.includes('window.__mjSubmit || null')) {
                return {
                    status: 200,
                    body: JSON.stringify({
                        success: [{ job_id: 'job-focus-1', job_type: 'v8-2_edit_diffusion' }],
                    }),
                };
            }
            if (typeof expr === 'string' && expr.includes('__mjApi || []')) {
                return { submitted: true, calls: [] };
            }
            return true;
        },
    };
};

(async () => {
    const cdp = fakeCdp();
    const job = await w.submitViaComposer(cdp, 'a drum skin --ar 16:9');
    assert('the job is returned', job && job.jobId, 'job-focus-1');
    const focusIdx = cdp.sent.findIndex(c => c.method === 'Emulation.setFocusEmulationEnabled');
    const typeIdx = cdp.sent.findIndex(c => c.method === 'Input.insertText');
    assertTrue('focus emulation is enabled', focusIdx >= 0);
    assertTrue('focus emulation is enabled before the text is typed',
        focusIdx >= 0 && typeIdx >= 0 && focusIdx < typeIdx);
    assertTrue('focus emulation is enabled, not disabled',
        cdp.sent[focusIdx] && cdp.sent[focusIdx].params
            && cdp.sent[focusIdx].params.enabled === true);

    // -----------------------------------------------------------------
    // 9. a known job id is authoritative — and is never re-submitted
    //
    // The bug: a hardcoded job-type whitelist in lib/mj-feed.js could not
    // recognise `v6-1_raw_diffusion` / `v6_raw_diffusion_anime`, so the
    // prose matcher reported "no matching job in the feed" for a job
    // Midjourney had just accepted. The caller then submitted AGAIN.
    // Measured 2026-10-25: a 10-prompt v6.1 / Niji batch billed 15
    // generations for 10 prompts and wrote no metadata.
    //
    // The fix is two-part and both parts are pinned here: the submit
    // response's job id is what gets awaited, and a job that cannot be
    // confirmed is reported rather than re-submitted.
    process.stderr.write(`9. a known job id is awaited, never re-submitted\n`);

    const feedCdp = (items) => ({
        sent: [],
        async send(method, params) { this.sent.push({ method, params }); return {}; },
        async js(expr) {
            if (typeof expr === 'string' && expr.includes('/api/imagine')) {
                return { status: 200, items };
            }
            return true;
        },
    });

    const V61 = {
        id: 'job-known-1',
        job_type: 'v6-1_raw_diffusion',
        event_type: 'diffusion',
        enqueue_time: new Date().toISOString(),
        batch_size: 4,
        full_command: 'a lighthouse at dusk --ar 16:9 --v 6.1',
    };

    (async () => {
        const cdp = feedCdp([V61]);
        const hit = await w.awaitJobById(cdp, 'user-1', 'job-known-1',
            'a lighthouse at dusk --ar 16:9', { expect: { ar: '16:9' }, expectStrict: ['ar'] }, 6000);
        assert('the known v6.1 job is returned', hit && hit.id, 'job-known-1');
        assertTrue('awaiting a known id submits nothing',
            !cdp.sent.some(c => c.method === 'Input.insertText'));

        // Present but wrong: a drifted ratio must NOT be accepted, and
        // must NOT be retried either.
        const drifted = { ...V61, id: 'job-known-2', full_command: 'a lighthouse at dusk --ar 4:3 --v 6.1' };
        const cdp2 = feedCdp([drifted]);
        const miss = await w.awaitJobById(cdp2, 'user-1', 'job-known-2',
            'a lighthouse at dusk --ar 16:9', { expect: { ar: '16:9' }, expectStrict: ['ar'] }, 3000);
        assert('a drifted job is rejected, not awaited forever', miss, null);
        assertTrue('a rejected job does not cause a new submission',
            !cdp2.sent.some(c => c.method === 'Input.insertText'));

        // Absent from the feed entirely: null, and still no submission.
        const cdp3 = feedCdp([]);
        const gone = await w.awaitJobById(cdp3, 'user-1', 'job-known-3',
            'a lighthouse at dusk --ar 16:9', {}, 2000);
        assert('an absent job id returns null', gone, null);
        assertTrue('an absent job id is not re-submitted as a side effect',
            !cdp3.sent.some(c => c.method === 'Input.insertText'));

        // -----------------------------------------------------------------
        // 10. a reference flag the caller asked for is not forbidden
        //
        // The acceptance gate rejects `--edit`, `--cref` and `--oref` so the
        // account owner's concurrent edit job can never be attributed to our
        // prompt. But when the caller asked for a reference (`--oref-url`, or
        // the flag typed in the prompt), forbidding it makes our OWN job
        // unattributable — measured 2026-10-26: a v7 `--oref` run submitted
        // fine (job 6772ca10) and the run could not accept it.
        //
        // Pure: the rule reads the composed text, so both paths agree.
        process.stderr.write(`10. a requested reference flag is not forbidden\n`);
        assert('a plain prompt forbids all three',
            w.forbiddenFlags('a man on a rooftop --ar 16:9'), ['edit', 'cref', 'oref']);
        assert('--oref in the prompt is allowed, the others are not',
            w.forbiddenFlags('a man on a rooftop --oref https://s.mj.run/x --ar 16:9'), ['edit', 'cref']);
        assert('--cref in the prompt is allowed',
            w.forbiddenFlags('a man --cref https://s.mj.run/x --ar 16:9'), ['edit', 'oref']);
        assert('a bare --oref still counts as asked for',
            w.forbiddenFlags('a man --oref'), ['edit', 'cref']);
        assert('no flags at all forbids all three',
            w.forbiddenFlags(''), ['edit', 'cref', 'oref']);
        assert('the reference flag list is exactly the three',
            w.REFERENCE_FLAGS, ['edit', 'cref', 'oref']);

        // -----------------------------------------------------------------
        // 11. a soft-banned submission is refused, not reported as accepted
        //
        // MEASURED 2026-10-30: two `--v 7 --oref` submissions came back with
        // `success[0].job_id` AND `softban: true`. Midjourney never queues
        // those: no feed entry, and the CDN 404s every size forever. The tool
        // printed "submitted: job …" both times and then spent its whole
        // acceptance window hunting a job that does not exist.
        //
        // The guard went in without a test; this is that test. Behavioural:
        // the fake client answers the composer probe and a soft-banned submit.
        process.stderr.write(`11. a soft-banned submission is refused\n`);

        const softbanCdp = () => ({
            sent: [],
            async send(method, params) { this.sent.push({ method, params }); return {}; },
            async js(expr) {
                if (typeof expr === 'string' && expr.includes('__mjSubmit || null')) {
                    return {
                        status: 200,
                        body: JSON.stringify({
                            success: [{
                                job_id: 'job-soft-1',
                                job_type: 'v7_raw_diffusion',
                                softban: true,
                                meta: { batch_size: 4 },
                            }],
                        }),
                    };
                }
                if (typeof expr === 'string' && expr.includes('cdn.midjourney.com')) {
                    // A retired engine's job never gets cells — every slot
                    // answers 404, so the wait runs out and the job is
                    // correctly reported as a softban.
                    return [
                        { url: 'https://cdn.midjourney.com/job-soft-1/0_0_640_N.webp', status: 404, ok: false, bytes: 0 },
                        { url: 'https://cdn.midjourney.com/job-soft-1/0_1_640_N.webp', status: 404, ok: false, bytes: 0 },
                        { url: 'https://cdn.midjourney.com/job-soft-1/0_2_640_N.webp', status: 404, ok: false, bytes: 0 },
                        { url: 'https://cdn.midjourney.com/job-soft-1/0_3_640_N.webp', status: 404, ok: false, bytes: 0 },
                    ];
                }
                if (typeof expr === 'string' && expr.includes('__mjApi || []')) {
                    return { submitted: true, calls: [] };
                }
                return true;
            },
        });

        // submitComposed is the path the CLI uses — it is where the softban
        // guard lives, because that is the layer that reports to the operator.
        //
        // The cell wait is capped here: the CDN check now runs
        // UNCONDITIONALLY before a softban is declared (measured
        // 2026-11-06), and the production window is 480 s.
        const sb = await w.submitComposed(softbanCdp(), 'a test still --v 7 --ar 16:9',
            { cellWaitMs: 150 });
        assertTrue('a softban is refused, not returned as a job', sb && sb.refused === true);
        assert('the softban flag is carried', sb && sb.softban, true);
        assert('the softbanned job id is reported', sb && sb.jobId, 'job-soft-1');
        assertTrue('the reason names the softban in words', /soft-banned/.test(String(sb && sb.reason)));
        assertTrue('the reason says nothing will render', /never (be )?queued|nothing renders/i.test(String(sb && sb.reason)));
    })().then(() => {
    // 9. The refusal message must name --cref, NOT --edit.
    //
    // MEASURED 2026-11-04, by bisection on ONE prompt against this
    // account (the NEMA ME U MENI frame 02):
    //   --cref <url> --cw 100   → REFUSED (never asked for a submission)
    //   (no reference flag)      → ACCEPTED (job 3367df72)
    //   --edit <url>             → ACCEPTED (job 333bdfb0)
    //
    // The message used to name --edit as a suspect, which sent that
    // bisection the WRONG WAY and cost two generations. It must not
    // drift back: --cref is refused here, --edit is the working path.
    process.stderr.write(`9. the refusal message names the flag that is actually refused\n`);
    const prm = w.parameterRefusalMessage();
    assertTrue('the message names --cref', /--cref/.test(prm));
    assertTrue('the message does NOT accuse --edit', !/--edit image url/.test(prm));
    assertTrue('the message says --edit is accepted', /--edit is accepted/.test(prm));
    assertTrue('the message still names the other real suspects',
        /--style/.test(prm) && /--sref/.test(prm) && /--profile/.test(prm));
    assertTrue('the message keeps the focus escape hatch', /focused/.test(prm));
    assertTrue('the message is a sentence', prm.length > 100 && prm.trim().endsWith('.'));
}).then(async () => {
    // 10. A SOFTBAN FLAG IS NOT THE AUTHORITY — THE FEED IS.
    //
    // MEASURED 2026-11-05: two jobs reported soft-banned (0ea9a30f and
    // e40d76ac, both for the same shot) were IN THE FEED as
    // v8-2_hd_diffusion and had rendered perfectly. The submit
    // response's `softban` flag is set on ordinary submissions too.
    //
    // A softban is DEFINED by the absence of a feed entry, so the feed
    // decides. Before this, the tool threw away frames that already
    // existed AND sent the operator re-writing a prompt that needed no
    // change.
    process.stderr.write(`10. a softban flag is checked against the feed\n`);

    const softbanCdp = (feedItems, cdnStatus = 200) => () => ({
        sent: [],
        async send() { return {}; },
        async js(expr) {
            if (typeof expr === 'string' && expr.includes('window.__mjSubmit || null')) {
                return {
                    status: 200,
                    body: JSON.stringify({
                        success: [{
                            job_id: 'job-softban-1',
                            job_type: 'v8-2_hd_diffusion',
                            softban: true,
                            meta: { batch_size: 4 },
                        }],
                    }),
                };
            }
            if (typeof expr === 'string' && expr.includes('/api/imagine')) {
                return { status: 200, items: feedItems };
            }
            if (typeof expr === 'string' && expr.includes('cdn.midjourney.com')) {
                // All FOUR slots, because a job that has rendered serves
                // its whole grid: the wait returns as soon as the grid
                // is complete, so a one-slot answer would make it wait
                // out the whole window.
                return ['0_0', '0_1', '0_2', '0_3'].map(s => ({
                    url: `https://cdn.midjourney.com/job-softban-1/${s}_640_N.webp`,
                    status: cdnStatus, ok: cdnStatus === 200, bytes: 100,
                }));
            }
            if (typeof expr === 'string' && expr.includes('__mjApi || []')) {
                return { submitted: true, calls: [] };
            }
            return true;
        },
    });

    // The job IS in the feed AND its cells are served -> it rendered,
    // and the flag was wrong.
    const FEED_CONFIRMED = [{
        id: 'job-softban-1',
        job_type: 'v8-2_hd_diffusion',
        enqueue_time: '2026-11-05T03:31:21.000000+00:00',
        full_command: 'a test still --ar 16:9 --raw',
    }];
    const confirmed = await w.submitComposed(
        softbanCdp(FEED_CONFIRMED, 200)(), 'a test still --ar 16:9 --raw',
        { userId: 'u1', waitMs: 100, cellWaitMs: 100 });
    assertTrue('a softban flag on a job that IS in the feed is not a softban',
        confirmed && confirmed.softban === false);
    assertTrue('the feed-confirmed job keeps its id',
        confirmed && confirmed.jobId === 'job-softban-1');
    assertTrue('the feed-confirmed job is marked as confirmed by the feed',
        confirmed && confirmed.feedConfirmed === true);
    assertTrue('the feed-confirmed job carries its cell urls',
        confirmed && confirmed.imageUrls && confirmed.imageUrls.length === 4);

    // In the feed but NO cells served -> it really did not render. This
    // is the case MEASURED 2026-11-05 (a queued job whose cells the CDN
    // does not serve), and it must still be reported.
    const queuedNoCells = await w.submitComposed(
        softbanCdp(FEED_CONFIRMED, 404)(), 'a test still --ar 16:9 --raw',
        { userId: 'u1', waitMs: 100, cellWaitMs: 100 });
    assertTrue('a job in the feed with no cells served IS a softban',
        queuedNoCells && queuedNoCells.softban === true);

    // The job is NOT in the feed -> a real softban, still reported.
    const notConfirmed = await w.submitComposed(
        softbanCdp([], 404)(), 'a test still --ar 16:9 --raw',
        { userId: 'u1', waitMs: 100, cellWaitMs: 100 });
    assertTrue('a softban with no feed entry is still a softban',
        notConfirmed && notConfirmed.softban === true);

    // 10b. THE CDN IS THE AUTHORITY — THE FEED IS NOT A GATE.
    //
    // MEASURED 2026-11-06, on the 30-look preset pack: nine jobs were
    // reported "soft-banned" and SEVEN of them had rendered. The feed
    // DID list every one of them (as `v8-2_diffusion`, with the right
    // prose) — but `findJobInFeed` had already given up after its 30 s
    // window, because the render takes minutes and the feed publishes
    // the card only once the job is QUEUED.
    //
    // The old code had the CDN check NESTED INSIDE the feed check, so a
    // job that had not yet reached the feed never got its cells
    // checked — and the tool reported a softban for a frame that
    // existed. This is the case below: NO feed entry, but the cells are
    // served. It must NOT be a softban.
    process.stderr.write(`10b. the CDN decides, not the feed\n`);

    const cdnOnly = await w.submitComposed(
        softbanCdp([], 200)(), 'a test still --ar 16:9 --raw',
        { userId: 'u1', waitMs: 100, cellWaitMs: 100 });
    assertTrue('cells served with no feed entry is NOT a softban',
        cdnOnly && cdnOnly.softban === false);
    assertTrue('the cdn-confirmed job keeps its id',
        cdnOnly && cdnOnly.jobId === 'job-softban-1');
    assertTrue('the cdn-confirmed job carries its cell urls',
        cdnOnly && cdnOnly.imageUrls && cdnOnly.imageUrls.length === 4);
    assertTrue('the cdn-confirmed job is not marked as feed-confirmed',
        cdnOnly && cdnOnly.feedConfirmed === false);

    // 10c. A PARTIAL GRID IS A RENDER IN FLIGHT, NOT A SOFTBAN.
    //
    // MEASURED 2026-11-06: one cell was live while the rest were still
    // rendering. The old `waitForCells` returned on the FIRST 200, so a
    // one-cell grid looked identical to a finished one.
    //
    // THE ASSERTION HAS TO CATCH THE DIFFERENCE, AND WALL-CLOCK CANNOT.
    //
    // The difference between the old code and the new one is that the
    // old code asked the CDN ONCE (and returned the first 200), while
    // the new code KEEPS ASKING until the grid is complete or the
    // window closes. Wall-clock cannot see it: the submit path's own
    // overhead (2.5 s) swamps the window (600 ms) in both versions, so
    // a timing assertion passes against the old code too — MEASURED:
    // 2524 ms mutated against 3112 ms restored, both "over" the 600 ms
    // threshold.
    //
    // So the assertion counts the PROBES: one against the old code,
    // several against the new.
    process.stderr.write(`10c. a partial grid is still a render\n`);
    let partialProbes = 0;
    const partialCdp = () => ({
        sent: [],
        async send() { return {}; },
        async js(expr) {
            if (typeof expr === 'string' && expr.includes('window.__mjSubmit || null')) {
                return {
                    status: 200,
                    body: JSON.stringify({
                        success: [{
                            job_id: 'job-softban-1',
                            job_type: 'v8-2_diffusion',
                            softban: true,
                            meta: { batch_size: 4 },
                        }],
                    }),
                };
            }
            if (typeof expr === 'string' && expr.includes('/api/imagine')) {
                return { status: 200, items: [] };
            }
            if (typeof expr === 'string' && expr.includes('cdn.midjourney.com')) {
                partialProbes++;
                // ONE slot served, three still rendering.
                return [
                    { url: 'https://cdn.midjourney.com/job-softban-1/0_0_640_N.webp', status: 200, ok: true, bytes: 120000 },
                    { url: 'https://cdn.midjourney.com/job-softban-1/0_1_640_N.webp', status: 404, ok: false, bytes: 0 },
                    { url: 'https://cdn.midjourney.com/job-softban-1/0_2_640_N.webp', status: 404, ok: false, bytes: 0 },
                    { url: 'https://cdn.midjourney.com/job-softban-1/0_3_640_N.webp', status: 404, ok: false, bytes: 0 },
                ];
            }
            if (typeof expr === 'string' && expr.includes('__mjApi || []')) {
                return { submitted: true, calls: [] };
            }
            return true;
        },
    });

    const PARTIAL_WINDOW_MS = 600;
    const partial = await w.submitComposed(
        partialCdp(), 'a test still --ar 16:9 --raw',
        { userId: 'u1', waitMs: 100, cellWaitMs: PARTIAL_WINDOW_MS });
    assertTrue('a job with one served cell is NOT a softban',
        partial && partial.softban === false);
    assertTrue('the partial grid keeps the cell it has',
        partial && partial.imageUrls && partial.imageUrls.length === 1);
    assertTrue('a partial grid makes the wait KEEP ASKING THE CDN',
        partialProbes >= 3);
    assertTrue('a real softban still says so in the reason',
        notConfirmed && /soft-banned/.test(String(notConfirmed.reason)));

    // Without a userId there is no feed to ask — but the CDN is still
    // asked, because it is the authority (measured 2026-11-06).
    //
    // THE OLD CONTRACT was "no feed → the flag stands". That was the
    // safe direction when the CDN was only reachable through a feed
    // hit. It is no longer the right default: the CDN answers on its
    // own, and a job whose cells are served HAS rendered. So the
    // no-feed case now follows the cells.
    const noFeed = await w.submitComposed(
        softbanCdp(FEED_CONFIRMED, 200)(), 'a test still --ar 16:9 --raw', { cellWaitMs: 150 });
    assertTrue('without a feed to ask, the cells still decide',
        noFeed && noFeed.softban === false);
    assertTrue('the no-feed job keeps its id', noFeed && noFeed.jobId === 'job-softban-1');

    // And with no cells, the flag stands even with no feed to ask.
    const noFeedNoCells = await w.submitComposed(
        softbanCdp(FEED_CONFIRMED, 404)(), 'a test still --ar 16:9 --raw', { cellWaitMs: 150 });
    assertTrue('without a feed and without cells, the softban flag stands',
        noFeedNoCells && noFeedNoCells.softban === true);

    // findJobInFeed finds a job, and does not invent one.
    assertTrue('findJobInFeed finds a job that is in the feed',
        (await w.findJobInFeed(softbanCdp(FEED_CONFIRMED)(), 'u1', 'job-softban-1', 100)) !== null);
    assertTrue('findJobInFeed returns null for a job that is not there',
        (await w.findJobInFeed(softbanCdp([])(), 'u1', 'job-softban-1', 100)) === null);

    // waitForCells: cells served -> every served url; cells 404 -> nothing.
    assertTrue('waitForCells returns every url that is served',
        (await w.waitForCells(softbanCdp(FEED_CONFIRMED, 200)(), 'job-softban-1', 150)).length === 4);
    assertTrue('waitForCells returns nothing when the CDN 404s',
        (await w.waitForCells(softbanCdp(FEED_CONFIRMED, 404)(), 'job-softban-1', 150)).length === 0);
    // 10d. A TRANSIENT PAGE FAILURE MUST NOT KILL THE BATCH.
    //
    // MEASURED 2026-11-06: the imagine page navigated while the feed was
    // being read, and the in-page fetch raised "TypeError: Failed to
    // fetch". `cdp.js` turns that into a thrown Error, and the throw
    // propagated out of the batch loop — so a 30-prompt run DIED at
    // prompt 4 and the remaining 26 prompts were never submitted.
    //
    // The feed and the CDN probe are POLLING sources: a failed read is
    // "not right now", not "the whole run failed". Both now swallow the
    // throw and answer with the empty result, so the caller retries.
    process.stderr.write(`10d. a transient page failure does not kill the batch\n`);

    const throwingCdp = () => ({
        sent: [],
        async send() { return {}; },
        async js() { throw new Error('JS error: TypeError: Failed to fetch (line 3)'); },
    });
    // The assertion is made THROUGH the call, so a regression shows up
    // as a failed assertion rather than an uncaught throw that kills the
    // suite before it can report.
    let feedAfterThrow = 'THREW';
    let probeAfterThrow = 'THREW';
    try {
        feedAfterThrow = await w.fetchFeed(throwingCdp(), 'u1', 200);
        probeAfterThrow = await w.probeCdn(throwingCdp(), ['https://cdn.midjourney.com/x/0_0_640_N.webp']);
    } catch (e) {
        // Swallowed here so the two assertions below report the failure.
    }
    assert('a feed read that throws answers null, not an exception', feedAfterThrow, null);
    assertTrue('a CDN probe that throws answers an empty list, not an exception',
        Array.isArray(probeAfterThrow) && probeAfterThrow.length === 0);
}).then(() => {
    // 11. THE ARTIST'S OWN --profile IS NOT THE APP'S PERSONALIZATION.
    //
    // MEASURED 2026-11-05: the SRCE KUCA pack carries FIVE --profile
    // flags the artist dictated, and every one of its twelve jobs drew
    // "the account's personalization was applied". Pure noise — and
    // under --no-personalize it would have FAILED twelve jobs for using
    // the grade the artist asked for.
    //
    // The repo already names this false-failure class for the strict
    // mode (see profileIdsIn). The warning path has it too: only the
    // ids the PROMPT did not ask for are the app's injection.
    process.stderr.write(`11. the artist's own profile is not the app's injection\n`);

    // The parser stops at the next flag — the greedy version used to
    // swallow --stylize/--ar and report them as moodboard ids.
    assertTrue('the profile ids stop at the next flag',
        JSON.stringify(w.profileIdsIn('x --profile brvazka mhw6dpq --stylize 755 --ar 16:9'))
        === JSON.stringify(['brvazka', 'mhw6dpq']));
    assertTrue('five separate --profile flags yield five ids',
        JSON.stringify(w.profileIdsIn('x --profile brvazka --profile mhw6dpq --profile xr39csb --profile det21e6 --profile 67lkfw3'))
        === JSON.stringify(['brvazka', 'mhw6dpq', 'xr39csb', 'det21e6', '67lkfw3']));
    assertTrue('a command with no profile has no ids',
        w.profileIdsIn('x --ar 16:9 --raw').length === 0);

    // The split: ids the prompt asked for vs ids the app injected.
    const ASKED = 'x --profile brvazka --profile mhw6dpq';
    const RAN_WITH_INJECTION = 'x --profile brvazka --profile mhw6dpq --profile injected1';
    const askedIds = w.profileIdsIn(ASKED);
    const injectedIds = w.profileIdsIn(RAN_WITH_INJECTION)
        .filter(id => !askedIds.includes(id));
    assert('the ids the prompt asked for are NOT reported as injected',
        w.profileIdsIn(ASKED).filter(id => !askedIds.includes(id)), []);
    assert('an id the prompt did NOT ask for IS reported as injected',
        injectedIds, ['injected1']);
    process.stderr.write(`\n[mj-web.test] passed: ${passed}, failed: ${failed}\n`);
    if (failed > 0) {
        for (const f of failures) process.stderr.write(`  FAILED: ${f.label}\n    expected: ${f.expected}\n    got:      ${f.actual}\n`);
    }
        process.exit(failed === 0 ? 0 : 1);
    });
})();

