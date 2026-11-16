import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_TIP } from '../physics/tuning.js';
import { squirtAngle } from '../physics/Cloth.js';
import { inD, snookerRack, ballName } from './SnookerSpec.js';
import { touchingBalls } from './SnookerRules.js';
import { firstOnPath, nomineeFor, firstImpact, ballsOn, offTableIds } from './SnookerStroke.js';

const other = who => who === 'player' ? 'ai' : 'player';
const cap = s => s[0].toUpperCase() + s.slice(1);

// When a touching ball is checked for movement: 10 substeps (about 21 ms)
// after the strike. A push sends it rolling at once (2 mm by then at the
// softest pace); checked later, a ball the stroke hit some other way could
// be taken for a push.
const PUSH_CHECK_STEPS = 10;
// A ball moved if it ended up more than 0.1 mm away (the rules' own test).
const MOVE_TOL = 1e-4;

/**
 * A snooker match against the AI (WPBSA rules, refereed by SnookerRules):
 * frames, best of 1, 3 or 5; the lag, after which the winner chooses who
 * breaks off (rule 3(a)); then the break-off alternates (rule 3(b)). It
 * collects what the referee needs from each stroke (every ball of the first
 * impact, the balls before and after, the nominated colour, how near a
 * snookered cue ball came to a ball on), applies the verdict in the
 * referee's order and asks whoever must choose after a foul. MatchManager
 * runs the turns, the AI and the settle timing, and hands snooker strokes
 * here.
 *
 * Words used (more in SnookerRules.js): nominate, to name the colour you
 * are playing at (here the colour aimed at); in hand, the cue ball placed
 * anywhere on or inside the D; foul and a miss, a foul for not hitting the
 * ball on when the striker could have, after which the balls may be put
 * back and the stroke played again.
 *
 * The hooks the AI (SnookerStrategy) uses: aiContext() for its turn
 * (`ctx.snooker` set), aiFoulChoice(v) after the player fouls, and
 * aiTurnStart() to claim or concede the frame before planning.
 */
class SnookerMatch {
    constructor(match, bestOf = 1){
        this.match = match;
        this.game = match.game;
        this.gs = match.gameState;
        this.ui = match.ui;
        this.rules = match.rules;
        this.hud = this.gs.snookerHud;
        this.bestOf = bestOf;
        this.frames = { player: 0, ai: 0 };
        this.frameNo = 0;
        this.shot = null;    // the stroke being played (see onShotFired)
        this.over = false;   // the frame is over and its banner is up
        // The referee's last verdict (for the coach, the AI and tests), and
        // whether that stroke was the break-off.
        this.lastVerdict = null;
        this.lastWasBreak = false;
        // The AI's nomination follows its plan once its thinking is done.
        match.ai.onPlanned = () => { if (match.snooker === this && !this.over) this.onAiPlanned(); };
    }

    /** Frames needed to win the match. */
    get need(){
        return Math.floor(this.bestOf / 2) + 1;
    }

    /** Clear up: the match is being left. */
    abort(){
        this.match.ai.onPlanned = null;
        this.game.stepWatch = null;
        this.shot = null;
        this.hud.hide();
    }

    /* ---------- Frames ---------- */

    /** The lag is settled, or skipped (`lagged` false: the player breaks
        off). The lag's winner chooses who breaks off (rule 3(a) leaves who
        goes first to a lot or any way the players agree, the winner
        choosing); the AI always takes the break-off. */
    afterLag(winner, lagged){
        if (!lagged){
            this.startFrame('player');
            return;
        }
        if (winner === 'ai'){
            this.ui.log('The AI chooses to break off');
            this.startFrame('ai');
            return;
        }
        this.gs.state = 'deciding';
        this.renderHud();
        this.hud.choose('You won the lag', ['You choose who breaks off.'], [
            { label: 'Break off', value: 'player' },
            { label: 'Let the AI break', value: 'ai' },
        ], who => {
            this.ui.log(who === 'player' ? 'You break off' : 'You let the AI break off');
            this.startFrame(who);
        });
    }

