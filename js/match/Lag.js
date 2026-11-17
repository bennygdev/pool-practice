import { Table } from '../physics/Table.js';
import { RAIL_X } from '../physics/tuning.js';
import { BAULK_X } from './SnookerSpec.js';
import { gauss } from './gauss.js';

// The lag (WPA 3.2): both players roll a ball from the head string, one either
// side of the long string, off the foot cushion and back; the ball closest to
// the head cushion wins the break.
const LAG_Z = 0.15;           // each ball's distance from the long string
const LAG_AIM = -Math.PI / 2; // straight up the table (+x) as a yaw angle

// How each level lags: target impulse, its spread, and aim error. The lag is
// all pace: the ideal is ~0.507 N·s (34%), each 1% short costs ~18 cm and
// each 1% long only ~6.5 cm (the head rail takes the excess), so the better
// levels lean long (medians off the head cushion over 150 lags each: easy
// 40 cm, medium 24, hard 10, pro 5). aimDeg is sized against LAG_Z (~1.9° of
// error crosses the long string), so scale it with LAG_Z.
const LAG_SKILL = {
    easy:   { impulse: 0.477, powerErr: 0.18,  aimDeg: 1.10 },
    medium: { impulse: 0.505, powerErr: 0.11,  aimDeg: 0.55 },
    hard:   { impulse: 0.516, powerErr: 0.06,  aimDeg: 0.25 },
    pro:    { impulse: 0.518, powerErr: 0.025, aimDeg: 0.10 },
};

/** The lag's ideal power in %, for the hints. */
export const LAG_PERCENT = 34;

// The same lag on the snooker table: from the baulk line off the top cushion
// and back, nearest the baulk cushion wins and chooses who breaks off (the
// rulebook leaves who goes first to a lot or any way the players agree,
// rule 3(a)). The roll there and back is 6.32 m against pool's 4.36 m, so
// the balls start pool's 15 cm times that further from the centre line
// (the same aim error then crosses the middle) and keep pool's aim errors.
const SNOOKER_LAG_Z = 0.22;
// The pace, measured in this game's physics (a scratch lab rolling one ball
// at each strength): the ideal is ~0.503 N·s (40%, the lighter ball needs
// less than pool's 0.512), each 1% short costs ~22 cm and each 1% long
// ~11 cm (the snooker cushion gives back more at a creep, so leaning long
// pays less than on pool). Each level keeps pool's power and aim errors and
// its lean (pool's impulse over pool's ideal), so it wins the lag against
// each other level within 2 in 100 of its pool rate and fouls as often
// (easy about 1 in 40); its lags finish about twice as far from the cushion
// as on pool, the roll being longer.
const SNOOKER_LAG_SKILL = {
    easy:   { impulse: 0.469, powerErr: 0.18,  aimDeg: 1.10 },
    medium: { impulse: 0.496, powerErr: 0.11,  aimDeg: 0.55 },
    hard:   { impulse: 0.507, powerErr: 0.06,  aimDeg: 0.25 },
    pro:    { impulse: 0.509, powerErr: 0.025, aimDeg: 0.10 },
};
const SNOOKER_LAG_PERCENT = 40;

/** The lag as played on `game`'s table: where the balls start (x on the
    long centre line, z either side), the levels' strokes and the ideal
    power in %. */
export function lagSetup(game){
    if (game.onSnooker) return { x: BAULK_X, z: SNOOKER_LAG_Z, skill: SNOOKER_LAG_SKILL, percent: SNOOKER_LAG_PERCENT };
    return { x: -Table.LENGTH / 4, z: LAG_Z, skill: LAG_SKILL, percent: LAG_PERCENT };
}

/**
 * The lag for the break, while the match is in its 'lag' phase: the player
 * lags the cue ball and the AI its own lag ball, both strokes coming through
 * together. Each ball must reach the foot cushion once, stay its side of the
 * middle and off the side cushions; the nearer to the head cushion breaks.
 */
class Lag {
    constructor(match){
        this.match = match;
        this.game = match.game;
        this.ui = match.ui;
        this.players = null;   // per side: { foot, side, lastFoot, crossed, potted }
        this.fired = false;    // both strokes are on their way
        this.time = 0;
        this.settleDelay = 0;
    }

    /** Set up the lag on a bare table, with the AI already down on its ball. */
    start(){
        const match = this.match;
        match.phase = 'lag';
        match.isBreak = false;
        match.shotActive = false;
        this.fired = false;
        this.time = 0;

        this.game.clearTable();
        const setup = lagSetup(this.game);   // on the head string, or the baulk line
        this.game.cueball.placeAt(setup.x, setup.z);
        this.game.lagBall.placeAt(setup.x, -setup.z);

        const fresh = () => ({ foot: 0, side: 0, lastFoot: -1, crossed: false, potted: false });
        this.players = { player: fresh(), ai: fresh() };

        match.setTurn('player', true);

        // Open dead straight: a straight line is too fine to find by dragging.
        match.gameState.aim.along(LAG_AIM);
        if (this.game.onSnooker){
            this.ui.log('Lag for the break: roll off the top cushion and stop as close to the baulk ' +
                        'cushion as you can, without crossing the middle. The winner chooses who breaks off');
            this.ui.log(`Around ${setup.percent}% power is the length of the table and back`);
        } else {
            this.ui.log('Lag for the break — roll off the far cushion and stop as close ' +
                        'to the near rail as you can, without crossing the middle');
            this.ui.log(`Around ${LAG_PERCENT}% power is the length of the table and back (K for the coach)`);
        }

        // Both strokes come through together when the player plays theirs.
        const skill = setup.skill[match.difficulty] || setup.skill.medium;
        const err = gauss() * skill.aimDeg * Math.PI / 180;
        match.ai.addressLag(this.game.lagBall,
            { x: Math.cos(err), z: Math.sin(err) },
            skill.impulse * (1 + gauss() * skill.powerErr));
    }

