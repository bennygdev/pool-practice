import { AIPlayer } from './AIPlayer.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { RAIL_X } from '../physics/tuning.js';
import { isCloth } from '../physics/mode.js';
import { tableView } from './Rules.js';
import { gauss } from './gauss.js';

// The lag (WPA 3.2): both players roll a ball from the head string, one either
// side of the long string, off the foot cushion and back; the ball closest to
// the head cushion wins the break.
const LAG_Z = 0.15;           // each ball's distance from the long string
const LAG_AIM = -Math.PI / 2; // straight up the table (+x) as a yaw angle

// How each level lags: target impulse, its spread, and aim error. The lag is
// all pace: the ideal is ~0.558 N·s (37%), each 1% short costs ~15 cm and
// each 1% long only ~5 cm (the head rail takes the excess), so the better
// levels lean long. Medians ~4 / 11 / 23 / 50 cm for pro / hard / medium /
// easy. aimDeg is sized against LAG_Z (~1.9° of error crosses the long
// string), so scale it with LAG_Z.
const LAG_SKILL = {
    easy:   { impulse: 0.520, powerErr: 0.18,  aimDeg: 1.10 },
    medium: { impulse: 0.550, powerErr: 0.11,  aimDeg: 0.55 },
    hard:   { impulse: 0.562, powerErr: 0.06,  aimDeg: 0.25 },
    pro:    { impulse: 0.565, powerErr: 0.025, aimDeg: 0.10 },
};
// The new physics' ideal lag is ~0.530 N·s (35%), so its paces scale down.
const LAG_CLOTH = 0.943;

/** The lag's ideal power in %, for the hints. */
export const lagPercent = () => isCloth() ? 35 : 37;

// Ball colours, shared by a solid and the stripe eight above it.
const BALL_COLORS = {
    1: '#f5c61f', 2: '#123ecd', 3: '#cd1b12', 4: '#8412cd',
    5: '#ff7f00', 6: '#269c0f', 7: '#a20000', 8: '#111111',
};

const colorOf = id => BALL_COLORS[id <= 8 ? id : id - 8];

/**
 * A match against the AI, 8-ball or 9-ball: turns, ball in hand, the lag and
 * settle timing. The game's own rules come from the rules object passed to
 * start() (Rules.js).
 */
class MatchManager {
    constructor(game, gameState){
        this.game = game;
        this.gameState = gameState;
        this.ui = gameState.ui;
        this.active = false;
        this.difficulty = 'medium';

        this.ai = new AIPlayer(game);
        this.ai.onShot = () => this.onShotFired('ai');

        this.ballInHand = null;   // 'player' | 'ai' | null
        this.phase = 'play';      // 'lag' | 'play'
        this.rules = null;        // set by start()

        document.getElementById('aiDifficulty').onchange =
            evt => this.setDifficulty(evt.target.value);
    }

    /** The player may move the cue ball now: ball in hand, or placing their
        break. */
    get playerPlacing(){
        return this.active && this.turn === 'player'
            && (this.ballInHand === 'player' || this.isBreak)
            && this.gameState.state === 'playing' && this.game.cueball.isSleeping
            && !this.gameState.charging;
    }

    setDifficulty(level){
        this.difficulty = level;
        this.ai.setDifficulty(level);
        const sel = document.getElementById('aiDifficulty');
        if (sel.value !== level) sel.value = level;
        if (this.active) this.ui.log(`AI difficulty: ${level}`);
    }

    start(difficulty, lag = true, rules){
        this.active = true;
        this.rules = rules;
        this.rules.reset();
        this.setDifficulty(difficulty);
        this.isBreak = true;
        this.shotActive = false;
        this.shotEvents = null;
        this.ballInHand = null;
        this.aiDelay = 0;
        document.body.classList.add('match');
        this.updateHud();
        this.ui.log(`${rules.name} match vs AI (${difficulty})`);
        if (lag) this.startLag();
        else this.startBreak('player');
    }

    /** The plain { id, onTable } list the rules read. */
    tableView(){
        return tableView(this.game.balls);
    }

    /** Ball objects for a list of ids, potted ones left out. */
    ballsFor(ids){
        return this.game.balls.filter(b => ids.includes(b.id) && !b.fallen);
    }

    /** Placement limits: a 9-ball break goes behind the head string; ball in
        hand goes anywhere. */
    placementBounds(){
        if (this.active && this.isBreak && this.rules.breakInKitchen && this.turn === 'player'){
            return { xMax: -Table.LENGTH / 4 };
        }
        return null;
    }

    abort(){
        this.active = false;
        this.shotActive = false;
        this.ballInHand = null;
        this.phase = 'play';
        this.lag = null;
        this.ai.cancel();
        this.game.lagBall.removeFromTable();
        document.body.classList.remove('match');
    }