    /** A new frame: the reds racked, the colours on their spots, `breaker`
        to break off from in hand. */
    startFrame(breaker){
        const mm = this.match, gs = this.gs;
        this.over = false;
        this.frameNo++;
        this.hud.closeAsk();
        gs.coachPanel.hide();   // its advice was for the choice or the last frame
        gs.ui.hideMessage();
        mm.ai.cancel();
        mm.phase = 'play';
        mm.shotActive = false;
        this.shot = null;
        this.game.stepWatch = null;
        this.game.rack(snookerRack(Ball.RADIUS));
        gs.ballsOnTable = this.rules.ids.slice();
        this.rules.startFrame(breaker);
        mm.isBreak = true;
        mm.ballInHand = null;
        if (this.bestOf > 1){
            const f = this.frames;
            this.ui.log(`Frame ${this.frameNo} (best of ${this.bestOf}): frames you ${f.player}, the AI ${f.ai}`);
        }
        mm.setTurn(breaker, true);
        if (breaker === 'player'){
            this.ui.show('placeBallBtn');
            this.ui.log('Your break-off: the cue ball is in hand in the D. Move it with Place Ball (P), ' +
                        'or play from where it is. Hit a red first');
        } else {
            this.ui.log('The AI breaks off');
        }
    }

    /** The frame is over: `winner` takes it. The match banner when that wins
        the match, else the frame's with "Next frame". */
    endFrame(winner, detail){
        const mm = this.match, gs = this.gs;
        mm.ai.cancel();
        mm.shotActive = false;
        this.game.stepWatch = null;
        this.shot = null;
        this.hud.closeAsk();
        this.over = true;
        this.frames[winner]++;
        gs.state = 'matchover';
        const f = this.frames;
        const won = f[winner] >= this.need;
        const many = this.bestOf > 1;
        let title;
        if (won && many) title = winner === 'player' ? 'You win the match!' : 'The AI wins the match';
        else if (won) title = winner === 'player' ? 'You win!' : 'AI wins';
        else title = winner === 'player' ? 'Frame to you' : 'Frame to the AI';
        const hb = this.rules.highBreak;
        const frames = many ? ` Frames: you ${f.player}, the AI ${f.ai} (best of ${this.bestOf}).` : '';
        this.ui.log(many ? `${title}. Frames: you ${f.player}, the AI ${f.ai}` : title);
        this.renderHud();
        this.ui.showMessage(title, `${detail}${frames} Highest break: you ${hb.player}, the AI ${hb.ai}.`,
                            won ? ['rematchBtn', 'msgMenuBtn'] : ['nextFrameBtn', 'msgMenuBtn']);
    }

    /** "Next frame" on the frame banner: the other player breaks off. */
    nextFrame(){
        if (!this.over) return;
        this.startFrame(this.rules.nextBreaker());
    }

    /** May the player concede now? The rules allow it once someone needs
        snookers (Section 4 rule 2(b)); the button is offered only when the
        player is behind, so a mis-tap can't throw away a frame they lead
        (ahead with only the black left, they can claim it instead). */
    playerMayConcede(table = this.match.tableView()){
        return this.rules.mayConcede(table) && this.rules.scores.player < this.rules.scores.ai;
    }

    /** The player concedes (playerMayConcede); the AI accepts. */
    playerConcede(){
        if (!this.playerMayAct() || !this.playerMayConcede()) return;
        const end = this.rules.concede('player');
        this.ui.log('You concede the frame');
        this.endFrame(end.winner, `${end.detail} ${this.rules.scoreLine()}`);
    }

    /** The player claims the frame: only the black left and more than 7
        ahead (def. 1(b)). */
    playerClaim(){
        if (!this.playerMayAct()) return;
        const end = this.rules.claim('player');
        if (!end) return;
        this.ui.log('You claim the frame');
        this.endFrame(end.winner, end.detail);
    }

