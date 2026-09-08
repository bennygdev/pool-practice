import { AIPlayer } from './AIPlayer.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { WALL_X } from './AimAssist.js';
import { tableView } from './Rules.js';

// --- The lag (WPA 3.2) ---------------------------------------------------
// Both players shoot a ball simultaneously from behind the head string, one
// either side of the long string, off the foot cushion and back; whoever's
// ball stops closest to the head cushion wins and chooses who breaks.
// How far each ball sits either side of the centre line. Close enough that
// both are in view together; the trade-off is that a ball has only this much
// lateral drift before it crosses the long string and loses the lag, so the
// aim errors below are sized against it.
const LAG_Z = 0.15;
// Dead straight down the table (+x, into the foot cushion) as a yaw angle:
// Game.aimAngle() maps θ to the direction (−sinθ, 0, −cosθ), so +x is −90°.
// The lag opens on exactly this angle — see startLag.
const LAG_AIM = -Math.PI / 2;

// How each level lags, measured in-engine (50 lags per level, 4.6m round
// trip): the pace it aims for, the spread on it, and how straight it rolls.
//
// The pace is the honest difficulty knob here. Cushion rebounds in this engine
// keep anywhere from 59% to 88% of the ball's speed depending on how the
// contact lands, which puts ±60cm of noise on every lag no matter how well it
// is struck — so a tighter stroke alone stops separating the levels once the
// spread is under ~7%. What does separate them is pace judgement, exactly as
// it does at a real table: a beginner has no feel for how hard a 4.6m roll
// needs to be hit and leaves it short, a pro knows it in their hands.
//
// Measured medians: pro 94cm off the rail, hard 100, medium 110, easy 169
// (and easy loses 6% of lags outright to a foul). Head to head, pro beats
// easy 86%, medium 62%, hard 57%.
// aimDeg is sized against LAG_Z: over the 4.6m round trip a ball drifts
// sideways by roughly its aim error times the path, so the angle that puts it
// over the long string is only ~1.9° from 0.15m out. Halving LAG_Z therefore
// halved these, which keeps the foul rates where they were (easy ~6%, the
// rest clean) instead of easy crossing the middle on half its lags.
const LAG_SKILL = {
    easy:   { impulse: 0.375, powerErr: 0.24,  aimDeg: 1.10 },
    medium: { impulse: 0.425, powerErr: 0.12,  aimDeg: 0.55 },
    hard:   { impulse: 0.440, powerErr: 0.06,  aimDeg: 0.25 },
    pro:    { impulse: 0.445, powerErr: 0.025, aimDeg: 0.10 },
};

// WPA ball colours, shared by a solid and the stripe seven above it.
const BALL_COLORS = {
    1: '#f5c61f', 2: '#123ecd', 3: '#cd1b12', 4: '#8412cd',
    5: '#ff7f00', 6: '#269c0f', 7: '#a20000', 8: '#111111',
};

const colorOf = id => BALL_COLORS[id <= 8 ? id : id - 8];

/** Standard normal (Box-Muller) — lag errors cluster around the intended
    stroke instead of spreading evenly, the way a real one does. */
