import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useTable } from '../js/physics/tuning.js';
import { SNOOKER_PROFILES } from '../js/match/AILevels.js';
import { SnookerStrategy } from '../js/match/SnookerStrategy.js';
import { REDS, COLOURS, BLUE } from '../js/match/SnookerSpec.js';

useTable('snooker12');

/** The snooker AI at `level`, with no game behind it (enough for the
    choices away from the table). */
function ai(level){
    return new SnookerStrategy({ game: null, advisor: null, profile: SNOOKER_PROFILES[level] });
}

/** A rules stand-in for turnStart: claim open or not, the break so far,
    snookers needed, and whether conceding is allowed. */
function rulesFor({ claim = false, breakPts = 0, need = 0, concede = true } = {}){
    return { mayClaim: () => claim, breakPts, snookersRequired: () => need, mayConcede: () => concede };
}

/** A table with `reds` reds and every colour on it. */
function tableWith(reds){
    return [...REDS.map((id, i) => ({ id, onTable: i < reds })), ...COLOURS.map(id => ({ id, onTable: true }))];
}

test('the AI claims with only the black left and more than 7 ahead', () => {
    for (const level of ['easy', 'medium', 'hard', 'pro']){
        assert.equal(ai(level).turnStart(rulesFor({ claim: true }), tableWith(0)), 'claim', level);
    }
});

test('on a 140 break hard and pro play on for the maximum; easy and medium claim', () => {
    const r = rulesFor({ claim: true, breakPts: 140 });
    assert.equal(ai('pro').turnStart(r, tableWith(0)), null);
    assert.equal(ai('hard').turnStart(r, tableWith(0)), null);
    assert.equal(ai('medium').turnStart(r, tableWith(0)), 'claim');
    assert.equal(ai('easy').turnStart(r, tableWith(0)), 'claim');
});

test('each level concedes at its own number of snookers, by reds left', () => {
    const pro = ai('pro'), easy = ai('easy'), medium = ai('medium');
    // Pro: 3 with more than 3 reds, 2 with 1-3 reds, 2 in the colours.
    assert.equal(pro.turnStart(rulesFor({ need: 2 }), tableWith(6)), null);
    assert.equal(pro.turnStart(rulesFor({ need: 3 }), tableWith(6)), 'concede');
    assert.equal(pro.turnStart(rulesFor({ need: 1 }), tableWith(2)), null);
    assert.equal(pro.turnStart(rulesFor({ need: 2 }), tableWith(2)), 'concede');
    assert.equal(pro.turnStart(rulesFor({ need: 2 }), tableWith(0)), 'concede');
    // Medium plays on longer; easy only gives up in the colours.
    assert.equal(medium.turnStart(rulesFor({ need: 3 }), tableWith(6)), null);
    assert.equal(medium.turnStart(rulesFor({ need: 4 }), tableWith(6)), 'concede');
    assert.equal(easy.turnStart(rulesFor({ need: 9 }), tableWith(6)), null);
    assert.equal(easy.turnStart(rulesFor({ need: 2 }), tableWith(0)), null);
    assert.equal(easy.turnStart(rulesFor({ need: 3 }), tableWith(0)), 'concede');
});

test('no concession unless the rules allow one, and none when no snooker is needed', () => {
    assert.equal(ai('pro').turnStart(rulesFor({ need: 5, concede: false }), tableWith(0)), null);
    assert.equal(ai('pro').turnStart(rulesFor({ need: 0 }), tableWith(0)), null);
});

/** A foul verdict and the match around it: `options` offered, misses in a
    row `count`, the offender's original position snookered or not. */
function foul({ options = ['play', 'playAgain', 'replace'], count = 1, warned = false, snookered = true,
                freeBall = false } = {}){
    // Cue ball at the origin; a red straight up the table behind the blue
    // (snookered), or with the blue off the line (in view).
    const positions = { 0: { x: 0, z: 0 }, 1: { x: 1, z: 0 }, [BLUE]: { x: 0.3, z: snookered ? 0 : 0.5 } };
    const rules = {
        missSeq: { offender: 'player', count, fullBall: false, warned },
        pending: { snapshot: { phase: 'red', onTable: [1, BLUE], positions, inHand: false } },
    };
    return { v: { options, freeBall, foul: 'wrong ball first', miss: options.includes('replace') }, match: { rules } };
}

test('easy always plays on; medium puts the balls back after a miss from a snooker, up to its cap', () => {
    const easy = ai('easy'), medium = ai('medium');
    let f = foul();
    assert.equal(easy.foulChoice(f.v, f.match), 'play');
    assert.equal(medium.foulChoice(f.v, f.match), 'replace');
    f = foul({ snookered: false });
    assert.equal(medium.foulChoice(f.v, f.match), 'play');
    f = foul({ count: SNOOKER_PROFILES.medium.snooker.maxReplace + 1 });
    assert.equal(medium.foulChoice(f.v, f.match), 'play');
});

test('the judged choice puts back up to its cap, then plays on', () => {
    const pro = ai('pro');
    pro.chanceFor = () => 0.1;
    pro.awkward = () => false;
    let f = foul({ count: 1 });
    assert.equal(pro.foulChoice(f.v, f.match), 'replace');
    f = foul({ count: SNOOKER_PROFILES.pro.snooker.maxReplace + 1 });
    assert.equal(pro.foulChoice(f.v, f.match), 'play');
    // A good pot on now: play it rather than have them replay.
    pro.chanceFor = () => 0.9;
    f = foul({ count: 1 });
    assert.equal(pro.foulChoice(f.v, f.match), 'play');
});

test('the AI never answers a foul with a choice that was not offered', () => {
    for (const level of ['easy', 'medium', 'hard', 'pro']){
        const s = ai(level);
        s.chanceFor = () => 0.05;
        s.awkward = () => true;
        for (const options of [['play'], ['play', 'playAgain'], ['play', 'playAgain', 'replace']]){
            for (const count of [1, 3, 9]){
                const f = foul({ options, count });
                assert.ok(options.includes(s.foulChoice(f.v, f.match)), `${level} ${options} ${count}`);
            }
        }
    }
});

test('a stroke must leave a touching ball by the level\'s margin, never along or into it', () => {
    const s = ai('pro');
    s.touch = [{ id: 1, x: 1, z: 0 }];
    const at = deg => ({ x: Math.cos(deg * Math.PI / 180), z: Math.sin(deg * Math.PI / 180) });
    assert.equal(s.awayOk(at(180)), true);
    assert.equal(s.awayOk(at(105)), true);
    assert.equal(s.awayOk(at(95)), false);      // barely past square: it can still drag the ball
    assert.equal(s.awayOk(at(90)), false);
    assert.equal(s.awayOk(at(45)), false);      // into it: a push
    // A shakier stroke needs more room.
    const easy = ai('easy');
    easy.touch = s.touch;
    assert.equal(easy.awayOk(at(100.2)), false);
    assert.equal(s.awayOk(at(100.2)), true);
    // Nothing touching: any line.
    s.touch = [];
    assert.equal(s.awayOk(at(0)), true);
});