    /** The player is at the table with the balls at rest. */
    playerMayAct(){
        const mm = this.match;
        return !this.over && mm.phase === 'play' && mm.turn === 'player' && !mm.shotActive
            && this.gs.state === 'playing';
    }

    /* ---------- Nominating ---------- */

    /** What `who` nominates by playing at ball `id` (Ben's rule: the colour
        aimed at is the one nominated; SnookerStroke.nomineeFor). */
    nominee(id, who){
        return nomineeFor(id, this.rules.ballOn(who, this.match.tableView()));
    }

    /** The player's: the ball the cue ball's path meets first along the aim
        (as the guide line shows it, side spin's squirt included), so a thin
        cut nominates the ball it cuts; with nothing on the path, the legal
        ball nearest the aim. */
    playerNominee(){
        const game = this.game, cue = game.cueball;
        if (!cue.onTable) return null;
        const a = game.aimAngle();
        let dx = -Math.sin(a), dz = -Math.cos(a);
        if (cue.spin.x){
            const al = squirtAngle(cue.spin.x * MAX_TIP), c = Math.cos(al), s = Math.sin(al);
            [dx, dz] = [dx * c + dz * s, dz * c - dx * s];
        }
        const p = cue.mesh.position;
        const balls = game.balls.filter(b => b !== cue && b.onTable && !b.fallen)
            .map(b => ({ id: b.id, x: b.mesh.position.x, z: b.mesh.position.z }));
        const hit = firstOnPath({ x: p.x, z: p.z }, { x: dx, z: dz }, balls, Ball.RADIUS);
        const id = hit ? hit.id : (this.gs.aim.aimedBall() || {}).id;
        return this.nominee(id, 'player');
    }

    /** The AI's: the ball its plan goes for. */
    aiNominee(){
        const plan = this.match.ai.plan;
        if (!plan) return null;
        const ball = plan.escapeBall || (plan.shot && plan.shot.ball) || plan.ball;
        return ball ? this.nominee(ball.id, 'ai') : null;
    }

    /** The AI has planned its stroke: show what it nominates. */
    onAiPlanned(){
        this.rules.nominate(this.aiNominee());
        this.renderHud();
    }

    /** Every frame: the player's nomination follows their aim. */
    update(){
        const mm = this.match;
        if (this.over || mm.phase !== 'play' || mm.shotActive || mm.turn !== 'player') return;
        if (this.gs.state !== 'playing') return;
        const id = this.playerNominee();
        if (id !== this.rules.nominated){
            this.rules.nominate(id);
            this.renderHud();
        }
    }

    /* ---------- The stroke ---------- */

    /** The stroke has just been played (`by` struck the cue ball, nothing has
        moved yet): how the table stands, for the referee, and start the
        watch on the cue ball's path. */
    onShotFired(by){
        const mm = this.match, game = this.game, rules = this.rules;
        const table = mm.tableView();
        const positions = game.positions();
        const nominated = by === 'player' ? this.playerNominee() : this.aiNominee();
        rules.nominate(nominated);
        const snapshot = rules.beforeShot(by, table, positions);
        const plan = by === 'ai' ? mm.ai.plan : null;
        const onIds = ballsOn(snapshot, nominated);
        this.shot = {
            // What MatchManager's pocket and cushion hooks fill in.
            potted: [], scratch: false, railAfter: false, railBalls: new Set(),
            snapshot, positions, nominated,
            touching: new Set(snapshot.touching),
            onBalls: game.balls.filter(b => onIds.includes(b.id) && b.onTable && !b.fallen),
            closest: Infinity,    // nearest the cue ball came to a ball on before hitting anything
            contactMade: false,
            early: null,          // the touching balls' positions just after the strike
            // The AI played its escape search's line, or a full search found
            // no way to the ball on at all.
            goodAttempt: !!(plan && plan.escapeBall),
            impossible: !!(plan && plan.noEscape),
        };
        mm.shotEvents = this.shot;
        game.stepWatch = () => this.watchStep();
        if (by === 'player') this.ui.hide('placeBallBtn');
        mm.ballInHand = null;
        mm.shotActive = true;
        mm.settleDelay = 0.6; // let the struck balls wake before settle checks
        this.renderHud();
    }

