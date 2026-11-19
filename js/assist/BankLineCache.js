/**
 * Bank lines (BankShots.bankLine) worked out ahead for one table, a few
 * balls a frame, while the AI steps up to it. A bank line is the object
 * ball's path off a cushion into a pocket. It never depends on where the
 * cue ball is (its clear-path checks pass over the cue ball), so the AI can
 * work every line out before it knows where it will put the cue ball, and
 * its plan then reads them instead of working them out again: on a racked
 * table, where hardly any ball has a straight pot, that is most of the
 * plan's work.
 *
 * The lines are only handed out while every ball but the cue ball is
 * exactly where it was when the cache was made, and still in play or not
 * as it was (linesFor), so a line read from here is always the one
 * bankLine would give. AimAssist reads them while the AI sets the cache as
 * its `bankCache`.
 */
class BankLineCache {
    constructor(assist){
        const game = assist.game;
        this.assist = assist;
        this.mode = game.mode;
        this.cue = game.cueball;
        this.balls = game.balls.slice();
        this.table = this.snapshot();
        this.lines = new Map();
        // The balls whose lines are worked out ahead, and how far along.
        this.todo = this.balls.filter(b => b !== this.cue && !b.fallen && b.onTable);
        this.next = 0;
    }

    /** Every ball but the cue ball: in play or not, and where. */
    snapshot(){
        const out = [];
        for (const b of this.balls){
            if (b !== this.cue) out.push(b.fallen ? 1 : 0, b.mesh.position.x, b.mesh.position.z);
        }
        return out;
    }

    /** The lines (a Map AimAssist.bankLineFor reads and fills) while the
        table is still the one this cache was made for, else null. */
    linesFor(){
        const game = this.assist.game;
        if (game.mode !== this.mode || game.cueball !== this.cue || game.balls.length !== this.balls.length) return null;
        const t = this.table;
        let i = 0;
        for (let k = 0; k < this.balls.length; k++){
            const b = this.balls[k];
            if (game.balls[k] !== b) return null;
            if (b === this.cue) continue;
            const p = b.mesh.position;
            if (t[i] !== (b.fallen ? 1 : 0) || !Object.is(t[i + 1], p.x) || !Object.is(t[i + 2], p.z)) return null;
            i += 3;
        }
        return this.lines;
    }

    /** Every line worked out (or the table has moved on, so there is
        nothing more to gain). */
    get done(){
        return this.next >= this.todo.length;
    }

    /** Work out the lines of the next balls, each one's into every pocket
        off every cushion, for about `budget` ms; true while there are
        more. */
    step(budget){
        const lines = this.linesFor();
        if (!lines) this.next = this.todo.length;
        const assist = this.assist;
        const t0 = performance.now();
        while (!this.done){
            const ball = this.todo[this.next++];
            for (let pi = 0; pi < assist.pockets.length; pi++){
                for (let ci = 0; ci < assist.cushions.length; ci++) assist.bankLineFor(ball, pi, ci, lines);
            }
            if (performance.now() - t0 >= budget) break;
        }
        return !this.done;
    }
}

export { BankLineCache };
