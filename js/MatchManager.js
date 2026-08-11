import { AIPlayer } from './AIPlayer.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { WALL_X } from './AimAssist.js';

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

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

const groupOf = id => id === 8 ? 'eight' : (id < 8 ? 'solid' : 'stripe');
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
 * A match of 8-ball against the AI. Owns the turn state machine and rules:
 * the player breaks; pots off the break keep the turn but leave the table
 * open; the first ball potted after that assigns solids/stripes; potting one
 * of your own keeps your turn; a dry shot or a scratch passes it (the cue
 * ball respots behind the headstring, as in practice). WPA rules on the
 * opponent's balls: sinking one off a legal hit is no foul — it stays down —
 * and the turn is decided purely by whether one of the shooter's own dropped
 * too (yes: shoot on; no: hand the table over). The 8 ball ends the game —
 * early it's a loss, after clearing your group it's the win, unless the cue
 * ball follows it down on the same shot, which loses instead.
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

    start(difficulty, lag = true){
        this.active = true;
        this.setDifficulty(difficulty);
        this.groups = { player: null, ai: null };
        this.potted = new Set();
        this.isBreak = true;
        this.shotActive = false;
        this.shotEvents = null;
        this.ballInHand = null;
        this.aiDelay = 0;
        document.body.classList.add('match');
        this.updateHud();
        this.ui.log(`Match vs AI (${difficulty})`);
        if (lag) this.startLag();
        else this.startBreak('player');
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
        which rail: the foot cushion exactly once, a side rail never. */
    onRailContact(ball, rail){
        if (this.phase !== 'lag') return;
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

    /** Lag settled (or skipped): rack a fresh pyramid and hand `who` the break. */
    startBreak(who){
        this.phase = 'play';
        this.isBreak = true;
        this.shotActive = false;
        this.lag = null;
        this.game.rack();
        this.setTurn(who, true);
        if (who === 'player'){
            this.ui.log(this.gameState.timedBreak
                ? 'Your break — time the needle, up to 200% if you find the red'
                : 'Your break — the power bar opens up to 150% for it');
            // The break can be placed anywhere: offer the placement camera.
            this.ui.show('placeBallBtn');
            this.ui.log('Place your break with Place Ball (P), or just shoot from here');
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
    }

    /** Legal target balls for `who` right now: everything but the 8 while the
        table is open, then their own group, then the 8 once it's cleared. */
    targetsFor(who){
        if (this.phase === 'lag') return []; // nothing to aim at but the far rail
        const group = this.groups[who];
        let ids;
        if (!group){
            ids = [...SOLIDS, ...STRIPES];
        } else {
            ids = (group === 'solid' ? SOLIDS : STRIPES)
                .filter(id => !this.potted.has(id));
            if (!ids.length) ids = [8];
        }
        return this.game.balls.filter(b => ids.includes(b.id) && !b.fallen);
    }

    isOnEight(who){
        const group = this.groups[who];
        if (!group) return false;
        return (group === 'solid' ? SOLIDS : STRIPES)
            .every(id => this.potted.has(id));
    }

    /** Was `id` a legal first contact for the shooter? Open table: anything
        but the 8. On the 8: only the 8. Otherwise: their own group.
        `wasOnEight` is the shooter's status when the shot began. */
    legalFirstContact(who, id, wasOnEight){
        const group = this.groups[who];
        if (!group) return id !== 8;
        if (wasOnEight) return id === 8;
        return groupOf(id) === group;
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
            // Whether the 8 was the shooter's legal ball when the shot began —
            // potting the last group ball and the 8 together still loses.
            onEight: this.isOnEight(by),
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
        this.potted.add(id);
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
                    this.ai.chooseBallInHand(this.targetsFor('ai'));
                    this.ui.log('The AI places the cue ball');
                }
                this.ai.beginTurn(this.targetsFor('ai'), this.targetsFor('player'),
                                  !this.groups.ai);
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

        // The 8 ball ends the game whichever way it went down.
        if (ev.potted.includes(8)){
            if (!ev.onEight){
                this.endMatch(this.other(shooter),
                    `${this.name(shooter)} potted the 8 ball too early.`);
            } else if (ev.scratch){
                this.endMatch(this.other(shooter),
                    `${this.name(shooter)} sank the 8 ball but scratched with it.`);
            } else {
                this.endMatch(shooter,
                    `${this.name(shooter)} cleared up and sank the 8 ball.`);
            }
            return;
        }

        // Fouls: a scratch, a whiff, or the wrong ball first — the incoming
        // player gets the cue ball in hand, anywhere on the table.
        const first = this.game.cueball.firstContactId;
        let foul = null;
        if (ev.scratch) foul = 'cue ball potted';
        else if (first === null) foul = 'the cue ball hit nothing';
        else if (!this.legalFirstContact(shooter, first, ev.onEight))
            foul = `wrong ball first (the ${first})`;

        if (foul){
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${foul}`);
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

        if (wasBreak){
            // Pots off the break keep the turn but leave the table open.
            if (ev.potted.length){
                this.ui.log(shooter === 'player'
                    ? 'Balls off the break — shoot again, table still open'
                    : 'The AI potted off the break and stays at the table');
                this.setTurn(shooter, true);
            } else {
                this.setTurn(this.other(shooter));
            }
            return;
        }

        if (!this.groups.player){
            // Open table: the first ball potted claims that group.
            const first = ev.potted[0];
            if (first !== undefined){
                const g = groupOf(first);
                this.groups[shooter] = g;
                this.groups[this.other(shooter)] = g === 'solid' ? 'stripe' : 'solid';
                this.ui.log(`${this.name(shooter)} ${shooter === 'player' ? 'are' : 'is'} on ${g}s`);
                this.updateHud();
                this.setTurn(shooter, true);
            } else {
                this.setTurn(this.other(shooter));
            }
            return;
        }

        // WPA: an opponent's ball dropping off a legal hit is no foul and
        // stays down; only whether one of the shooter's OWN balls fell
        // decides who shoots next — the 8 was already judged above.
        const own = this.groups[shooter];
        const oppGroup = this.groups[this.other(shooter)];
        const gifted = ev.potted.find(id => groupOf(id) === oppGroup);
        if (gifted !== undefined){
            this.ui.log(shooter === 'player'
                ? `You sank the AI's ${gifted} ball — it stays down`
                : `The AI sank your ${gifted} ball for you`);
        }
        if (ev.potted.some(id => groupOf(id) === own)){
            this.ui.log(shooter === 'player'
                ? 'Nice — shoot again'
                : 'The AI stays at the table');
            this.setTurn(shooter, true);
        } else {
            this.setTurn(this.other(shooter));
        }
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
        this.renderPanel('p1Panel', this.groups.player);
        this.renderPanel('aiPanel', this.groups.ai);
    }

    renderPanel(panelId, group){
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
        const ids = [...(group === 'solid' ? SOLIDS : STRIPES), 8];
        for (const id of ids){
            const icon = document.createElement('span');
            icon.className = 'ballIcon'
                + (id > 8 ? ' stripe' : '')
                + (this.potted.has(id) ? ' potted' : '');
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