    /** After every physics substep of the stroke: the touching balls'
        positions just after the strike, and, until the cue ball first
        meets a ball, how near it comes to a ball on. */
    watchStep(){
        const s = this.shot;
        if (!s) return;
        const game = this.game, cue = game.cueball;
        if (!s.early && game.world.stepnumber - cue.strikeStep >= PUSH_CHECK_STEPS){
            s.early = {};
            for (const b of game.balls){
                if (s.touching.has(b.id) && b.onTable && !b.fallen){
                    s.early[b.id] = { x: b.rigidBody.position.x, z: b.rigidBody.position.z };
                }
            }
        }
        if (s.contactMade || !cue.onTable) return;
        if (cue.touched.some(c => c.id > 0 && !s.touching.has(c.id))){
            s.contactMade = true;
            return;
        }
        const p = cue.rigidBody.position, D = 2 * Ball.RADIUS;
        for (const b of s.onBalls){
            if (b.fallen) continue;
            const q = b.rigidBody.position;
            const gap = Math.hypot(q.x - p.x, q.z - p.z) - D;
            if (gap < s.closest) s.closest = gap;
        }
    }

    /** Every ball of the cue ball's first impact, the touching balls the
        stroke pushed, and those it left and came back to hit
        (SnookerStroke.firstImpact on the cue ball's contact log). Whether a
        touching ball moved is read just after the strike (watchStep). */
    firstImpact(s, after){
        const early = s.early || after;
        const moved = id => {
            const a = s.positions[id], b = early[id];
            return !b || Math.hypot(a.x - b.x, a.z - b.z) > MOVE_TOL;
        };
        return firstImpact(this.game.cueball.touched, s.touching, moved);
    }

    /** Balls the stroke forced off the table (rule 11(b)(x)): still in play
        but more than a ball's width outside the cushions. Our balls never
        leave the bed (the strike and the bounces keep them on it), so this
        is a safety net. They come off the table. */
    forcedOff(){
        const out = offTableIds(this.game.positions(), Table.LENGTH, Table.WIDTH, Ball.RADIUS);
        for (const id of out) this.game.balls.find(b => b.id === id).removeFromTable();
        if (out.length) this.gs.ballsOnTable = this.gs.ballsOnTable.filter(id => !out.includes(id));
        return out;
    }

    /** Every ball has stopped: the referee's verdict, then act on it. */
    resolve(){
        const mm = this.match, game = this.game, s = this.shot;
        game.stepWatch = null;
        this.shot = null;
        mm.shotActive = false;
        const shooter = s.snapshot.striker;
        const wasBreak = mm.isBreak;
        mm.isBreak = false;
        this.lastWasBreak = wasBreak;
        const offTable = this.forcedOff();
        const after = game.positions();
        const { firstContacts, pushed, rehit } = this.firstImpact(s, after);
        const v = this.rules.judge({
            shooter,
            potted: s.potted,
            scratch: s.scratch,
            firstContact: firstContacts.length ? firstContacts[0] : null,
            firstContacts,
            table: mm.tableView(),
            wasBreak,
            snapshot: s.snapshot,
            positions: after,
            nominated: s.nominated,
            touching: [...s.touching],
            touchingMoved: pushed,
            touchingHit: rehit,
            offTable,
            jumped: false,     // the cue ball never leaves the cloth in this game
            impossible: s.impossible,
            // Snookered and missed: a fair try if it came within a ball's
            // width of a ball on (rule 14(a) leaves it to the referee).
            goodAttempt: s.goodAttempt || s.closest <= 2 * Ball.RADIUS,
            // The rulebook's lot for a re-spotted black (rule 4(b)): a coin
            // toss, not physics.
            lot: Math.random() < 0.5 ? 'player' : 'ai',
        });
        this.lastVerdict = v;
        this.apply(v, shooter);
    }

