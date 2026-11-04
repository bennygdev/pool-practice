import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { playableStroke } from '../physics/CueReach.js';
import { cueAt } from '../physics/ClothPath.js';
import { PROFILES } from '../match/AILevels.js';
import { isSnookered, canBeSnookered } from './EscapeSearch.js';
import { potChance, safetyLeft } from './ShotOdds.js';
import { ThinkAhead } from './ThinkAhead.js';

/**
 * The coach's advice: what to play from here (pot, position, safety, escape,
 * spray or break), picked from ShotAdvisor's plans and explained in plain
 * English, with what to draw on the cloth. A pot is planned three balls
 * ahead (ThinkAhead): the tip and pace for this ball, why that tip, and the
 * balls after it.
 */

// Everything is judged for an experienced player: the hard AI's accuracy
// (2 to 5 years in) and its brain's bars for when to shoot (shootP) and
// what a safety must hold the opponent to (safeGood). Unlike the hard AI,
// which only trusts a safety that leaves less than its own pot chance
// (overconfident on purpose), the coach plays safe whenever one is that
// good. A pot's margin is the shot's own. The chip goes green from
// CHANCE_GOOD and amber from CHANCE_FAIR.
const EXPERIENCED = PROFILES.hard;
const CHANCE_GOOD = 0.7, CHANCE_FAIR = 0.4;

/**
 * The full recommendation for whoever is at the table, from `advisor`'s
 * plans. `ctx` is { targets, opponents, matchPlay, tableOpen, nextFor,
 * rules }, with the legal balls for each side. With `matchPlay` false (free
 * practice) it always takes a pot when there is one. A pot returns
 * { kind: 'think', headline } for the caller to run the plan (thinkAhead)
 * and finish with advisePlan. Snookered on every legal ball, it returns
 * { kind: 'escape', targets, headline } for the caller to run the escape
 * search (EscapeSearch) and finish with adviseEscape.
 */
export function advise(advisor, ctx){
    const { targets, opponents = [], matchPlay = false, tableOpen = false,
            rules = null } = ctx;

    if (!targets.length){
        return { kind: 'none', headline: 'Nothing legal to shoot at.', detail: '' };
    }

    if (tableOpen){
        // One legal ball only (9-ball's 1): the break has to go through it.
        const brk = advisor.planBreak(targets.length === 1 ? targets[0] : null);
        if (brk) return describeBreak(brk, rules);
    }

    const rule = shootRule(advisor.game.mode);
    const easiest = easiestPot(advisor, targets);

    // With no pot up to the bar, a safety that holds the opponent under
    // safeGood is the play. Safeties are costly, so only work them out when
    // they could matter. The bar is for the easiest pot, not the one the
    // plan takes: a harder pot for position is the plan's call.
    const safety = matchPlay && (!easiest || easiest.p < rule.shootP)
        ? safestSafety(advisor, targets, opponents, rules, rule.safeties) : null;

    if (easiest){
        if (safety && safety.left.p < rule.safeGood) return describeSafety(safety, easiest);
        return { kind: 'think', safety, easiest, headline: 'Thinking three balls ahead…',
                 detail: 'Playing out the strokes on this ball and the next two.' };
    }

    // No pot: a safety beats an escape whenever there is one.
    if (safety) return describeSafety(safety, null);

    if (canBeSnookered(matchPlay, rules) && targets.every(b => isSnookered(advisor.game, b))){
        return { kind: 'escape', targets, headline: 'Snookered — working out the way out…', detail: '' };
    }

    const spray = advisor.planSpray(targets);
    if (spray) return describeSpray(spray, false);
    return lastResort(advisor, targets);
}

/** The coach's answer once the escape search started on advise's 'escape'
    result is done: its route, or the foul to accept. */
export function adviseEscape(advisor, search, ctx){
    if (search.best) return describeEscape(search.best, ctx.rules);
    return lastResort(advisor, ctx.targets);
}

/** The plan for advise's 'think' result: the run from here, judged for an
    experienced player, the stick raised `userElev` (null: no stick). Step
    it until done, then advisePlan. */
export function thinkAhead(advisor, ctx, userElev = null){
    const rule = shootRule(advisor.game.mode);
    return new ThinkAhead(advisor, ctx, { judge: EXPERIENCED, shots: rule.shots,
                                          minP: ctx.matchPlay ? rule.shootP : 0, userElev });
}

