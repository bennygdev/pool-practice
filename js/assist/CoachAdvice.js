import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { playableStroke } from '../physics/CueReach.js';
import { PROFILES } from '../match/AILevels.js';
import { isSnookered, canBeSnookered } from './EscapeSearch.js';
import { potChance } from './ShotOdds.js';

/**
 * The coach's advice: what to play from here (pot, position, safety, escape,
 * spray or break), picked from ShotAdvisor's plans and explained in plain
 * English, with what to draw on the cloth.
 */

// When to shoot and when to play safe. Pot scores run ~0.02 (long, thin or a
// bank) to ~0.7 (short and straight):
//   POT_SOLID     above this, just shoot it.
//   POT_RISKY     below this, a safety is usually better.
//   POSITION_OK   a middling pot is worth it if it leaves this good a shot.
//   SAFETY_WORTH  a safety scoring below this gives the table away anyway.
// Separate from the AI's minPotScore: pro backs itself on anything, which is
// not good advice.
const POT_SOLID = 0.12, POT_RISKY = 0.045;
const POSITION_OK = 0.08, SAFETY_WORTH = -0.15;

// A pot's margin is the shot's own; its chance is quoted for an experienced
// player (the hard AI's accuracy, 2 to 5 years in). The chip goes green
// from CHANCE_GOOD and amber from CHANCE_FAIR.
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

    const pots = advisor.potCandidates(targets);
    const pot = pots[0] || null;
    const position = pot
        ? advisor.choosePosition(pot, targets, 'full', nextFor ? nextFor(pot.ball) : null)
        : null;
    const potNext = position && position.next ? position.next.score : 0;

    // Safeties are costly, so only work them out when they could matter.
    const wantSafety = matchPlay &&
        (!pot || pot.score < POT_SOLID);
    let safeties = wantSafety ? advisor.safetyCandidates(targets, opponents) : [];
    // 9-ball: a safety that leaves both balls short of a cushion is a foul.
    if (rules && rules.requiresRailAfterContact) safeties = safeties.filter(s => s.railOk);
    const safety = safeties[0] || null;

    if (pot){
        const shoot =
               pot.score >= POT_SOLID                            // simply makeable
            || !matchPlay                                        // no one to defend against
            || !safety                                           // nothing better on offer
            || (pot.score >= POT_RISKY && potNext >= POSITION_OK) // risky, but it leaves you in line
            || safety.score < SAFETY_WORTH;                       // the "safety" gifts the table anyway
        if (shoot) return describePot(pot, position, potNext, safety, matchPlay,
                                      potOdds(advisor.game, pot, position));
        return describeSafety(safety, pot);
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

function describePot(shot, position, potNext, safety, matchPlay, odds){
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

    if (matchPlay && shot.score < POT_SOLID){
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
    if (safety.reply){
        lines.push(`Best they'd have left is the ${safety.reply.ball.id} into the ` +
                   `${pocketLabel(safety.reply.pocket)} — a ${safety.reply.cutDeg}° cut, so not free.`);
    } else {
        lines.push('That leaves them nothing on — they have to kick or foul.');
    }
    if (pot){
        lines.push(`You could take the ${pot.ball.id} instead, but at ${pot.cutDeg}° ` +
                   'it is a gamble that hands over the table when it misses.');
    }

    return {
        kind: 'safety', shot: safety,
        confidence: safety.reply ? 'fair' : 'good',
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
