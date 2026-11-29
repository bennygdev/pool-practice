import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { playableStroke } from '../physics/CueReach.js';
import { cueAt } from '../physics/ClothPath.js';
import { PROFILES } from '../match/AILevels.js';
import { isSnookered, canBeSnookered, jawHides } from './EscapeSearch.js';
import { potChance, safetyLeft } from './ShotOdds.js';
import { ThinkAhead } from './ThinkAhead.js';
import { SafetySearch } from './SafetySearch.js';
import { BAULK_X, D_RADIUS, PINK, BLACK, isRed, isColour, valueOf, ballName } from '../match/SnookerSpec.js';
import { snookerZone, snookerCushion, isBreakOff, breakOffPlan, BreakOffCheck, leavesSnookered,
         snookeringBall, thicknessWords, pointsWord } from './SnookerCoach.js';

/**
 * The coach's advice: what to play from here (pot, position, safety, escape,
 * spray or break), picked from ShotAdvisor's plans and explained in plain
 * English, with what to draw on the cloth. A pot is planned three balls
 * ahead (ThinkAhead): the tip and pace for this ball, why that tip, and the
 * balls after it.
 *
 * On the snooker table the same plans are told in snooker words (balls by
 * colour, pockets as players name them, baulk and the spots for places),
 * and a few things are snooker's own: the break-off, the colour to take
 * after a red, safeties judged by the red they leave, the foul and a miss,
 * the free ball, the choice after the opponent's foul and snookers
 * required. `ctx.snookerState` carries what the rules say about the turn
 * (see CoachPanel.context).
 */

// Snooker words or pool words: set from game.onSnooker by each entry point
// (advise, advisePlan, adviseEscape, adviseFoulChoice), read by the
// describing helpers below. The exported helpers take it as an argument.
let snookerWords = false;
/** The separator pool text uses (an em dash) and the snooker text's colon. */
const dash = snooker => snooker ? ':' : ' —';

// The numbers below are estimates, set by judgement and checked on a few
// test positions, not measured.
// Snooker safeties weighed by what they leave (they come ranked by a
// quick look at distance, so more are weighed than on pool).
const SNOOKER_SAFETIES = 12;
// A leave that snookers the opponent is worth this much pot chance in the
// ranking, and much more when the striker needs snookers.
const SNOOKER_BONUS = 0.05, SNOOKER_NEEDED_BONUS = 1;
// Each metre (up to 3) between the cue ball and the nearest ball the
// opponent is on is worth this much pot chance: a long pot is a hard pot.
const DISTANCE_BONUS = 0.02;
// With snookers needed, a pot this likely is still played; below it a
// snooker is laid if one is on.
const NEEDED_POT = 0.7;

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
 * search (EscapeSearch) and finish with adviseEscape. A pool match that
 * needs the safety weighed returns { kind: 'safetyCheck', headline } for
 * the caller to run the safety search (coachSafety) and finish with
 * adviseSafety.
 */
export function advise(advisor, ctx){
    const { targets, opponents = [], matchPlay = false, tableOpen = false,
            rules = null } = ctx;

    if (!targets.length){
        return { kind: 'none', headline: 'Nothing legal to shoot at.', detail: '' };
    }

    // Snooker: the break-off from the D, never a smash into the pack. Its
    // physics run is a long job: the caller steps it (adviseBreakOff)
    // unless this layout's is remembered.
    const snk = snookerState(advisor, ctx);
    if (snk && isBreakOff(advisor.game, snk.inHand)){
        const plan = breakOffPlan(advisor.game, { simulate: false });
        if (plan.rest) return describeBreakOff(plan);
        return { kind: 'breakoffCheck', search: new BreakOffCheck(advisor.game),
                 headline: 'Break-off: playing it out…', detail: '' };
    }

    if (tableOpen){
        // One legal ball only (9-ball's 1): the break has to go through it.
        const brk = advisor.planBreak(targets.length === 1 ? targets[0] : null);
        if (brk) return describeBreak(brk, rules);
    }

    const rule = shootRule(advisor.game.mode);
    const easiest = easiestPot(advisor, targets);
    const needs = snk ? snk.needs : 0;

    // With no pot up to the bar, a safety that holds the opponent under
    // safeGood is the play. Safeties are costly, so only work them out when
    // they could matter. The bar is for the easiest pot, not the one the
    // plan takes: a harder pot for position is the plan's call. Needing
    // snookers, look for one whatever the pot. A pool safety is played out
    // in the shadow physics, a job the caller steps over frames.
    const wanted = matchPlay && (!easiest || easiest.p < rule.shootP || needs > 0);
    if (wanted && !snk) return safetyCheck(easiest);
    const safety = wanted ? safestSnookerSafety(advisor, targets, opponents, snk) : null;

    // Snookers needed: lay one rather than take a pot that is no sure thing.
    if (needs > 0 && safety && safety.snookers && (!easiest || easiest.p < NEEDED_POT)){
        return describeSafety(safety, easiest, snk);
    }
    return withSafety(advisor, ctx, easiest, safety, snk, wanted);
}

/** advise's answer with the safety (`safety`, or null) weighed when
    `weighed`: the safety if it holds the opponent under the bar, else the
    pot's plan, else an escape or a spray. */