function gauss(){
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * A match against the AI, 8-ball or 9-ball. Owns the turn state machine,
 * ball in hand, the lag and the settle timing; the game's own rules — how to
 * rack, what is legal to hit, what a finished shot means, what the HUD shows
 * — come from the rules object handed to start() (see Rules.js), so this
 * file never asks which game it is playing except to lay out the HUD.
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

        // After a foul the incoming player gets the cue ball in hand. Placement
        // is done through Free Cam (fly in, drag the ball, exit to confirm) —
        // that is the only way the cue ball can ever be moved by hand.
        this.ballInHand = null;   // 'player' | 'ai' | null

        // 'lag' while the two of you are rolling for the break, 'play' after.
        this.phase = 'play';

        // The rules object for the game being played; set by start().
        this.rules = null;

        document.getElementById('aiDifficulty').onchange =
            evt => this.setDifficulty(evt.target.value);
    }

    /** The player may reposition the cue ball with Free Cam right now — either
        with ball in hand after a foul, or when placing for their own break. */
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

    /** May the player reposition the cue ball, and where? A 9-ball break has
        to be placed behind the head string; ball in hand goes anywhere. */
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

    /** Set up the lag: bare table, both balls on the head string either side
        of the long string, the AI already down on its shot. Nothing is racked
        until the lag is settled — as at a real table. */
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

        // You address the lag dead straight, the way you would at a real table
        // where your stance sets the line. The camera is the aim and it is a
        // continuous angle, so there is no straight to find by dragging: over
        // the 4.6m round trip the cushion mirrors any error and doubles it, and
        // a dead heat here is 3mm — an angle far finer than a mouse can hold.
        // Everything after this first frame is still yours to move.
        this.gameState.aimAlong(LAG_AIM);
        this.ui.log('Lag for the break — roll off the far cushion and stop as close ' +
                    'to the near rail as you can, without crossing the middle');
        this.ui.log('Around 30% power is the length of the table and back (K for the coach)');

        // The AI gets down on its ball now and waits: both strokes come
        // through together the moment you play yours.
        const skill = LAG_SKILL[this.difficulty] || LAG_SKILL.medium;
        const err = gauss() * skill.aimDeg * Math.PI / 180;
        this.ai.addressLag(this.game.lagBall,
            { x: Math.cos(err), z: Math.sin(err) },
            skill.impulse * (1 + gauss() * skill.powerErr));
    }

    /** Cushion contacts, routed here from Game.onBallCollide. The lag cares
        which rail: the foot cushion exactly once, a side rail never. In play
        the 9-ball rail rule only cares that some ball touched one after the
        first contact, and the break counts how many object balls did. */
    onRailContact(ball, rail){
        if (this.phase === 'lag'){
            const who = ball === this.game.cueball ? 'player'
                      : (ball === this.game.lagBall ? 'ai' : null);
            if (!who) return;
            const st = this.lag[who];
            if (rail === 'long'){
                st.side++;
            } else if (rail === 'foot'){
                // Cannon fires a contact per step while the ball is against the
                // cushion; only count separate visits to it.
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

        // Both of you are down on the shot: the AI's backswing tracks yours,
        // so the two cues draw back together and come through together.
        if (!this.lagFired){
            const gs = this.gameState;
            const drawing = gs.charging || gs.cueStick.pulling;
            this.ai.setLagPull(drawing ? gs.ui.strengthBar.progress : 0);
        }

        // Crossing into the opponent's half loses the lag, so watch the whole
        // roll rather than just where the ball finishes.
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

    /** Was this lag legal, and if so how close to the head cushion did it
        finish? Distance is measured from the ball's edge to the cushion. */
    judgeLag(who){
        const st = this.lag[who];
        const ball = who === 'player' ? this.game.cueball : this.game.lagBall;
        if (st.potted || !ball.onTable) return { foul: 'the ball was pocketed' };
        if (st.crossed) return { foul: 'the ball crossed the middle of the table' };
        if (st.side) return { foul: 'the ball hit a side cushion' };
        if (!st.foot) return { foul: "the ball never reached the far cushion" };
        if (st.foot > 1) return { foul: 'the ball came back off the far cushion twice' };
        return { dist: Math.max(0, ball.mesh.position.x + WALL_X - Ball.RADIUS) };
    }

    resolveLag(){
        this.lagFired = false;
        const P = this.judgeLag('player');
        const A = this.judgeLag('ai');

        // No referee here, so there is no "too close to call" — the engine has
        // both distances exactly and simply calls the closer one. The readout
        // has to be able to justify that, though: at a fixed 0.1cm a tight lag
        // prints two identical numbers next to a decisive verdict. So print to
        // whatever precision actually separates them, and no further.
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
        // The one case the numbers genuinely cannot separate: judgeLag clamps at
        // zero, so two balls both finishing hard against the rail read the same.
        if (!P.foul && !A.foul && P.dist === A.dist){
            this.ui.log('Dead level — lag again');
            this.startLag();
            return;
        }

        // One of them fouled, or both are legal and one finished closer. The
        // winner breaks — nobody hands the break away, so nobody is asked.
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
            // The break can be placed: offer the placement camera.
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
        // Whatever the coach was showing described the previous position.
        this.gameState.hideAdvice();
        // 'watching' locks out all player shot input while the AI is at the
        // table (and hides the aiming lines / player stick with it).
        this.gameState.state = who === 'player' ? 'playing' : 'watching';
        document.getElementById('p1Panel').classList.toggle('active', who === 'player');
        document.getElementById('aiPanel').classList.toggle('active', who === 'ai');
        if (who === 'ai'){
            this.gameState.aimAssist.clear();
            // Clean pad until the AI shows its chosen tip contact at address.
            this.gameState.spinControl.setSpin(0, 0);
            this.aiDelay = 0.9; // a beat before the AI steps up to the table
        } else {
            // Fresh stroke: the red dot returns to centre for every player turn.
            this.gameState.spinControl.setSpin(0, 0);
            if (!keepTurn) this.ui.log('Your turn');
            // You may have been off walking the table while the AI played —
            // nothing forces you down, but say where the way back is.
            if (this.gameState.freeCam.enabled && !this.gameState.placeMode){
                this.ui.log('Free cam is still on — F or Esc to come back and shoot');
            }
        }
        this.updateHud();
    }

    /** Legal target balls for `who` right now, from the rules. Nothing to
        aim at during the lag but the far rail. */
    targetsFor(who){
        if (this.phase === 'lag') return [];
        return this.ballsFor(this.rules.targets(who, this.tableView()));
    }

    /** What `who` would be on after potting `ball` — the AI and the coach
        play position to this. */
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
            // Your stroke is the starting gun: the AI's comes through with it.
            this.lagFired = true;
            this.settleDelay = 0.6;
            this.ai.releaseLag();
            this.ui.hide('placeBallBtn');
            return;
        }
        // The AI's timed break gets the same call-out the player's does, so a
        // pro burying the red reads as a thing that just happened to you.
        const zone = by === 'ai' && this.ai.plan && this.ai.plan.breakZone;
        if (zone){
            const pct = Math.round(zone.power * 100);
            this.ui.log(zone.label ? `The AI times the break ${zone.label} — ${pct}%`
                                   : `The AI mistimes the break — ${pct}%`);
        }
        this.shotEvents = {
            potted: [],
            scratch: false,
            // The rail rule: has any ball touched a cushion since the cue ball's
            // first object-ball contact? And which object balls have touched
            // one at all — the break needs four.
            railAfter: false,
            railBalls: new Set(),
            // Whatever the verdict will need to know about how things stood
            // when the shot began (8-ball: was the shooter on the 8?; 9-ball:
            // which ball was lowest).
            snapshot: this.rules.beforeShot(by, this.tableView()),
        };
        // Taking the shot spends any placement (break or ball-in-hand): stow
        // the Place Ball button until the player may next move the cue ball.
        // Free look is untouched — it is always available.
        if (by === 'player') this.ui.hide('placeBallBtn');
        this.ballInHand = null;
        this.shotActive = true;
        this.settleDelay = 0.6; // let the struck balls wake before settle checks
    }

    onBallPotted(id){
        if (this.phase === 'lag'){
            // A potted lag ball loses the lag; it is not part of any rack.
            if (id === -1) this.lag.ai.potted = true;
            return;
        }
        if (this.shotActive) this.shotEvents.potted.push(id);
        this.updateHud();
    }

    onScratch(){
        // The cue ball respots itself rather than leaving the table, so a lag
        // scratch has to be caught here rather than read off the ball.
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
            // The incoming player gets the cue ball in hand, anywhere on the table.
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${v.foul}`);
            this.setTurn(opp, true);
            if (opp === 'player'){
                // The placement camera is the precise way to set the ball down —
                // offered in a match only while ball in hand is held (exit = confirm).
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
            // One shared rack for both sides, so one box: the name tabs above
            // it say whose turn it is and whether they hold ball in hand. The
            // 8-ball panels stay down. During the lag nothing is racked yet.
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
