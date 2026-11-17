import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RackPlan } from '../js/assist/RackPlan.js';
import { WIN_VALUE, LEAVE_JUDGE, potChance } from '../js/assist/ShotOdds.js';
import { useTable } from '../js/physics/tuning.js';
import { Ball } from '../js/physics/Ball.js';

/** A planner with no table behind it: links given as
    { 'a>b': link }, runs as RackPlan.runSets builds them. */
function planner(links, runs){
    const plan = Object.create(RackPlan.prototype);
    plan.links = new Map();
    for (const [k, v] of Object.entries(links)){
        const [a, b] = k.split('>').map(Number);
        if (!plan.links.has(a)) plan.links.set(a, new Map());
        plan.links.get(a).set(b, v);
    }
    plan.memo = new Map();
    plan.runs = runs;
    return plan;
}
const ball = id => ({ id, onTable: true, fallen: false });

test('8-ball: the rest of the rack takes the order with the best links, the 8 last', () => {
    const [b1, b2, b3, b8] = [ball(1), ball(2), ball(3), ball(8)];
    const run = { free: [b1, b2, b3], tail: [b8] };
    // From 1, going 3 then 2 sets up the 8 well; 2 then 3 leaves it hard.
    const plan = planner({
        '1>2': 0.9, '1>3': 0.8, '2>3': 0.9, '3>2': 0.9, '2>8': 0.9, '3>8': 0.2,
    }, [run]);
    const r = plan.rest(run, b1, [b2, b3, b8]);
    assert.equal(r.next, b3);
    assert.ok(Math.abs(r.value - 0.8 * (1 + 0.9 * (1 + 0.9 * WIN_VALUE))) < 1e-12);
});

test('9-ball: the rest of the rack keeps the balls in number order', () => {
    const [b2, b3, b4] = [ball(2), ball(3), ball(4)];
    const run = { free: [], tail: [b2, b3, b4] };
    // 2 leads better to 4 than to 3, but 3 must come first.
    const plan = planner({ '2>3': 0.5, '2>4': 0.95, '3>4': 0.8 }, [run]);
    const r = plan.rest(run, b2, [b3, b4]);
    assert.equal(r.next, b3);
    assert.ok(Math.abs(r.value - 0.5 * (1 + 0.8 * WIN_VALUE)) < 1e-12);
});

test('a ball no other ball leads to ends the planned run there', () => {
    const [b1, b2, b8] = [ball(1), ball(2), ball(8)];
    const run = { free: [b1, b2], tail: [b8] };
    const plan = planner({ '1>2': 0, '1>8': 0.9, '2>8': 0.9 }, [run]);
    assert.deepEqual(plan.rest(run, b1, [b2, b8]), { value: 0, next: null });
});

test('a pot whose every stroke sinks the 8 early is refused, and the next best planned pot is tried', () => {
    const plan = planner({}, null);
    plan.refused = new Set();
    const [s1, s2, s3] = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
    const pick = { shot: s1, after: [ball(2)] };
    // The search's best stroke still lost the game (worth -1).
    assert.equal(plan.loses({ best: { worth: -1 }, tried: [] }, pick), true);
    assert.equal(plan.loses({ best: { worth: 0.4 }, tried: [] }, pick), false);
    // No potting stroke on an ordinary ball: not refused (a miss loses nothing).
    assert.equal(plan.loses({ best: null, tried: [{ potted: true, scratch: true }] }, pick), false);
    plan.refused.add(s1);
    const think = { byShot: new Map([[s1, { shot: s1, rank: 2 }], [s2, { shot: s2, rank: 0.5 }], [s3, { shot: s3, rank: 1 }]]) };
    assert.equal(plan.nextPick(think).shot, s3);
    plan.refused.add(s3);
    plan.refused.add(s2);
    assert.equal(plan.nextPick(think), null);
});

test('the 8 is refused when the only strokes that pot it scratch', () => {
    const plan = planner({}, null);
    plan.eightBall = true;
    const pick = { shot: {}, after: [] };
    assert.equal(plan.loses({ best: null, tried: [{ potted: true, scratch: true }, { potted: false, scratch: false }] }, pick), true);
    // Strokes that only miss it: still a pot to try.
    assert.equal(plan.loses({ best: null, tried: [{ potted: false, scratch: false }] }, pick), false);
    assert.equal(plan.loses({ best: { worth: 0 }, tried: [{ potted: true, scratch: true }] }, pick), false);
    // 9-ball: the 9 down with the cue ball is a foul, not a lost game.
    plan.eightBall = false;
    assert.equal(plan.loses({ best: null, tried: [{ potted: true, scratch: true }] }, pick), false);
});

test('with a pot chance to keep, a stroke under it is no option, unless the planned pot is under it too', () => {
    useTable('billiards');
    // A straight pot down a corner pocket's axis, 0.5 m each way.
    const u = { x: Math.SQRT1_2, z: Math.SQRT1_2 }, R = Ball.RADIUS;
    const back = (p, d) => ({ x: p.x - d * u.x, z: p.z - d * u.z });
    const P = { x: 1.25, z: 0.62 }, C = back(P, 0.5), G = back(C, 2 * R), Q = back(G, 0.5);
    const shot = { ball: ball(1), pocket: { corner: true, dir: u }, cuePath: [Q, G], objectPath: [C, P],
                   cutDeg: 0, vContact: 1.5, dCue: 0.5, power: 0.3, aimDir: u };
    const game = { mode: 'billiards', onSnooker: false, balls: [], cueball: { mesh: { position: Q } } };
    const p = potChance(shot, LEAVE_JUDGE, { pace: 0.3, mode: 'billiards' }).p;
    // The worth the shadow search gives a stroke on it, with `minP` to
    // keep and the plan's own chance on the pot `pickP`.
    const worthWith = (minP, pickP) => {
        const plan = planner({}, null);
        Object.assign(plan, { game, judge: LEAVE_JUDGE, minP });
        const think = { pick: { shot, after: [ball(2)], p: pickP }, from: (rest, balls, fn) => fn(),
                        value: () => ({ value: 1, plan: [] }), worth: (q, b, v) => q * (1 + v) };
        const set = { tips: [0], powerMults: [1], sideSeeds: 0, finalists: 0, maxSims: 1 };
        return plan.searchFor(think, null, set, null).ahead({ x: 0, z: 0 }, { power: 0.3, x: 0, y: 0, elev: 0 }).worth;
    };
    assert.ok(p > 0.5 && p < 0.999);
    assert.equal(worthWith(0, 0.9), p * 2);
    assert.equal(worthWith(p - 0.01, 0.9), p * 2);
    // The planned pot clears the bar, this stroke doesn't: no option.
    assert.equal(worthWith(p + 0.01, p + 0.01), -1);
    // Nothing planned on this pot clears it: judged as usual.
    assert.equal(worthWith(p + 0.01, p), p * 2);
});