/** The coach's answer once `plan` (thinkAhead, for `advice`) is done: the
    pot it starts with, the tip and pace and why, and the balls after it.
    In a match, a pot that can't be played over the bar gives way to a
    safety that holds the opponent under it. */
export function advisePlan(advisor, plan, advice, ctx){
    const { targets, opponents = [], matchPlay = false, rules = null } = ctx;
    const rule = shootRule(advisor.game.mode);
    let safety = advice.safety;
    const best = plan.best;
    if (!best) return safety ? describeSafety(safety, null) : lastResort(advisor, targets);
    const position = { ...best, next: best.plan.length ? best.plan[0].shot : null };
    const odds = potOdds(advisor.game, best.shot, position);
    if (matchPlay && odds.p < rule.shootP){
        if (!safety) safety = safestSafety(advisor, targets, opponents, rules, rule.safeties);
        if (safety && safety.left.p < rule.safeGood) return describeSafety(safety, { shot: best.shot, p: odds.p });
    }
    return describePot({ shot: best.shot, position, odds, plan, easiest: advice.easiest },
                       safety, matchPlay, rule, advisor);
}

/** Nothing reachable: hit a legal ball through whatever is in the way. */
function lastResort(advisor, targets){
    const desperate = advisor.planSpray(targets, false);
    if (desperate) return describeSpray(desperate, true);
    return { kind: 'none', headline: 'No legal shot found.',
             detail: 'Nothing reachable — hit the safest ball you can and accept the foul.' };
}

/** The hard AI's rule for when to shoot (AILevels brain), with its Heyball
    bar on the tight-pocketed table. */
function shootRule(mode){
    const brain = EXPERIENCED.brain;
    return mode === 'snooker' && brain.heyball ? { ...brain, ...brain.heyball } : brain;
}

/** The likeliest pot on the table, banks too, by an experienced player's
    chance at its natural pace: { shot, p }, or null with nothing on. */
function easiestPot(advisor, targets){
    const mode = advisor.game.mode;
    let best = null;
    for (const shot of advisor.assist.candidates(targets, true)){
        const p = potChance(shot, EXPERIENCED, { pace: shot.power, mode }).p;
        if (!best || p > best.p) best = { shot, p };
    }
    return best;
}

/** Of the advisor's best `count` safeties, the one that leaves the opponent
    the lowest pot chance for an experienced player, with what it leaves
    ({ p, shot }) as `left`. 9-ball: a safety that leaves both balls short
    of a cushion is a foul. */
function safestSafety(advisor, targets, opponents, rules, count){
    let list = advisor.safetyCandidates(targets, opponents);
    if (rules && rules.requiresRailAfterContact) list = list.filter(s => s.railOk);
    let best = null;
    for (const s of list.slice(0, count)){
        const left = safetyLeft(advisor.game, s, opponents, EXPERIENCED);
        if (!best || left.p < best.left.p) best = { ...s, left };
    }
    return best;
}

/** `shot` played the way the coach says (the position's pace and tip, from
    the lowest cue the rails allow): an experienced player's chance of
    potting it and its margin (ShotOdds.potChance). */
function potOdds(game, shot, position){
    const st = playableStroke(game, game.cueball.mesh.position, shot.aimDir,
                              position ? position.x : 0, position ? position.y : 0, 0);
    return potChance(shot, EXPERIENCED, { pace: position ? position.power : shot.power,
                                          x: st.x, y: st.y, elev: st.elev, mode: game.mode });
}

/* ---------- Plain-English description ---------- */

/** Name a pocket the way a player would: foot end (+x, the rack) or head
    end, left/right looking up the table from the head. */
function pocketLabel(pocket){
    const end = pocket.x > 0 ? 'foot' : 'head';
    const side = pocket.z > 0 ? 'right' : 'left';
    return pocket.corner ? `${end}-${side} corner` : `${side} middle pocket`;
}

/** Which way the object ball is being cut, seen down the aim line. */
function cutSide(shot){
    const a = shot.aimDir;
    const C = shot.objectPath[0], P = shot.objectPath[1];
    const ux = P.x - C.x, uz = P.z - C.z;
    const len = Math.hypot(ux, uz) || 1;
    // Positive = the object ball departs right of the cue ball's line.
    const cross = a.x * (uz / len) - a.z * (ux / len);
    return cross > 0 ? 'right' : 'left';
}