function withSafety(advisor, ctx, easiest, safety, snk, weighed){
    const rule = shootRule(advisor.game.mode);
    const { targets, matchPlay = false, rules = null } = ctx;
    if (easiest){
        if (safety && safety.left.p < rule.safeGood) return describeSafety(safety, easiest, snk);
        return { kind: 'think', safety, weighed, easiest, headline: 'Thinking three balls ahead…',
                 detail: 'Playing out the strokes on this ball and the next two.' };
    }

    // No pot: a safety beats an escape whenever there is one.
    if (safety) return describeSafety(safety, null, snk);

    // Snooker: balls on never obstruct (def. 17), so a red hidden only by
    // other reds is no snooker; only the rules' test on every ball on
    // counts, with the cue ball where the advice sees it. A jaw hiding
    // every ball on is no snooker by the rules, but it needs the way out
    // all the same.
    const hooked = hookedByJaw(advisor.game, targets);
    const hidden = hooked || (snk
        ? leavesSnookered(advisor.game, targets.map(b => b.id), { 0: cueSpot(advisor.game) })
        : targets.every(b => isSnookered(advisor.game, b)));
    if (canBeSnookered(matchPlay, rules) && hidden){
        return { kind: 'escape', targets,
                 headline: `${hooked ? 'Hooked by the jaw' : 'Snookered'}${dash(!!snk)} working out the way out…`,
                 detail: '' };
    }

    // Snooker: a ball on in the way of another is a legal first hit too.
    const spray = advisor.planSpray(targets, true, !!snk);
    if (spray) return describeSpray(spray, false);
    return lastResort(advisor, targets);
}

/** The cue ball's spot as the advice reads the table (its mesh, which the
    coach moves onto the D for a cue ball in hand). */
function cueSpot(game){
    const p = game.cueball.mesh.position;
    return { x: p.x, z: p.z };
}

/** The snooker turn as the rules see it (ctx.snookerState, with what is
    missing filled in), or null on the pool tables. Also sets which words
    the describing helpers use. */
function snookerState(advisor, ctx){
    snookerWords = advisor.game.onSnooker;
    if (!snookerWords) return null;
    const s = ctx.snookerState || {};
    return { inHand: !!s.inHand, freeBall: !!s.freeBall, onIds: s.onIds || ctx.targets.map(b => b.id),
             needs: s.needs || 0, behind: s.behind || 0, left: s.left || 0,
             match: !!ctx.matchPlay, missCalled: s.missCalled !== false };
}

/** The coach's answer once the break-off's physics run started on
    advise's 'breakoffCheck' result is done. */
export function adviseBreakOff(advisor, search){
    snookerWords = advisor.game.onSnooker;
    return describeBreakOff(search.best);
}

/** The coach's answer once the escape search started on advise's 'escape'
    result is done: its route, or the foul to accept. */