    /** A cushion contact: the foot cushion counts once per visit, a side
        cushion is a foul. */
    onRail(ball, rail){
        const who = ball === this.game.cueball ? 'player'
                  : (ball === this.game.lagBall ? 'ai' : null);
        if (!who) return;
        const st = this.players[who];
        if (rail === 'long'){
            st.side++;
        } else if (rail === 'foot'){
            // Contacts fire every step against the cushion; count visits.
            if (this.time - st.lastFoot > 0.25) st.foot++;
            st.lastFoot = this.time;
        }
    }

    /** The player's stroke releases the AI's. One stroke each: the lag is
        a shot in play until it is judged, so the player can't strike their
        ball again while the AI's is still rolling. */
    onShotFired(){
        this.fired = true;
        this.match.shotActive = true;
        this.settleDelay = 0.6;
        this.match.ai.releaseLag();
        this.ui.hide('placeBallBtn');
    }

    /** A potted lag ball loses the lag (-1 is the AI's). */
    onPotted(id){
        if (id === -1) this.players.ai.potted = true;
    }

    /** The cue ball respots itself, so the player's pot is caught here. */
    onScratch(){
        this.players.player.potted = true;
    }

    update(dt){
        this.time += dt;
        const match = this.match;

        // The AI's backswing mirrors the player's.
        if (!this.fired){
            const gs = match.gameState;
            const drawing = gs.charging || gs.cueStick.pulling;
            match.ai.setLagPull(drawing ? gs.ui.strengthBar.progress : 0);
        }

        // Crossing into the other half at any point loses the lag.
        const watch = (who, ball, side) => {
            if (!ball.onTable) return;
            if (ball.mesh.position.z * side < 0) this.players[who].crossed = true;
        };
        watch('player', this.game.cueball, 1);
        watch('ai', this.game.lagBall, -1);

        if (!this.fired) return;
        this.settleDelay -= dt;
        if (this.settleDelay > 0) return;
        const settled = b => !b.onTable || b.isSleeping;
        if (settled(this.game.cueball) && settled(this.game.lagBall)) this.resolve();
    }

    /** A foul, or the distance from the ball's edge to the head cushion. */
    judge(who){
        const st = this.players[who];
        const ball = who === 'player' ? this.game.cueball : this.game.lagBall;
        if (st.potted || !ball.onTable) return { foul: 'the ball was pocketed' };
        if (st.crossed) return { foul: 'the ball crossed the middle of the table' };
        if (st.side) return { foul: 'the ball hit a side cushion' };
        if (!st.foot) return { foul: "the ball never reached the far cushion" };
        if (st.foot > 1) return { foul: 'the ball came back off the far cushion twice' };
        return { dist: Math.max(0, ball.mesh.position.x + RAIL_X) };
    }

    resolve(){
        this.fired = false;
        this.match.shotActive = false;
        const P = this.judge('player');
        const A = this.judge('ai');

        // Print to whatever precision separates the two distances.
        let dp = 1;
        if (!P.foul && !A.foul){
            while (dp < 4 && (P.dist * 100).toFixed(dp) === (A.dist * 100).toFixed(dp)) dp++;
        }
        const cm = d => `${(d * 100).toFixed(dp)} cm`;
        const rail = this.game.onSnooker ? 'baulk cushion' : 'rail';

        if (P.foul) this.ui.log(`Your lag: no good — ${P.foul}`);
        else this.ui.log(`Your lag: ${cm(P.dist)} off the ${rail}`);
        if (A.foul) this.ui.log(`The AI's lag: no good — ${A.foul}`);
        else this.ui.log(`The AI's lag: ${cm(A.dist)} off the ${rail}`);

        if (P.foul && A.foul){
            this.ui.log('Both lags lost — lag again');
            this.start();
            return;
        }
        // Both hard against the rail (judge clamps at zero).
        if (!P.foul && !A.foul && P.dist === A.dist){
            this.ui.log('Dead level — lag again');
            this.start();
            return;
        }

        const winner = P.foul ? 'ai' : A.foul ? 'player' : (P.dist < A.dist ? 'player' : 'ai');
        if (this.match.snooker) this.ui.log(winner === 'player' ? 'You win the lag' : 'The AI wins the lag');
        else this.ui.log(winner === 'player' ? 'You win the lag — your break' : 'The AI wins the lag and breaks');
        this.match.startBreak(winner, true);
    }
}

export { Lag };