/** Roughly where on the table a point is, in words. */
function zoneLabel(p){
    const end = p.x > Table.LENGTH / 4 ? 'the foot end'
              : p.x < -Table.LENGTH / 4 ? 'the head end'
              : 'mid-table';
    if (Math.abs(p.z) > RAIL_Z - 0.13){
        return `${end}, tight to the ${p.z > 0 ? 'right' : 'left'} rail`;
    }
    if (Math.abs(p.z) < 0.12) return `${end}, up the middle`;
    return `${end}, ${p.z > 0 ? 'right' : 'left'} of centre`;
}

/** A cushion a ball meets at `p` (on its rail line), named as pockets are:
    the foot cushion (the rack end) or the head, left or right side looking
    up from the head. */
export function cushionLabel(p){
    if (Math.abs(p.x) === RAIL_X) return p.x > 0 ? 'foot cushion' : 'head cushion';
    return p.z > 0 ? 'right side cushion' : 'left side cushion';
}

/** An escape's route in words: "kick off the foot cushion, then the right
    side cushion onto the 3", or a thin hit past the ball in the way. */
export function escapeRoute(esc){
    return esc.rails
        ? `kick off the ${esc.cushions.map(cushionLabel).join(', then the ')} onto the ${esc.ball.id}`
        : `clip the ${esc.ball.id} past the ball in the way`;
}

/** A chance (0-1) as "nearly every time" or "about 7 times in 10". */
export function timesInTen(p){
    const tens = Math.round(p * 10);
    if (tens <= 0) return 'hardly ever';
    if (tens === 1) return 'about once in 10';
    return tens >= 10 ? 'nearly every time' : `about ${tens} times in 10`;
}

/** Follow / stop / draw, as the spin pad would read it. */
export function spinLabel(y){
    if (y > 0.2) return y > 0.5 ? 'plenty of follow' : 'a touch of follow';
    if (y < -0.2) return y < -0.5 ? 'plenty of draw' : 'a touch of draw';
    return 'centre ball';
}

/** The whole tip position in words: height as spinLabel has it, plus
    the side, from the shooter's point of view (+x is right). */
export function tipLabel(x, y){
    const height = spinLabel(y);
    const ax = Math.abs(x);
    if (ax < 0.2) return height;
    const side = `${ax > 0.5 ? 'plenty of' : 'a touch of'} ${x > 0 ? 'right' : 'left'} english`;
    return height === 'centre ball' ? side : `${height} with ${side}`;
}

function powerPct(impulse){
    return Math.round((impulse / MAX_IMPULSE) * 100);
}

/** "a 15° cut", "an 18° cut". */
function aCut(deg){
    const an = deg === 8 || deg === 11 || deg === 18 || (deg >= 80 && deg < 90);
    return `${an ? 'an' : 'a'} ${deg}° cut`;
}

/** A pot in a few words: "a 15° cut on the 5 into the right middle pocket"
    (without the pocket when `pocket` is false). */
function potPhrase(shot, pocket = true){
    const id = shot.ball.id, into = pocket ? ` into the ${pocketLabel(shot.pocket)}` : '';
    if (shot.bank) return `a bank on the ${id}${into}`;
    if (shot.rail) return `the ${id} along the rail${into}`;
    if (shot.cutDeg <= 4) return `the ${id} dead straight${into}`;
    return `${aCut(shot.cutDeg)} on the ${id}${into}`;
}

/** The balls in a row an experienced player pots on average, from the
    chance of the first (`p`) and the planned ones after it (`steps`). */
function ballsInRow(p, steps){
    let all = p, sum = p;
    for (const s of steps){ all *= s.p; sum += all; }
    return sum;
}

/** What the cue ball is doing as it reaches the object ball, for the
    stroke `position` plays: still spinning back, sliding with next to no
    spin (a stun), or rolling forward. */
function contactSpin(shot, position){
    const q = shot.cuePath[0], g = shot.cuePath[1];
    const at = cueAt(position.power * MAX_IMPULSE, { x: position.x, y: position.y, elev: position.elev || 0 },
                     Math.hypot(g.x - q.x, g.z - q.z));
    if (!at || at.v < 1e-3) return 'stun';
    const k = at.wR / at.v;
    return k < -0.3 ? 'back' : k > 0.3 ? 'roll' : 'stun';
}