    /* ---------- The lag: who gets the break (WPA 3.2) ---------- */

    /** Set up the lag on a bare table, with the AI already down on its ball. */
    startLag(){
        this.phase = 'lag';
        this.isBreak = false;
        this.shotActive = false;
        this.lagFired = false;
        this.lagTime = 0;

        this.game.clearTable();
        const x = -Table.LENGTH / 4;   // on the head string
        this.game.cueball.placeAt(x, LAG_Z);
        this.game.lagBall.placeAt(x, -LAG_Z);

        const fresh = () => ({ foot: 0, side: 0, lastFoot: -1, crossed: false, potted: false });
        this.lag = { player: fresh(), ai: fresh() };

        this.setTurn('player', true);

        // Open dead straight: a straight line is too fine to find by dragging.
        this.gameState.aim.along(LAG_AIM);
        this.ui.log('Lag for the break — roll off the far cushion and stop as close ' +
                    'to the near rail as you can, without crossing the middle');
        this.ui.log(`Around ${lagPercent()}% power is the length of the table and back (K for the coach)`);

        // Both strokes come through together when the player plays theirs.
        const skill = LAG_SKILL[this.difficulty] || LAG_SKILL.medium;
        const err = gauss() * skill.aimDeg * Math.PI / 180;
        this.ai.addressLag(this.game.lagBall,
            { x: Math.cos(err), z: Math.sin(err) },
            skill.impulse * (isCloth() ? LAG_CLOTH : 1) * (1 + gauss() * skill.powerErr));
    }

    /** Cushion contacts from Game.onBallCollide. The lag needs the foot
        cushion exactly once and no side rail; in play the rail rule needs a
        cushion after the first contact, and the break counts object balls. */
    onRailContact(ball, rail){
        if (this.phase === 'lag'){
            const who = ball === this.game.cueball ? 'player'
                      : (ball === this.game.lagBall ? 'ai' : null);
            if (!who) return;
            const st = this.lag[who];
            if (rail === 'long'){
                st.side++;
            } else if (rail === 'foot'){
                // Contacts fire every step against the cushion; count visits.
                if (this.lagTime - st.lastFoot > 0.25) st.foot++;
                st.lastFoot = this.lagTime;
            }
            return;
        }
        if (!this.shotActive) return;
        const ev = this.shotEvents;
        if (this.game.cueball.firstContactId !== null) ev.railAfter = true;
        if (ball.id > 0) ev.railBalls.add(ball.id);
    }

    updateLag(dt){
        this.lagTime += dt;

        // The AI's backswing mirrors the player's.
        if (!this.lagFired){
            const gs = this.gameState;
            const drawing = gs.charging || gs.cueStick.pulling;
            this.ai.setLagPull(drawing ? gs.ui.strengthBar.progress : 0);
        }

        // Crossing into the other half at any point loses the lag.
        const watch = (who, ball, side) => {
            if (!ball.onTable) return;
            if (ball.mesh.position.z * side < 0) this.lag[who].crossed = true;
        };
        watch('player', this.game.cueball, 1);
        watch('ai', this.game.lagBall, -1);

        if (!this.lagFired) return;
        this.settleDelay -= dt;
        if (this.settleDelay > 0) return;
        const settled = b => !b.onTable || b.isSleeping;
        if (settled(this.game.cueball) && settled(this.game.lagBall)) this.resolveLag();
    }

    /** A foul, or the distance from the ball's edge to the head cushion. */
    judgeLag(who){
        const st = this.lag[who];
        const ball = who === 'player' ? this.game.cueball : this.game.lagBall;
        if (st.potted || !ball.onTable) return { foul: 'the ball was pocketed' };
        if (st.crossed) return { foul: 'the ball crossed the middle of the table' };
        if (st.side) return { foul: 'the ball hit a side cushion' };
        if (!st.foot) return { foul: "the ball never reached the far cushion" };
        if (st.foot > 1) return { foul: 'the ball came back off the far cushion twice' };
        return { dist: Math.max(0, ball.mesh.position.x + RAIL_X) };
    }

