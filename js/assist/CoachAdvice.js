import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { playableStroke } from '../physics/CueReach.js';
import { PROFILES } from '../match/AILevels.js';
import { isSnookered, canBeSnookered } from './EscapeSearch.js';
import { potChance, shotValue, safetyLeft, WIN_VALUE } from './ShotOdds.js';

/**
 * The coach's advice: what to play from here (pot, position, safety, escape,
 * spray or break), picked from ShotAdvisor's plans and explained in plain
 * English, with what to draw on the cloth.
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
 * practice) it always takes the best shot. Snookered on every legal ball, it
 * returns { kind: 'escape', targets, headline } for the caller to run the
 * escape search (EscapeSearch) and finish with adviseEscape.
 */
export function advise(advisor, ctx){
    const { targets, opponents = [], matchPlay = false, tableOpen = false,
            nextFor = null, rules = null } = ctx;

    if (!targets.length){
        return { kind: 'none', headline: 'Nothing legal to shoot at.', detail: '' };
    }

    if (tableOpen){
        // One legal ball only (9-ball's 1): the break has to go through it.
        const brk = advisor.planBreak(targets.length === 1 ? targets[0] : null);
        if (brk) return describeBreak(brk, rules);
    }

    const rule = shootRule(advisor.game.mode);
    const pot = bestPot(advisor, targets, nextFor, rule.shots);

    // A pot below the bar gives way to a safety that holds the opponent
    // under safeGood. Safeties are costly, so only work them out when they
    // could matter.
    const safety = matchPlay && (!pot || pot.odds.p < rule.shootP)
        ? safestSafety(advisor, targets, opponents, rules, rule.safeties) : null;

    if (pot){
        if (safety && safety.left.p < rule.safeGood) return describeSafety(safety, pot);
        return describePot(pot, safety, matchPlay, rule);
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

/** The pot to play, as the AI's brain picks one: every pot on the table,
    banks too, by an experienced player's chance; the likeliest `count`
    played out for position; each worth its chance times the ball plus its
    leave (the game ball outweighs any leave). Returns { shot, position,
    odds } or null. */
function bestPot(advisor, targets, nextFor, count){
    const game = advisor.game, mode = game.mode;
    const likeliest = advisor.assist.candidates(targets, true)
        .map(shot => ({ shot, p: potChance(shot, EXPERIENCED, { pace: shot.power, mode }).p }))
        .sort((a, b) => b.p - a.p)
        .slice(0, count);
    let best = null;
    for (const { shot } of likeliest){
        const nextBalls = nextFor ? nextFor(shot.ball) : advisor.nextAfter(shot, targets, null);
        const position = advisor.choosePosition(shot, targets, 'full', nextBalls, EXPERIENCED);
        const odds = potOdds(game, shot, position);
        const value = nextBalls.some(b => b !== shot.ball && !b.fallen)
            ? shotValue(odds.p, position.leave || 0) : odds.p * WIN_VALUE;
        if (!best || value > best.value) best = { shot, position, odds, value };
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

function describePot({ shot, position, odds }, safety, matchPlay, rule){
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

    if (position){
        const spin = spinLabel(position.y);
        if (position.next){
            lines.push(`Use ${spin} — that should leave the cue ball around ` +
                       `${zoneLabel(position.rest)}, on the ${position.next.ball.id}.`);
        } else if (position.rest){
            lines.push(`Use ${spin} — the cue ball should finish around ${zoneLabel(position.rest)}.`);
        }
    }

    if (odds.margin !== null){
        const mm = Math.round(odds.margin * 1000);
        const deg = odds.marginDeg >= 1 ? odds.marginDeg.toFixed(1) : odds.marginDeg.toFixed(2);
        lines.push(mm < 1 ? 'There is almost no margin for error.'
                          : `Aim margin: ${deg}° either way, ${mm} mm at the ghost ball.`);
    }
    lines.push(`An experienced player pots it ${timesInTen(chance)}.`);

    if (matchPlay && chance < rule.shootP){
        lines.push(safety
            ? 'Not a gimme, but it beats what a safety would leave you.'
            : 'Not a gimme, but there is no safety worth playing instead.');
    }

    return {
        kind: 'pot', shot, position, potChance: chance,
        confidence: chance >= CHANCE_GOOD ? 'good'
                  : chance >= CHANCE_FAIR ? 'fair' : 'risky',
        headline,
        detail: lines.join(' '),
        aimDir: shot.aimDir,
        spinY: position ? position.y : 0,
        power: position ? position.power : shot.power,
        cuePath: shot.cuePath,
        objectPath: shot.objectPath,
        ghost: shot.cuePath[1],
        cueRest: position ? position.rest : null,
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
                   `${pocketLabel(left.shot.pocket)}, a ${left.shot.cutDeg}° cut an experienced ` +
                   `player makes ${timesInTen(left.p)}.`);
    } else {
        lines.push('That leaves them nothing on — they have to kick or foul.');
    }
    if (pot){
        lines.push(`You could take the ${pot.shot.ball.id} instead, but an experienced player ` +
                   `pots it only ${timesInTen(pot.odds.p)}, and a miss hands over the table.`);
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
            : 'Put the cue ball on the head string a few centimetres off centre and drive square into ' +
              `the ${brk.ball.id} at the front with centre ball and everything you have. The second-row ` +
              'balls fly back toward the side pockets and the corner balls run round the table.',
        aimDir: brk.dir,
        spinY: 0,
        power: 1,
        cuePath: brk.cuePath,
        objectPath: null,
        ghost: brk.cuePath[1],
        cueRest: null,
    };
}