/** How the cue ball comes off the object ball for its spin at contact. A
    stunned cue ball leaves square to the object ball's path (the 90° rule);
    topspin bends it forward of that line, backspin behind it. */
function departureLine(spin, id, cutDeg){
    if (cutDeg <= 4){
        if (spin === 'back') return `The cue ball still has backspin when it meets the ${id}, so it comes back toward you.`;
        if (spin === 'roll') return `The cue ball is rolling when it meets the ${id}, so it follows on through.`;
        return `The cue ball meets the ${id} sliding, with next to no spin, so it stops about where it hits (a stop shot).`;
    }
    if (spin === 'back') return `The cue ball still has backspin when it meets the ${id}, so it comes off ` +
                                `behind the 90° line (square to the ${id}'s path), back toward you.`;
    if (spin === 'roll') return `The cue ball is rolling when it meets the ${id}, so it bends forward of the ` +
                                `90° line (square to the ${id}'s path).`;
    return `The cue ball meets the ${id} sliding, with next to no spin (a stun), so it leaves along the 90° line, ` +
           `square to the ${id}'s path.`;
}

/** What the tip (shown on the panel's pad) does to the cue ball, and where
    it should stop. */
function tipParagraph(shot, position){
    const id = shot.ball.id;
    const lines = [];
    if (position.pi > 0) lines.push('Hit it firmer than the pot alone needs, to carry the cue ball there.');
    lines.push(departureLine(contactSpin(shot, position), id, shot.cutDeg));
    const next = position.plan[0];
    lines.push(`It should stop in the yellow ring, around ${zoneLabel(position.rest)}` +
               (next ? `, leaving ${potPhrase(next.shot)} (${timesInTen(next.p)}).` : '.'));
    if (Math.abs(position.x) >= 0.2) lines.push('Side pushes the cue ball a little off your line (squirt), so allow for it.');
    return lines.join(' ');
}

/** Why this tip and not the plain one: what the shadow search saw centre
    ball (and, for side english, the same stroke without the side) do at the
    same pace. The next ball usually shows the difference; when it doesn't,
    the ball after it does (balls in a row on average), or the pace
    tolerance (the finalists' re-runs a tenth soft and hard). `chance` is
    the chosen stroke's pot chance. Null when the plan wasn't simulated. */