    /** Act on verdict `v` in the referee's order: the colours back on
        their spots, the end of the frame, a re-spotted black, a foul (and
        the choice after it), then who plays on. */
    apply(v, shooter){
        const mm = this.match;
        this.gs.respotAt(v.respotAt);
        if (v.foul) this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'}: ${v.foul}`);
        for (const line of v.log) this.ui.log(line);

        if (v.end){
            this.endFrame(v.end.winner === 'shooter' ? shooter : other(shooter), v.end.detail);
            return;
        }
        if (v.reSpottedBlack){
            const first = v.reSpottedBlack.first;
            this.giveInHand(first);
            mm.setTurn(first, first === shooter);
            return;
        }
        if (v.foul){
            if (v.chooser === 'player') this.askAfterFoul(v);
            else this.afterFoul(this.aiFoulChoice(v));
            return;
        }
        mm.ballInHand = null;
        mm.setTurn(v.next, v.next === shooter);
        this.touchingNote(v.next, v.touching);
    }

    /** The AI's answer to the player's foul, by its level
        (SnookerStrategy.foulChoice): play on (a free ball included), make
        the player play again, or put the balls back after a miss. */
    aiFoulChoice(v){
        const choice = this.match.ai.strategy.snooker.foulChoice(v, this, 'ai');
        return v.options.includes(choice) ? choice : 'play';
    }

    /** The player chooses after the AI's foul. The table stays in view. */
    askAfterFoul(v){
        const lines = [`${cap(v.foul)}: ${v.penalty} points to you.`];
        if (v.miss){
            lines.push(v.missCount > 1 ? `Foul and a miss, ${v.missCount} in a row.`
                                       : 'Foul and a miss: the AI could have hit the ball on.');
        }
        if (v.freeBall){
            lines.push('It leaves you snookered, so if you play on you have a free ball: any ball counts as ' +
                       'the ball on. Aim at the one you want and it is nominated.');
        }
        if (v.warning) lines.push('Put them back now and the AI is warned: one more miss from there loses it the frame.');
        if (v.inHand) lines.push('The cue ball is in hand in the D for whoever plays next.');
        const words = { play: 'Play on', playAgain: 'Make the AI play again',
                        replace: 'Put the balls back and make the AI play again' };
        const order = ['play', 'playAgain', 'replace'].filter(o => v.options.includes(o));
        this.gs.state = 'deciding';
        this.renderHud();
        this.hud.choose('Foul by the AI', lines, order.map(o => ({ label: words[o], value: o })),
                        choice => this.afterFoul(choice));
    }

    /** The answer to a foul: whoever plays next, the balls put back if
        asked, the cue ball in hand in the D if it went in. */
    afterFoul(choice){
        const mm = this.match, game = this.game;
        this.gs.coachPanel.hide();  // its advice was for the choice, now made
        const r = this.rules.afterFoul(choice, mm.tableView());
        for (const line of r.log) this.ui.log(line);
        if (r.replace){
            game.placeBalls(r.replace);
            this.gs.ballsOnTable = game.balls.filter(b => b.id > 0 && b.onTable).map(b => b.id);
            this.ui.log('Every ball is back where it was before the stroke');
            // A missed break-off is played again as the break-off.
            mm.isBreak = !!this.lastWasBreak;
        }
        if (r.inHand) this.giveInHand(r.striker);
        else mm.ballInHand = null;
        mm.setTurn(r.striker, true);
        if (r.freeBall && r.striker === 'player') this.ui.log('Free ball: aim at any ball to nominate it as the ball on');
        if (!r.inHand) this.touchingNote(r.striker);
    }

    /** `who` has the cue ball in hand: in the D (its start spot, or the
        nearest free one), unless it is already there. */
    giveInHand(who){
        const cue = this.game.cueball, p = cue.rigidBody.position;
        if (!cue.onTable || cue.fallen || !inD(p.x, p.z, 1e-6)) this.game.cueInD();
        this.match.ballInHand = who;
        if (who === 'player'){
            this.ui.show('placeBallBtn');
            this.ui.log('Cue ball in hand: move it anywhere in the D with Place Ball (P), or play from where it is');
        }
    }