export function adviseEscape(advisor, search, ctx){
    if (search.best) return describeEscape(search.best, ctx.rules, snookerState(advisor, ctx),
                                           hookedByJaw(advisor.game, search.balls));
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
    safety that holds the opponent under it. On the pool tables a safety
    not yet weighed returns advise's { kind: 'safetyCheck' }, for the
    caller to finish with adviseSafety and this `plan`. */
export function advisePlan(advisor, plan, advice, ctx){
    const { targets, opponents = [], matchPlay = false } = ctx;
    const rule = shootRule(advisor.game.mode);
    const snk = snookerState(advisor, ctx);
    let safety = advice.safety;
    const best = plan.best;
    if (!best) return safety ? describeSafety(safety, null, snk) : lastResort(advisor, targets);
    const position = { ...best, next: best.plan.length ? best.plan[0].shot : null };
    const odds = potOdds(advisor.game, best.shot, position);
    if (matchPlay && odds.p < rule.shootP){
        if (!safety && !advice.weighed){
            if (!snk) return safetyCheck(advice.easiest, advice);
            safety = safestSnookerSafety(advisor, targets, opponents, snk);
        }
        if (safety && safety.left.p < rule.safeGood) return describeSafety(safety, { shot: best.shot, p: odds.p }, snk);
    }
    return describePot({ shot: best.shot, position, odds, plan, easiest: advice.easiest },
                       safety, matchPlay, rule, advisor, snk);
}

/** advise's (or advisePlan's) call for a pool safety: the caller runs
    coachSafety and finishes with adviseSafety. `easiest` is the likeliest
    pot; `think` the 'think' advice whose plan is waiting on the safety. */
function safetyCheck(easiest, think = null){
    return { kind: 'safetyCheck', easiest, think, headline: 'Looking for a safety…',
             detail: 'Playing out full and thin safeties, with draw and stun, on the table as it is.' };
}

// The last pool safety search the coach or the A key started, kept with
// the table it was for (tableKey), so both share one answer.
let shared = null;

/** The coach's pool safety for advice context `ctx`, the stick raised
    `userElev` (null: no stick): a SafetySearch judged for an experienced
    player, to be stepped until done. The same table gets the same search
    back, done or still running, so the A key and the coach agree. */
export function coachSafety(advisor, ctx, userElev = null){
    const key = tableKey(advisor.game, ctx, userElev);
    if (shared && shared.key === key) return shared.search;
    const search = new SafetySearch(advisor.game, ctx.targets, ctx.opponents || [], ctx.rules || null,
                                    { judge: EXPERIENCED, self: EXPERIENCED, userElev });
    shared = { key, search };
    return search;
}

/** What a safety search depends on: the balls (where each is, and which
    are in play), whose they are, the rules, the stick and the table. */
function tableKey(game, ctx, userElev){
    const balls = game.balls.filter(b => b.onTable && !b.fallen)
        .map(b => `${b.id}:${b.mesh.position.x}:${b.mesh.position.z}`).join(',');
    const ids = list => (list || []).map(b => b.id).join(',');
    const rules = ctx.rules ? `${ctx.rules.id}:${JSON.stringify(ctx.rules.groups || null)}` : '';
    return `${game.mode}|${balls}|${ids(ctx.targets)}|${ids(ctx.opponents)}|${rules}|${userElev}`;
}

/** The coach's answer once the safety search (coachSafety) started on a
    'safetyCheck' result (`check`) is done. Called from advise: the safety
    if it holds the opponent under the bar, else the pot's plan or the
    no-pot play. Called from advisePlan (`check.think`), with the plan it
    was waiting on: advisePlan with the safety weighed. */
export function adviseSafety(advisor, search, check, ctx, plan = null){
    const snk = snookerState(advisor, ctx);
    const safety = search.best;
    if (check.think && plan) return advisePlan(advisor, plan, { ...check.think, safety, weighed: true }, ctx);
    return withSafety(advisor, ctx, check.easiest, safety, snk, true);
}

/** Nothing reachable: hit a legal ball through whatever is in the way. */
function lastResort(advisor, targets){
    const desperate = advisor.planSpray(targets, false);
    if (desperate) return describeSpray(desperate, true);
    return { kind: 'none', headline: 'No legal shot found.',
              detail: `Nothing reachable${dash(snookerWords)} hit the safest ball you can and accept the foul.` };
}

/** The coach's safety for a pool match, for the A key, once `search`
    (coachSafety) is done: described as the coach describes it, plus a
    short `line` for the log. Null with no safety. */
export function safetyAdvice(advisor, search){
    snookerWords = advisor.game.onSnooker;
    const safety = search.best;
    if (!safety) return null;
    const left = safety.left.shot
        ? `leaves them at best the ${safety.left.shot.ball.id}, which an experienced player pots ${timesInTen(safety.left.p)}`
        : 'leaves them nothing on';
    const line = `Safety: ${safetyStroke(safety)}. ` +
                 `The cue ball ends ${zoneLabel(safety.cueRest)}, the ${safety.ball.id} ${zoneLabel(safety.objRest)}. ` +
                 `It ${left}`;
    return { ...describeSafety(safety, null), line };
}

/** The hard AI's rule for when to shoot (AILevels brain), with its Heyball
    bar on the tight-pocketed table. */
export function shootRule(mode){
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

/** Snooker: of the advisor's snooker safeties (thin and full contacts),
    the one that leaves the opponent least: the lowest pot chance on the
    ball they are on next, a little better for the cue ball far from those
    balls, and better again for leaving them snookered (far better when
    snookers are needed). With a free ball, leaving them snookered behind
    the free ball is a foul (rule 12(b)), so those are dropped. Adds
    `snookers` (they would be snookered) and `far` (metres from the cue
    ball to their nearest ball). */
function safestSnookerSafety(advisor, targets, opponents, snk){
    const game = advisor.game;
    const oppIds = opponents.map(b => b.id);
    let best = null;
    for (const s of advisor.snookerSafeties(targets, opponents).slice(0, SNOOKER_SAFETIES)){
        const left = safetyLeft(game, s, opponents, EXPERIENCED);
        const moved = { 0: s.cueRest, [s.ball.id]: s.objRest };
        const snookers = leavesSnookered(game, oppIds, moved);
        if (snookers && snk.freeBall && !snk.onIds.includes(s.ball.id) && freeBallSnookers(game, s, oppIds)) continue;
        let far = Infinity;
        for (const b of opponents){
            const p = b === s.ball ? s.objRest : b.mesh.position;
            far = Math.min(far, Math.hypot(p.x - s.cueRest.x, p.z - s.cueRest.z));
        }
        const rank = left.p - DISTANCE_BONUS * Math.min(far, 3)
                   - (snookers ? (snk.needs > 0 ? SNOOKER_NEEDED_BONUS : SNOOKER_BONUS) : 0);
        if (!best || rank < best.rank) best = { ...s, left, snookers, far, rank };
    }
    if (best && best.snookers){
        best.behind = snookeringBall(game, oppIds, { 0: best.cueRest, [best.ball.id]: best.objRest });
    }
    if (best) best.onWords = opponents.every(b => isRed(b.id)) ? 'red' : opponents.map(b => ballName(b.id)).join(' or ');
    return best;
}

/** Rule 12(b)(ii): after playing the free ball, is the opponent left
    snookered by it (it alone hides every ball on)? Not a foul when the
    pink and black are the only object balls left. */
function freeBallSnookers(game, safety, oppIds){
    const up = game.balls.filter(b => b.id > 0 && b.onTable && !b.fallen).map(b => b.id);
    if (up.every(id => id === PINK || id === BLACK)) return false;
    const behind = snookeringBall(game, oppIds, { 0: safety.cueRest, [safety.ball.id]: safety.objRest });
    return behind === safety.ball;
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

/** A ball as the advice names it: its number on pool ("5", as in "the
    5"), its colour on snooker ("red", "black"). */
function nameOf(id){
    return snookerWords ? ballName(id) : `${id}`;
}

/** Name a pocket the way a player would: foot end (+x, the rack) or head
    end, left/right looking up the table from the head. Snooker pockets
    have their own names ("top right pocket", AimAssist). */
function pocketLabel(pocket){
    if (snookerWords) return pocket.name;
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
    if (snookerWords) return snookerZone(p);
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
export function cushionLabel(p, snooker = snookerWords){
    if (snooker) return snookerCushion(p);
    if (Math.abs(p.x) === RAIL_X) return p.x > 0 ? 'foot cushion' : 'head cushion';
    return p.z > 0 ? 'right side cushion' : 'left side cushion';
}

/** An escape's route in words: "kick off the foot cushion, then the right
    side cushion onto the 3", or a thin hit past the ball in the way (past
    the jaw, with `jaw`: see hookedByJaw). */
export function escapeRoute(esc, snooker = snookerWords, jaw = false){
    const name = snooker ? ballName(esc.ball.id) : `${esc.ball.id}`;
    return esc.rails
        ? `kick off the ${esc.cushions.map(p => cushionLabel(p, snooker)).join(', then the ')} onto the ${name}`
        : `clip the ${name} past ${jaw ? 'the jaw' : 'the ball in the way'}`;
}

/** Is every one of `balls` hidden by a pocket's jaw alone, the cue ball in
    that pocket's mouth? The coach then says hooked by the jaw, not
    snookered. On the snooker table only when the rules see no snooker on
    those balls: there a snooker is the rules' own word (free ball, foul
    and a miss), and it comes first. */
export function hookedByJaw(game, balls){
    if (!balls.length || !balls.every(b => jawHides(game, b))) return false;
    return !game.onSnooker || !leavesSnookered(game, balls.map(b => b.id), { 0: cueSpot(game) });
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
    the side, from the shooter's point of view (+x is right). Snooker
    players call side "right-hand side", pool players "right english". */
export function tipLabel(x, y, snooker = snookerWords){
    const height = spinLabel(y);
    const ax = Math.abs(x);
    if (ax < 0.2) return height;
    const amount = ax > 0.5 ? 'plenty of' : 'a touch of';
    const side = snooker ? `${amount} ${x > 0 ? 'right' : 'left'}-hand side`
                           : `${amount} ${x > 0 ? 'right' : 'left'} english`;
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
    const id = nameOf(shot.ball.id), into = pocket ? ` into the ${pocketLabel(shot.pocket)}` : '';
    if (shot.bank) return `a bank on the ${id}${into}`;
    if (shot.rail) return snookerWords ? `the ${id} along the cushion${into}` : `the ${id} along the rail${into}`;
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
    const id = nameOf(shot.ball.id);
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
    const id = nameOf(shot.ball.id);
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
            const after = r.plan[1] ? `the ${nameOf(r.plan[1].shot.ball.id)}` : 'the ball after';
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
function runParagraph(shot, chance, position, easiest, firstPoints = valueOf(shot.ball.id)){
    const steps = position.plan;
    if (!steps.length) return null;
    const snooker = snookerWords;
    const parts = [`the ${nameOf(shot.ball.id)} now`];
    steps.forEach((s, i) => {
        let part = `then the ${nameOf(s.shot.ball.id)} into the ${pocketLabel(s.shot.pocket)}`;
        if (i === 0 && s.rest && steps.length > 1) part += ` with ${tipLabel(0, s.y)} to the faint ring`;
        if (s.last) part += ' to finish';
        parts.push(part);
    });
    let all = chance;
    for (const s of steps) all *= s.p;
    const count = ['both', 'all three', 'all four'][steps.length - 1] || `all ${steps.length + 1}`;
    // Snooker counts points: each ball's value times the chance of getting
    // that far.
    let points = chance * firstPoints, reach = chance;
    for (const s of steps){ reach *= s.p; points += reach * valueOf(s.shot.ball.id); }
    const average = snooker ? `about ${points < 9.5 ? points.toFixed(1) : Math.round(points)} points on average`
                            : `about ${ballsInRow(chance, steps).toFixed(1)} balls in a row on average`;
    const lines = [`Thinking ahead: ${parts.join(', ')}. An experienced player pots ${count} ${timesInTen(all)} ` +
                   `(${average}).`];
    // The easiest pot (at its natural pace) when it beats this one: another
    // ball, another pocket, or this very pot played plainly.
    if (easiest && easiest.p > chance + 0.05){
        const e = easiest.shot;
        if (snooker && e.ball !== shot.ball && isRed(e.ball.id) && isRed(shot.ball.id)){
            lines.push(`Another red is an easier pot (${timesInTen(easiest.p)}), but this one sets up the ` +
                       'next balls better.');
        } else if (e.ball !== shot.ball){
            lines.push(`The ${nameOf(e.ball.id)} is an easier pot (${timesInTen(easiest.p)}), but starting with the ` +
                       `${nameOf(shot.ball.id)} sets up the next balls better.`);
        } else if (e.pocket !== shot.pocket || !!e.bank !== !!shot.bank){
            lines.push(`The ${pocketLabel(e.pocket)} is the easier pocket (${timesInTen(easiest.p)}), but ` +
                       'this one sets up the next balls better.');
        } else {
            lines.push(`Played plainly, the ${nameOf(shot.ball.id)} goes ${timesInTen(easiest.p)}; this stroke costs ` +
                       'a little of that, but it sets up the next balls.');
        }
    }
    return lines.join(' ');
}

/** Snooker, a red now and a colour planned after it: which colour and why,
    by its points and the position it gives on the next red, against the
    best colour worth more (`options`: ThinkAhead.colourOptions). */
function colourParagraph(game, shot, position, options){
    const step = position.plan[0];
    if (!isRed(shot.ball.id) || !step || !isColour(step.shot.ball.id)) return null;
    const colour = step.shot.ball, name = ballName(colour.id);
    const red = position.plan[1] || null;
    const redWords = red ? `the next red goes ${timesInTen(red.p)}` : 'no red is clearly on';
    let near = Infinity;
    if (step.rest){
        for (const b of game.balls){
            if (isRed(b.id) && b !== shot.ball && b.onTable && !b.fallen){
                near = Math.min(near, Math.hypot(b.mesh.position.x - step.rest.x, b.mesh.position.z - step.rest.z));
            }
        }
    }
    const take = `Then take the ${name} (${timesInTen(step.p)}): ${pointsWord(colour.id)}`;
    const lines = [near < 0.6 && red ? `${take}, and the cue ball stays near the reds (${redWords}).`
                                     : `${take}, and from there ${redWords}.`];
    const higher = options.filter(o => valueOf(o.ball.id) > valueOf(colour.id))
        .sort((a, b) => valueOf(b.ball.id) - valueOf(a.ball.id))[0];
    if (higher){
        const more = valueOf(higher.ball.id) - valueOf(colour.id);
        const pot = higher.plan[0], after = higher.plan[1];
        const why = !pot || higher.value <= 0 ? 'there is no pot on it from where the red leaves you'
            : pot.p < step.p - 0.1 ? `it goes only ${timesInTen(pot.p)} from where the red leaves you`
            : (after ? after.p : 0) < (red ? red.p : 0) - 0.1
                ? (after ? `from it the next red goes only ${timesInTen(after.p)}` : 'from it no red is clearly on')
                : 'this way more points come on average';
        lines.push(`The ${ballName(higher.ball.id)} is worth ${more} more, but ${why}.`);
    }
    return lines.join(' ');
}

/** Snooker extras for a pot: the free ball, and snookers needed. */
function snookerPotLines(shot, snk){
    const lines = [];
    if (snk.freeBall && !snk.onIds.includes(shot.ball.id)){
        const on = snk.onIds.length === 1 && !isRed(snk.onIds[0]) ? snk.onIds[0] : null;
        lines.push(`Free ball: aim at the ${ballName(shot.ball.id)} to nominate it. It counts as ` +
                   (on ? `the ${ballName(on)} (${pointsWord(on)}) and goes back on its spot; you stay on the ${ballName(on)}.`
                       : 'a red (1 point) and goes back on its spot, then you are on a colour.'));
    }
    if (snk.needs > 0) lines.push(neededLine(snk) + ' Pot what you can, then look to lay a snooker.');
    return lines.length ? lines.join(' ') : null;
}

/** "You need 2 snookers: 31 behind with 27 left on the table." */
function neededLine(snk){
    return `You need ${snk.needs} snooker${snk.needs === 1 ? '' : 's'}: ${snk.behind} behind with ` +
           `${snk.left} left on the table.`;
}

function describePot({ shot, position, odds, plan = null, easiest = null }, safety, matchPlay, rule, advisor = null,
                     snk = null){
    const chance = odds.p;
    const pocket = pocketLabel(shot.pocket);
    const side = cutSide(shot);
    const cut = shot.cutDeg;
    // The pace the position search settled on, not the bare pot pace.
    const pct = Math.round((position ? position.power : shot.power) * 100);
    const id = nameOf(shot.ball.id);

    let headline;
    if (snk){
        // Fifteen reds look alike: say which one, and the colour planned
        // after it.
        const reds = advisor.game.balls.filter(b => isRed(b.id) && b.onTable && !b.fallen).length;
        const which = isRed(shot.ball.id) && reds > 1 ? `the red ${zoneLabel(shot.ball.mesh.position)},` : `the ${id}`;
        const step = position && position.plan && position.plan[0];
        const then = step && isRed(shot.ball.id) && isColour(step.shot.ball.id) ? `, then the ${nameOf(step.shot.ball.id)}` : '';
        headline = shot.bank ? `Bank ${which} into the ${pocket}${then}.`
                 : shot.rail ? `Run ${which} along the cushion into the ${pocket}${then}.`
                 : `Pot ${which} into the ${pocket}${then}.`;
    }
    else if (shot.bank) headline = `Bank the ${id} into the ${pocket}.`;
    else if (shot.rail) headline = `Run the ${id} down the rail into the ${pocket}.`;
    else headline = `Pot the ${id} in the ${pocket}.`;

    const lines = [];
    if (cut <= 4){
        lines.push(`Dead straight${dash(!!snk)} ~${pct}% power.`);
    } else if (snk){
        lines.push(`Cut it ${cut}° to the ${side} (strike the ${side === 'right' ? 'left' : 'right'} ` +
                   `side of the ball) at ~${pct}% power.`);
    } else {
        lines.push(`Cut it ${cut}° to the ${side} — strike the ${side === 'right' ? 'left' : 'right'} ` +
                   `side of the ball — at ~${pct}% power.`);
    }
    if (shot.bank){
        lines.push('It goes off the cushion first, so aim at the mirrored pocket, not the pocket.');
    }
    if (shot.rail){
        lines.push(snk ? 'Hugging the cushion: aim it along the cushion into the jaw, not at the hole.'
                       : 'Hugging the cushion: aim it along the rail into the jaw, not at the hole.');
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
    if (snk && position && plan && plan.colourOptions){
        const colour = colourParagraph(advisor.game, shot, { ...position, plan: steps }, plan.colourOptions(position.rest));
        if (colour) paragraphs.push(colour);
    }
    // A free ball scores the ball on's points (rule 12(c)).
    const free = snk && snk.freeBall && !snk.onIds.includes(shot.ball.id);
    const run = runParagraph(shot, chance, { ...position, plan: steps }, easiest,
                             free ? valueOf(snk.onIds[0]) : valueOf(shot.ball.id));
    if (run) paragraphs.push(run);
    const extra = snk && snookerPotLines(shot, snk);
    if (extra) paragraphs.push(extra);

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

/** A pool safety's stroke in words: where to hit the ball ("hit the 3
    full", "thin the 3 on its left side (about a quarter ball)"), the tip
    and the power. */
function safetyStroke(s){
    const id = s.ball.id;
    const thick = thicknessWords(s.thin || 0);
    const contact = thick === 'full ball' ? `hit the ${id} full`
        : thick === 'quarter ball' ? `thin the ${id} on its ${s.side} side (about a quarter ball)`
        : thick === 'a thin edge' ? `thin the ${id} on its ${s.side} side (just the edge)`
        : `hit the ${id} ${thick} on its ${s.side} side`;
    return `${contact}, ${safetyTip(s)}, ~${powerPct(s.impulse)}% power`;
}

/** A safety's tip in words: as the spin pad reads, or a stun when the draw
    is just enough that the cue ball meets the ball sliding (`spin`, its
    spin over its speed at the contact, near 0). */
function safetyTip(s){
    const y = s.spinY || 0;
    if (y < -0.1 && Math.abs(s.spin ?? 1) < 0.25) return `stun it (${spinLabel(y)}, so the cue ball meets it sliding)`;
    return spinLabel(y);
}

/** How the cue ball comes off the ball for a safety's tip: the stop shot
    and the 90° rule for a stun, back or through for draw or follow. Null
    for a plain rolling hit. */
function safetyDeparture(s){
    const k = s.spin ?? 1, full = Math.abs(s.thin || 0) < 0.15, id = s.ball.id;
    if (Math.abs(k) < 0.25) return full ? `The cue ball stops about where it meets the ${id}.`
                                        : `The cue ball leaves square to the ${id}'s path (the 90° line).`;
    if (k < 0) return full ? 'The cue ball comes back toward you.'
                           : 'The cue ball comes off behind the 90° line, back toward you.';
    if ((s.spinY || 0) > 0.2) return full ? `The cue ball follows on through the ${id}.`
                                          : 'The cue ball bends forward of the 90° line.';
    return null;
}

function describeSafety(safety, pot, snk = null){
    if (snk) return describeSnookerSafety(safety, pot, snk);
    const lines = [];
    const id = safety.ball.id;
    const stroke = safetyStroke(safety);
    lines.push(`${stroke[0].toUpperCase()}${stroke.slice(1)}, no pot attempt.`);
    const away = safetyDeparture(safety);
    if (away) lines.push(away);
    lines.push(`Played out on the table, the cue ball stops in the yellow ring, around ${zoneLabel(safety.cueRest)}, ` +
               `and the ${id} in the green ring, around ${zoneLabel(safety.objRest)}.`);
    const moved = safety.moved || [];
    if (moved.length){
        lines.push(`On the way it moves the ${moved.length > 1 ? `${moved.slice(0, -1).join(', ')} and ${moved[moved.length - 1]}`
                                                               : moved[0]} as well.`);
    }
    const left = safety.left;
    if (left.shot){
        lines.push(`Best they'd have left is the ${left.shot.ball.id} into the ` +
                   `${pocketLabel(left.shot.pocket)}, ${aCut(left.shot.cutDeg)} an experienced ` +
                   `player makes ${timesInTen(left.p)}.`);
    } else if (safety.snookered){
        lines.push('That leaves them snookered: they have to kick or foul.');
    } else {
        lines.push('That leaves them nothing on: they have to play safe or kick.');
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
        spinX: 0,
        spinY: safety.spinY || 0,
        power: safety.impulse / MAX_IMPULSE,
        cuePath: safety.cuePath,
        objectPath: safety.objectPath,
        ghost: safety.cuePath[1],
        cueRest: safety.cueRest,
        objRest: safety.objRest,
    };
}

/** Snooker safety advice: thin the red back to baulk, hide the cue ball
    behind a colour, judged by the pot it leaves the opponent. */
function describeSnookerSafety(safety, pot, snk){
    const name = nameOf(safety.ball.id);
    const thin = Math.abs(safety.thin || 0) >= 0.6;
    const pct = powerPct(safety.impulse);
    const left = safety.left;
    let headline;
    if (safety.snookers) headline = safety.behind ? `Play safe: leave them snookered behind the ${nameOf(safety.behind.id)}.`
                                                  : 'Play safe: leave them snookered.';
    else if (safety.cueRest.x < BAULK_X) headline = `Play safe: ${thin ? 'thin' : 'hit'} the ${name} and bring the cue ball back to baulk.`;
    else headline = `Play safe: ${thin ? 'thin' : 'play'} the ${name} and leave the cue ball ${zoneLabel(safety.cueRest)}.`;

    const lines = [];
    const thick = thicknessWords(safety.thin || 0);
    lines.push(thick === 'full ball'
        ? `Hit the ${name} full at ~${pct}% power, centre ball, no pot attempt.`
        : `Hit the ${name} ${thick === 'a thin edge' ? 'on a thin edge' : `about ${thick}`}, on its ${safety.side} side, ` +
          `at ~${pct}% power, centre ball, no pot attempt.`);
    lines.push(`The cue ball should finish ${zoneLabel(safety.cueRest)} and the ${name} ${zoneLabel(safety.objRest)}.`);
    if (snk.freeBall && !snk.onIds.includes(safety.ball.id)){
        lines.push(`Free ball: aim at the ${name} to nominate it; it counts as the ball on. You may not leave them ` +
                   'snookered behind it (rule 12).');
    }
    if (safety.snookers){
        lines.push(`That leaves them snookered: no ${safety.onWords} can be hit full in a straight line.`);
    } else if (left.shot){
        lines.push(`Their best pot from there is ${potPhrase(left.shot)}, which an experienced player makes ` +
                   `${timesInTen(left.p)}.`);
    } else {
        lines.push('That leaves them nothing to pot: they have to play safe as well.');
    }
    if (snk.needs > 0) lines.push(neededLine(snk) + (safety.snookers ? ' A snooker is what wins it from here.' : ''));
    if (pot){
        lines.push(`You could take ${potPhrase(pot.shot)} instead, but an experienced player pots it only ` +
                   `${timesInTen(pot.p)}, and a miss leaves them in.`);
    }
    return {
        kind: 'safety', shot: safety, leftChance: left.p,
        confidence: left.p < 0.2 ? 'good' : 'fair',
        headline,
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

function describeEscape(esc, rules = null, snk = null, jaw = false){
    const id = nameOf(esc.ball.id);
    const pct = Math.round(esc.power * 100);
    const tip = tipLabel(esc.x, esc.y);
    const lines = [];
    const on = snk ? (isRed(esc.ball.id) ? 'red' : 'ball on') : 'legal ball';
    lines.push(esc.rails
        ? `${jaw ? 'The pocket\'s jaw blocks every' : 'Every'} straight line to a ${on}${jaw ? '' : ' is blocked'}. ` +
          `Send the cue ball off the ${esc.cushions.map(p => cushionLabel(p)).join(', then the ')} at ~${pct}% power with ${tip}.`
        : `${jaw ? 'The pocket\'s jaw blocks most of the straight line' : 'The straight line is mostly blocked'}, ` +
          `but there is a gap: clip the edge of the ${id} at ~${pct}% power with ${tip}.`);
    lines.push(`It makes a legal hit${rules && rules.requiresRailAfterContact ? ' (with a cushion after it)' : ''} ` +
               `${timesInTen(esc.chance)} for a club player.`);
    if (esc.cueRest){
        lines.push(`The cue ball should settle around ${zoneLabel(esc.cueRest)}` +
                   (esc.objRest ? ` and the ${id} around ${zoneLabel(esc.objRest)}.` : '.'));
    }
    if (snk){
        lines.push('Making contact is the whole job here: miss it and it is a foul, at least 4 points to them.');
        // Foul and a miss (rule 14): when snookered the referee judges
        // whether the attempt was a fair one, and none is called when
        // someone needs snookers before or because of the foul.
        if (snk.match && snk.missCalled){
            lines.push(`If you miss, the referee can call a foul and a miss; they may then have the balls put back ` +
                       'and make you play it again.');
        }
    } else lines.push('Making contact is the whole job here — miss it and it is a foul with ball in hand against you.');
    return {
        kind: 'escape', shot: esc,
        confidence: esc.chance >= 0.9 ? 'good' : esc.chance >= 0.6 ? 'fair' : 'risky',
        headline: `${jaw ? 'Hooked by the jaw' : 'Snookered'}${dash(!!snk)} ${escapeRoute(esc, snookerWords, jaw)}.`,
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
    if (snookerWords){
        return { ...describeSprayPool(spray, desperate),
                 headline: desperate ? `Nothing legal is reachable: accept the foul on the ${nameOf(spray.ball.id)}.`
                                     : `No pot and no safety: hit the ${nameOf(spray.ball.id)} firmly.`,
                 detail: desperate ? 'There is no clear line and no way round onto a ball on, so this is damage ' +
                                     'limitation: hit through and give away as little as you can.'
                                   : 'Nothing constructive is on. Make sure of hitting it: a miss gives away at ' +
                                     'least 4 points.' };
    }
    return describeSprayPool(spray, desperate);
}

function describeSprayPool(spray, desperate){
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

/** The snooker break-off (SnookerCoach.breakOffPlan) in words. */
function describeBreakOff(b){
    const colour = b.sign > 0 ? 'yellow' : 'green', hand = b.sign > 0 ? 'right' : 'left';
    const cm = Math.round((D_RADIUS - Math.abs(b.spot.z)) * 100);
    const lines = [
        `Place the cue ball in the D between the brown and the ${colour}, about ${cm} cm in from the ${colour} ` +
        'spot and just behind the baulk line (the green ring).',
        `Aim at the end red of the back row on the ${colour} side and just clip its outside edge (${thicknessWords(b.thin)}: ` +
        `the cue ball's line passes ${Math.round(b.thin * 100)}% of a ball's width outside the red's centre), with a touch ` +
        `of ${hand}-hand side, at ~${Math.round(b.power * 100)}% power (about ${b.speed.toFixed(1)} m/s).`,
        `The cue ball runs off the top cushion and the ${hand} side cushion and back down the table to baulk, ` +
        'and the reds stay packed.',
    ];
    if (b.legal) lines.push(`Played exactly, the cue ball finishes ${snookerZone(b.rest)}.`);
    lines.push('Too thin and you miss the red (a foul, 4 points to them); too full and you split the reds for them.');
    return {
        kind: 'breakoff', shot: b,
        confidence: 'good',
        headline: 'Break-off: clip the end red and bring the cue ball back to baulk.',
        detail: lines.join(' '),
        aimDir: b.dir,
        spinX: b.x,
        spinY: 0,
        power: b.power,
        cuePath: b.route,
        objectPath: null,
        ghost: b.contact,
        cueRest: b.rest,
        placeAt: b.spot,
    };
}

/**
 * Snooker, after the opponent's foul: which of the choices the referee
 * offers (`foul.options`: 'play' on, 'playAgain' to make them play again,
 * 'replace' to have the balls put back after a miss) suits the player,
 * from the position the foul left. `ctx` is the player's turn as if they
 * play on (with `foul.freeBall`, any ball counts as the ball on). Play on
 * when the table gives a good pot (an experienced player's bar) or a safety
 * that holds them; after a miss, put them back when it does not; else make
 * the offender play again from a poor position. Returns { kind: 'foul',
 * choice, headline, detail }.
 */
export function adviseFoulChoice(advisor, ctx, foul){
    const rule = shootRule(advisor.game.mode);
    const { targets, opponents = [] } = ctx;
    const snk = snookerState(advisor, ctx);
    const easiest = targets.length ? easiestPot(advisor, targets) : null;
    const lines = [`${foul.penalty} points to you.`];
    let choice, headline;
    const pot = easiest ? `${potPhrase(easiest.shot)} (an experienced player pots it ${timesInTen(easiest.p)})` : null;
    if (easiest && easiest.p >= rule.shootP){
        choice = 'play';
        headline = foul.freeBall ? 'Play on and take the free ball.' : 'Play on: there is a good pot.';
        lines.push(`From here you have ${pot}.`);
        if (foul.freeBall && !snk.onIds.includes(easiest.shot.ball.id)){
            lines.push(`Free ball: aim at the ${ballName(easiest.shot.ball.id)} to nominate it; it counts as the ball on ` +
                       'and goes back on its spot.');
        }
    } else if (foul.options.includes('replace')){
        choice = 'replace';
        headline = 'Put the balls back and make them play it again.';
        lines.push(pot ? `The best pot from here is only ${pot}.` : 'Nothing is on to pot from here.');
        lines.push('It was a foul and a miss, so they have to try that shot again, and another miss is more ' +
                   'points to you.');
    } else {
        const safety = safestSnookerSafety(advisor, targets, opponents, snk);
        if (safety && safety.left.p < rule.safeGood){
            choice = 'play';
            headline = 'Play on and play safe.';
            lines.push((pot ? `The best pot is only ${pot}, ` : 'Nothing is on to pot, ') +
                       `but a safety off the ${nameOf(safety.ball.id)} leaves them about ` +
                       `${Math.round(safety.left.p * 100)}% to pot.`);
            if (foul.freeBall) lines.push('With the free ball you may not leave them snookered behind it.');
        } else {
            choice = 'playAgain';
            headline = 'Make them play again from there.';
            lines.push((pot ? `The best pot is only ${pot}` : 'Nothing is on to pot') +
                       ' and no safety holds them, so let them play this position.');
        }
    }
    return { kind: 'foul', choice, headline, detail: lines.join(' '), confidence: choice === 'play' ? 'good' : 'fair' };
}