function whyParagraph(advisor, shot, position, search, chance){
    if (!search || !position.searched) return null;
    const id = shot.ball.id;
    const same = (a, b) => a.x === b.x && a.y === b.y && a.power === b.power;
    const resultOf = t => search.results.find(r => same(r, t)) || null;
    const chosen = resultOf(position);
    const chosenRow = ballsInRow(chance, position.plan);
    // The last run of a stroke is its aim-corrected one when it got one.
    const ran = filter => search.tried.filter(filter).pop() || null;

    // What stroke `t` would do instead, in words, or null when it would do
    // about as well.
    const outcome = t => {
        if (t.scratch){
            const at = t.scratchAt || t.rest;
            let pocket = null, d = Infinity;
            for (const p of advisor.assist.pockets){
                const e = Math.hypot(p.x - at.x, p.z - at.z);
                if (e < d){ d = e; pocket = p; }
            }
            return `the cue ball would go in the ${pocketLabel(pocket)}`;
        }
        if (!t.potted) return `the ${id} would not drop`;
        const r = resultOf(t);
        const where = `the cue ball would stop around ${zoneLabel(t.rest)}`;
        const next = r && r.plan && r.plan[0];
        if (!next) return `${where}, with no clear shot on the next ball`;
        const leave = `${potPhrase(next.shot, false)} (${timesInTen(next.p)})`;
        const mine = position.plan[0];
        if (!mine || next.p < mine.p - 0.1) return `${where}, leaving ${leave}`;
        const row = typeof r.p === 'number' ? ballsInRow(r.p, r.plan) : null;
        if (row !== null && row < chosenRow - 0.15){
            const after = r.plan[1] ? `the ${r.plan[1].shot.ball.id}` : 'the ball after';
            return `${where}: ${leave}, but from there ${after} is harder (about ${row.toFixed(1)} balls ` +
                   `in a row on average, instead of ${chosenRow.toFixed(1)})`;
        }
        return null;
    };
    // As good on the leave: the chosen stroke won on pace tolerance, or by
    // a hair.
    const sturdier = t => {
        const r = resultOf(t);
        return !!r && !!chosen && typeof r.soft === 'number' && typeof chosen.soft === 'number'
               && search.robustScore(r) < search.robustScore(chosen) - 0.01;
    };

    const reasons = [], plainer = [];
    let paceWins = false;
    const plainHeight = Math.abs(position.y) < 0.2;
    // Centre ball: the tip-0 stroke (raised only where the stick can't
    // reach), centre-line, at the chosen pace.
    const centre = ran(t => t.x === 0 && t.pi === position.pi && Math.abs(t.y) === Math.min(
        ...search.tried.filter(u => u.x === 0 && u.pi === position.pi).map(u => Math.abs(u.y))));
    if (!plainHeight && centre && !same(centre, position)){
        const instead = outcome(centre);
        if (instead) reasons.push(`Why ${position.y < 0 ? 'the draw' : 'the follow'}: with centre ball, ${instead}.`);
        else { plainer.push('centre ball'); paceWins = paceWins || sturdier(centre); }
    }
    const side = Math.abs(position.x) >= 0.2;
    if (side){
        const twin = search.tried.filter(t => t.x === 0 && t.pi === position.pi && t.potted && !t.scratch)
            .sort((a, b) => Math.abs(a.y - position.y) - Math.abs(b.y - position.y))[0];
        const instead = twin && outcome(twin);
        if (instead) reasons.push(`Why the side: without it, ${instead}.`);
        else if (twin){ plainer.push('no side'); paceWins = paceWins || sturdier(twin); }
    }
    if (plainer.length){
        const which = plainer.length > 1 ? 'Centre ball or no side' : plainer[0] === 'no side' ? 'The same stroke without side'
                                                                  : 'Centre ball';
        reasons.push(`${which} would do nearly as well` +
                     (paceWins ? ', but this stroke still leaves a shot if the pace is a little off.' : '.'));
    }
    if (side) reasons.push('Side mostly works off a cushion: it changes the angle the cue ball comes off it.');
    if (!reasons.length && plainHeight){
        reasons.push('Centre ball is the plainest stroke, and here it already gets there.');
    }
    return reasons.join(' ');
}

/** The run: this ball and the ones after it, with the chance an
    experienced player pots them all, and an easier first pot passed up. */
function runParagraph(shot, chance, position, easiest){
    const steps = position.plan;
    if (!steps.length) return null;
    const parts = [`the ${shot.ball.id} now`];
    steps.forEach((s, i) => {
        let part = `then the ${s.shot.ball.id} into the ${pocketLabel(s.shot.pocket)}`;
        if (i === 0 && s.rest && steps.length > 1) part += ` with ${tipLabel(0, s.y)} to the faint ring`;
        if (s.last) part += ' to finish';
        parts.push(part);
    });
    let all = chance;
    for (const s of steps) all *= s.p;
    const count = ['both', 'all three', 'all four'][steps.length - 1] || `all ${steps.length + 1}`;
    const lines = [`Thinking ahead: ${parts.join(', ')}. An experienced player pots ${count} ${timesInTen(all)} ` +
                   `(about ${ballsInRow(chance, steps).toFixed(1)} balls in a row on average).`];
    // The easiest pot (at its natural pace) when it beats this one: another
    // ball, another pocket, or this very pot played plainly.
    if (easiest && easiest.p > chance + 0.05){
        const e = easiest.shot;
        if (e.ball !== shot.ball){
            lines.push(`The ${e.ball.id} is an easier pot (${timesInTen(easiest.p)}), but starting with the ` +
                       `${shot.ball.id} sets up the next balls better.`);
        } else if (e.pocket !== shot.pocket || !!e.bank !== !!shot.bank){
            lines.push(`The ${pocketLabel(e.pocket)} is the easier pocket (${timesInTen(easiest.p)}), but ` +
                       'this one sets up the next balls better.');
        } else {
            lines.push(`Played plainly, the ${shot.ball.id} goes ${timesInTen(easiest.p)}; this stroke costs ` +
                       'a little of that, but it sets up the next balls.');
        }
    }
    return lines.join(' ');
}