    /** TOUCHING BALL (rule 8): the cue ball rests against a ball on (or that
        could be on). `ids` from the verdict, else worked out. */
    touchingNote(who, ids = null){
        if (ids === null){
            const on = new Set(this.rules.targets(who, this.match.tableView()));
            ids = touchingBalls(this.game.positions()).filter(id => on.has(id));
        }
        if (!ids.length) return;
        const names = ids.map(ballName).filter((n, i, a) => a.indexOf(n) === i).join(' and the ');
        this.ui.log(`Touching ball: the cue ball rests against the ${names}. ` +
                    `${who === 'player' ? 'Play' : 'The AI must play'} away from it without moving it`);
    }

    /* ---------- The AI ---------- */

    /** Before the AI plans: it claims the frame or concedes it when its
        level would (SnookerStrategy.turnStart). False when that ended the
        frame. */
    aiTurnStart(){
        const rules = this.rules, table = this.match.tableView();
        const act = this.match.ai.strategy.snooker.turnStart(rules, table, 'ai');
        if (act === 'claim'){
            const end = rules.claim('ai');
            this.ui.log('The AI claims the frame');
            this.endFrame(end.winner, end.detail);
            return false;
        }
        if (act === 'concede' && rules.mayConcede(table)){
            const end = rules.concede('ai');
            this.ui.log('The AI concedes the frame');
            this.endFrame(end.winner, `${end.detail} ${rules.scoreLine()}`);
            return false;
        }
        return true;
    }

    /** What the AI plans from (SnookerStrategy.plan): the balls on less any
        the cue ball rests against (they must not move), and `snooker`:
        { breakOff, awayFrom (when every ball on touches the cue ball),
        missed (misses in a row it is replaying), who (its seat) }. */
    aiContext(){
        const mm = this.match;
        const all = mm.targetsFor('ai');
        const touching = new Set(touchingBalls(this.game.positions()));
        const free = all.filter(b => !touching.has(b.id));
        return {
            targets: free.length ? free : all,
            opponents: mm.targetsFor('player'),
            tableOpen: false,
            nextFor: ball => mm.nextFor('ai', ball),
            rules: this.rules,
            snooker: { breakOff: mm.isBreak, awayFrom: free.length ? null : (all[0] || null),
                       missed: this.missesBy('ai'), who: 'ai' },
        };
    }

    /** How many fouls and misses in a row `who` is replaying from the same
        position (0 when not replaying one). */
    missesBy(who){
        const seq = this.rules.missSeq;
        return seq && seq.offender === who && this.rules.fromOriginal ? seq.count : 0;
    }

    /* ---------- The scoreboard ---------- */

    renderHud(){
        const mm = this.match, rules = this.rules;
        const table = mm.tableView();
        const lag = mm.phase === 'lag';
        // Nobody is at the table while a choice waits or the frame is over.
        const striker = lag || this.over || this.gs.state === 'deciding' ? null : mm.turn;
        const h = rules.hud(striker || 'player', table);
        const myTurn = striker === 'player' && this.gs.state === 'playing' && !mm.shotActive;
        this.hud.showMatch({
            scores: rules.scores, frames: this.frames, bestOf: this.bestOf, striker, lag,
            break: h.break, ballOn: h.ballOn, nominated: h.nominated, freeBall: h.freeBall,
            pointsLeft: h.pointsLeft,
            snookers: { player: rules.snookersRequired('player', table), ai: rules.snookersRequired('ai', table) },
            missWarning: h.missWarning, reSpottedBlack: h.reSpottedBlack,
            claim: myTurn && rules.mayClaim('player'),
            concede: myTurn && this.playerMayConcede(table),
        });
    }
}

export { SnookerMatch };