    resolveLag(){
        this.lagFired = false;
        const P = this.judgeLag('player');
        const A = this.judgeLag('ai');

        // Print to whatever precision separates the two distances.
        let dp = 1;
        if (!P.foul && !A.foul){
            while (dp < 4 && (P.dist * 100).toFixed(dp) === (A.dist * 100).toFixed(dp)) dp++;
        }
        const cm = d => `${(d * 100).toFixed(dp)} cm`;

        if (P.foul) this.ui.log(`Your lag: no good — ${P.foul}`);
        else this.ui.log(`Your lag: ${cm(P.dist)} off the rail`);
        if (A.foul) this.ui.log(`The AI's lag: no good — ${A.foul}`);
        else this.ui.log(`The AI's lag: ${cm(A.dist)} off the rail`);

        if (P.foul && A.foul){
            this.ui.log('Both lags lost — lag again');
            this.startLag();
            return;
        }
        // Both hard against the rail (judgeLag clamps at zero).
        if (!P.foul && !A.foul && P.dist === A.dist){
            this.ui.log('Dead level — lag again');
            this.startLag();
            return;
        }

        const winner = P.foul ? 'ai' : A.foul ? 'player' : (P.dist < A.dist ? 'player' : 'ai');
        this.ui.log(winner === 'player'
            ? 'You win the lag — your break'
            : 'The AI wins the lag and breaks');
        this.startBreak(winner);
    }

    /** Lag settled (or skipped): rack the game and hand `who` the break. */
    startBreak(who){
        this.phase = 'play';
        this.isBreak = true;
        this.shotActive = false;
        this.lag = null;
        this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
        this.setTurn(who, true);
        if (who === 'player'){
            this.ui.log(this.gameState.timedBreak
                ? 'Your break — time the needle, up to 200% if you find the red'
                : 'Your break — the power bar opens up to 150% for it');
            this.ui.show('placeBallBtn');
            this.ui.log(this.rules.breakInKitchen
                ? 'Place your break anywhere behind the head string with Place Ball (P), or just shoot from here'
                : 'Place your break with Place Ball (P), or just shoot from here');
            if (this.rules.id === '9ball'){
                this.ui.log('Hit the 1 first — a pot or four balls to a cushion makes the break legal');
            }
        } else {
            this.ui.log('The AI breaks');
        }
    }

    other(who){
        return who === 'player' ? 'ai' : 'player';
    }

    name(who){
        return who === 'player' ? 'You' : 'The AI';
    }

    setTurn(who, keepTurn = false){
        this.turn = who;
        this.gameState.coachPanel.hide();
        // 'watching' locks out player shot input while the AI is at the table.
        this.gameState.state = who === 'player' ? 'playing' : 'watching';
        document.getElementById('p1Panel').classList.toggle('active', who === 'player');
        document.getElementById('aiPanel').classList.toggle('active', who === 'ai');
        if (who === 'ai'){
            this.gameState.aimAssist.clear();
            this.gameState.spinControl.setSpin(0, 0);
            this.aiDelay = 0.9; // a beat before the AI steps up to the table
        } else {
            this.gameState.spinControl.setSpin(0, 0);
            if (!keepTurn) this.ui.log('Your turn');
            if (this.gameState.freeCam.enabled && !this.gameState.placeMode){
                this.ui.log('Free cam is still on — F or Esc to come back and shoot');
            }
        }
        this.updateHud();
    }

    /** Legal target balls for `who` (none during the lag). */
    targetsFor(who){
        if (this.phase === 'lag') return [];
        return this.ballsFor(this.rules.targets(who, this.tableView()));
    }

    /** What `who` would be on after potting `ball`. */
    nextFor(who, ball){
        return this.ballsFor(this.rules.nextTargets(who, this.tableView(), ball.id));
    }

    /** Everything the AI needs to plan a turn. */
    aiContext(){
        return {
            targets: this.targetsFor('ai'),
            opponents: this.targetsFor('player'),
            tableOpen: this.rules.tableOpen('ai', this.isBreak),
            nextFor: ball => this.nextFor('ai', ball),
            rules: this.rules,
        };
    }

    onShotFired(by){
        if (this.phase === 'lag'){
            // The player's stroke releases the AI's.
            this.lagFired = true;
            this.settleDelay = 0.6;
            this.ai.releaseLag();
            this.ui.hide('placeBallBtn');
            return;
        }
        // Call out the AI's timed break, as for the player's.
        const zone = by === 'ai' && this.ai.plan && this.ai.plan.breakZone;
        if (zone){
            const pct = Math.round(zone.power * 100);
            this.ui.log(zone.label ? `The AI times the break ${zone.label} — ${pct}%`
                                   : `The AI mistimes the break — ${pct}%`);
        }
        this.shotEvents = {
            potted: [],
            scratch: false,
            railAfter: false,       // a cushion after the first contact (rail rule)
            railBalls: new Set(),   // object balls that reached a cushion (break)
            // How things stood when the shot began, for the verdict.
            snapshot: this.rules.beforeShot(by, this.tableView()),
        };
        // Taking the shot spends any placement.
        if (by === 'player') this.ui.hide('placeBallBtn');
        this.ballInHand = null;
        this.shotActive = true;
        this.settleDelay = 0.6; // let the struck balls wake before settle checks
    }