function describePot({ shot, position, odds, plan = null, easiest = null }, safety, matchPlay, rule, advisor = null){
    const chance = odds.p;
    const pocket = pocketLabel(shot.pocket);
    const side = cutSide(shot);
    const cut = shot.cutDeg;
    // The pace the position search settled on, not the bare pot pace.
    const pct = Math.round((position ? position.power : shot.power) * 100);

    let headline;
    if (shot.bank) headline = `Bank the ${shot.ball.id} into the ${pocket}.`;
    else if (shot.rail) headline = `Run the ${shot.ball.id} down the rail into the ${pocket}.`;
    else headline = `Pot the ${shot.ball.id} in the ${pocket}.`;

    const lines = [];
    if (cut <= 4){
        lines.push(`Dead straight — ~${pct}% power.`);
    } else {
        lines.push(`Cut it ${cut}° to the ${side} — strike the ${side === 'right' ? 'left' : 'right'} ` +
                   `side of the ball — at ~${pct}% power.`);
    }
    if (shot.bank){
        lines.push('It goes off the cushion first, so aim at the mirrored pocket, not the pocket.');
    }
    if (shot.rail){
        lines.push('Hugging the cushion: aim it along the rail into the jaw, not at the hole.');
    }

    if (odds.margin !== null){
        // The angle is what the player controls; the millimetres at the
        // ghost ball are small whenever the cue ball is close.
        const mm = Math.round(odds.margin * 1000);
        const deg = odds.marginDeg >= 1 ? odds.marginDeg.toFixed(1) : odds.marginDeg.toFixed(2);
        lines.push(odds.marginDeg < 0.05 ? 'There is almost no margin for error.'
                   : `Aim margin: ${deg}° either way, ${mm < 1 ? 'under 1' : mm} mm at the ghost ball.`);
    }
    lines.push(`An experienced player pots it ${timesInTen(chance)}.`);

    // Below the bar: the safety was weighed and lost.
    if (matchPlay && chance < rule.shootP){
        lines.push(safety
            ? 'Not a gimme, but it beats what a safety would leave you.'
            : 'Not a gimme, but there is no safety worth playing instead.');
    }

    const paragraphs = [lines.join(' ')];
    const steps = position && position.plan ? position.plan : [];
    if (position && position.rest){
        paragraphs.push(tipParagraph(shot, { ...position, plan: steps }));
        const why = advisor && whyParagraph(advisor, shot, { ...position, plan: steps }, plan && plan.search, chance);
        if (why) paragraphs.push(why);
    }
    const run = runParagraph(shot, chance, { ...position, plan: steps }, easiest);
    if (run) paragraphs.push(run);

    return {
        kind: 'pot', shot, position, potChance: chance,
        confidence: chance >= CHANCE_GOOD ? 'good'
                  : chance >= CHANCE_FAIR ? 'fair' : 'risky',
        headline,
        detail: paragraphs.join('\n'),
        aimDir: shot.aimDir,
        spinX: position ? position.x : 0,
        spinY: position ? position.y : 0,
        power: position ? position.power : shot.power,
        cuePath: shot.cuePath,
        objectPath: shot.objectPath,
        ghost: shot.cuePath[1],
        cueRest: position ? position.rest : null,
        // Where the cue ball should go after the next ball, for the one after.
        laterRests: steps.length > 1 && steps[0].rest ? [steps[0].rest] : [],
    };
}

function describeSafety(safety, pot){
    const lines = [];
    lines.push(`Play the ${safety.ball.id} at ~${powerPct(safety.impulse)}% power — a full, ` +
               'straight hit, no pot attempt.');
    lines.push(`The cue ball should settle around ${zoneLabel(safety.cueRest)} ` +
               `and the ${safety.ball.id} around ${zoneLabel(safety.objRest)}.`);
    const left = safety.left;
    if (left.shot){
        lines.push(`Best they'd have left is the ${left.shot.ball.id} into the ` +
                   `${pocketLabel(left.shot.pocket)}, ${aCut(left.shot.cutDeg)} an experienced ` +
                   `player makes ${timesInTen(left.p)}.`);
    } else {
        lines.push('That leaves them nothing on — they have to kick or foul.');
    }
    if (pot){
        lines.push(`You could take the ${pot.shot.ball.id} instead, but an experienced player ` +
                   `pots it only ${timesInTen(pot.p)}, and a miss hands over the table.`);
    }

    return {
        kind: 'safety', shot: safety, leftChance: left.p,
        confidence: left.p < 0.2 ? 'good' : 'fair',
        headline: pot ? 'Play safe — the pot is not worth the risk.'
                      : 'No pot on. Play safe.',
        detail: lines.join(' '),
        aimDir: safety.dir,
        spinY: 0,
        power: safety.impulse / MAX_IMPULSE,
        cuePath: safety.cuePath,
        objectPath: safety.objectPath,
        ghost: safety.cuePath[1],
        cueRest: safety.cueRest,
        objRest: safety.objRest,
    };
}

function describeEscape(esc, rules = null){
    const id = esc.ball.id;
    const pct = Math.round(esc.power * 100);
    const tip = tipLabel(esc.x, esc.y);
    const lines = [];
    lines.push(esc.rails
        ? `Every straight line to a legal ball is blocked. Send the cue ball off the ` +
          `${esc.cushions.map(cushionLabel).join(', then the ')} at ~${pct}% power with ${tip}.`
        : `The straight line is mostly blocked, but there is a gap: clip the edge of the ${id} ` +
          `at ~${pct}% power with ${tip}.`);
    lines.push(`It makes a legal hit${rules && rules.requiresRailAfterContact ? ' (with a cushion after it)' : ''} ` +
               `${timesInTen(esc.chance)} for a club player.`);
    if (esc.cueRest){
        lines.push(`The cue ball should settle around ${zoneLabel(esc.cueRest)}` +
                   (esc.objRest ? ` and the ${id} around ${zoneLabel(esc.objRest)}.` : '.'));
    }
    lines.push('Making contact is the whole job here — miss it and it is a foul with ball in hand against you.');
    return {
        kind: 'escape', shot: esc,
        confidence: esc.chance >= 0.9 ? 'good' : esc.chance >= 0.6 ? 'fair' : 'risky',
        headline: `Snookered — ${escapeRoute(esc)}.`,
        detail: lines.join(' '),
        aimDir: esc.dir,
        spinX: esc.x,
        spinY: esc.y,
        power: esc.power,
        cuePath: esc.cuePath,
        objectPath: null,
        ghost: esc.contact,
        cueRest: esc.cueRest,
        objRest: esc.objRest,
    };
}

function describeSpray(spray, desperate){
    return {
        kind: 'spray', shot: spray,
        confidence: 'risky',
        headline: desperate
            ? `Nothing legal is reachable — accept the foul on the ${spray.ball.id}.`
            : `No pot and no safety — hit the ${spray.ball.id} firmly.`,
        detail: desperate
            ? 'There is no clear line and no kick onto a legal ball, so this is damage ' +
              'limitation: hit through at full power and hope the spread helps you.'
            : 'Nothing constructive is on. Hit it hard enough to scatter the pack and ' +
              'give yourself something next visit.',
        aimDir: spray.dir,
        spinY: 0,
        power: spray.impulse / MAX_IMPULSE,
        cuePath: spray.cuePath,
        objectPath: null,
        ghost: spray.cuePath[1],
        cueRest: null,
    };
}

function describeBreak(brk, rules = null){
    const nine = rules ? rules.id === '9ball' : false;
    return {
        kind: 'break', shot: brk,
        confidence: 'good',
        headline: 'Break: hit the pack full, at full power.',
        detail: nine
            ? 'Put the cue ball on the head string about a hand\'s width off a long rail, then drive ' +
              `square into the ${brk.ball.id} at the front with centre ball and everything you have. ` +
              'On a tight rack the push runs through the pack and sends the far wing ball at its corner.'
            : 'Put the cue ball on the head string about 15 cm off centre (half a diamond) and drive square into ' +
              `the ${brk.ball.id} at the front with centre ball and everything you have. The second-row ` +
              'balls fly back toward the side pockets and the corner balls run round the table.',
        aimDir: brk.dir,
        spinY: 0,
        // The break bar's full 150%: at 120% the same break pots half as often.
        power: brk.impulse / MAX_IMPULSE,
        cuePath: brk.cuePath,
        objectPath: null,
        ghost: brk.cuePath[1],
        cueRest: null,
    };
}