    onBallPotted(id){
        if (this.phase === 'lag'){
            // A potted lag ball loses the lag.
            if (id === -1) this.lag.ai.potted = true;
            return;
        }
        if (this.shotActive) this.shotEvents.potted.push(id);
        this.updateHud();
    }

    onScratch(){
        // The cue ball respots itself, so a lag scratch is caught here.
        if (this.phase === 'lag'){ this.lag.player.potted = true; return; }
        if (this.shotActive) this.shotEvents.scratch = true;
    }

    update(dt){
        if (!this.active) return;

        this.ai.update(dt);

        if (this.phase === 'lag'){
            this.updateLag(dt);
            return;
        }

        if (this.aiDelay > 0 && !this.shotActive && this.turn === 'ai'
            && this.gameState.state === 'watching'){
            this.aiDelay -= dt;
            if (this.aiDelay <= 0){
                if (this.ballInHand === 'ai'){
                    this.ballInHand = null;
                    this.ai.chooseBallInHand(this.aiContext());
                    this.ui.log('The AI places the cue ball');
                } else if (this.isBreak && isCloth()){
                    this.ai.placeForBreak(this.rules);
                }
                this.ai.beginTurn(this.aiContext());
            }
        }

        if (this.shotActive){
            this.settleDelay -= dt;
            if (this.settleDelay <= 0 &&
                this.game.balls.every(b => b.fallen || b.isSleeping)){
                this.resolveShot();
            }
        }
    }

    resolveShot(){
        this.shotActive = false;
        const shooter = this.turn;
        const ev = this.shotEvents;
        const wasBreak = this.isBreak;
        this.isBreak = false;

        const v = this.rules.judge({
            shooter,
            potted: ev.potted,
            scratch: ev.scratch,
            firstContact: this.game.cueball.firstContactId,
            railAfter: ev.railAfter,
            breakRailBalls: ev.railBalls,
            wasBreak,
            snapshot: ev.snapshot,
            table: this.tableView(),
        });

        for (const id of v.respot) this.gameState.respot(id);
        for (const line of v.log) this.ui.log(line);
        this.updateHud();

        if (v.end){
            const winner = v.end.winner === 'shooter' ? shooter : this.other(shooter);
            this.endMatch(winner, v.end.detail);
            return;
        }

        if (v.foul){
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${v.foul}`);
            this.setTurn(opp, true);
            if (opp === 'player'){
                this.ui.show('placeBallBtn');
                this.ui.log('Ball in hand — press Place Ball (P) to move the cue ball, exit to confirm');
            } else {
                this.ui.log('The AI has ball in hand');
            }
            return;
        }

        if (v.keepTurn) this.setTurn(shooter, true);
        else this.setTurn(this.other(shooter));
    }

    endMatch(winner, detail){
        this.ai.cancel();
        this.shotActive = false;
        this.gameState.state = 'matchover';
        this.updateHud();
        const title = winner === 'player' ? 'You win!' : 'AI wins';
        const body = winner === 'player'
            ? `${detail} Nice shooting.`
            : detail;
        this.ui.showMessage(title, body, ['rematchBtn', 'msgMenuBtn']);
    }

    updateHud(){
        if (!this.rules) return;
        const table = this.tableView();
        if (this.rules.id === '9ball'){
            // One shared rack: the strip's name tabs show the turn.

            const lag = this.phase === 'lag';
            const active = lag ? null : this.turn;
            const status = lag ? '' : (this.ballInHand === active ? 'ball in hand' : 'shooting');
            this.ui.hide('matchHud');
            this.gameState.renderNineHud({ active, status, lag });
            return;
        }
        this.ui.show('matchHud');
        this.renderPanel('p1Panel', this.rules.hud('player', table));
        this.renderPanel('aiPanel', this.rules.hud('ai', table));
    }

    renderPanel(panelId, { group, potted }){
        const panel = document.getElementById(panelId);
        const label = panel.querySelector('.groupLabel');
        const row = panel.querySelector('.ballRow');

        if (!group){
            label.textContent = 'Open table';
            row.innerHTML = '';
            return;
        }

        label.textContent = group === 'solid' ? 'Solids' : 'Stripes';
        row.innerHTML = '';
        const ids = [...this.rules.groupIds(group), 8];
        for (const id of ids){
            const icon = document.createElement('span');
            icon.className = 'ballIcon'
                + (id > 8 ? ' stripe' : '')
                + (potted.includes(id) ? ' potted' : '');
            icon.style.setProperty('--ball-color', colorOf(id));
            const num = document.createElement('span');
            num.className = 'ballNum';
            num.textContent = id;
            icon.appendChild(num);
            row.appendChild(icon);
        }
    }
}

export { MatchManager };
