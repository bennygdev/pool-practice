/**
 * The rules of each game, as plain objects that free practice and the match
 * manager ask four questions of: how to rack, what is legal to hit, what a
 * finished shot means, and what to show on the HUD.
 *
 * Pure JavaScript — no THREE, cannon or DOM — so it runs under `node --test`.
 * Anything that looks at the table takes a "table view": an array of
 * { id, onTable } for the object balls, built with tableView(game.balls).
 */

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

const groupOf = id => id === 8 ? 'eight' : (id < 8 ? 'solid' : 'stripe');
const other = who => who === 'player' ? 'ai' : 'player';
const nameOf = who => who === 'player' ? 'You' : 'The AI';

function shuffle(a){
    for (let i = a.length - 1; i > 0; i--){
        const j = (Math.random() * (i + 1)) | 0;
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/** The plain { id, onTable } list the rules read. Object balls only: the cue
    ball (0) and the AI's lag ball (-1) belong to no rack. */
export function tableView(balls){
    return balls.filter(b => b.id > 0).map(b => ({ id: b.id, onTable: !!b.onTable }));
}

function onTableIds(ids, table){
    return ids.filter(id => table.some(b => b.id === id && b.onTable));
}

function withoutBall(table, id){
    return table.map(b => b.id === id ? { id: b.id, onTable: false } : b);
}

/** Smallest id from `ids` still on the table, or null when none is. */
export function lowestOnTable(ids, table){
    const on = onTableIds(ids, table);
    return on.length ? Math.min(...on) : null;
}

/** Centre-to-centre spacing of a tight rack. Neighbours are a tenth of a
    millimetre apart — 1/570th of a ball, i.e. frozen. The 4 mm gaps a loose
    rack left swallowed the break instead of passing it along the row.

    Not literally zero, and that is deliberate: with the balls exactly tangent
    the solver sees every contact in the same step and resolves the rack as
    one rigid lump, which spreads the balls just as wide but pots almost
    nothing (measured over the same 16 racks at a 150% break: 0.06 balls
    potted per break at 0 mm vs 0.50 at 0.1 mm). A hair of clearance makes
    the blow cascade ball to ball, which is what a real break does. */
export function rackSpacing(radius){
    const S = 2 * radius + 0.0001;
    return { S, ROW: S * Math.sqrt(3) / 2 };
}

/** Rack spots back from the foot spot. `rows` is how many balls each row
    holds, apex first; spots come out in that order, each row from -z to +z.
    The apex sits on the foot spot, mirroring the cue ball's head spot, and
    the rows run back toward the foot cushion. */
export function rackRows(rows, radius, footX){
    const { S, ROW } = rackSpacing(radius);
    const spots = [];
    rows.forEach((n, row) => {
        for (let i = 0; i < n; i++){
            spots.push({ x: footX + row * ROW, z: (i - (n - 1) / 2) * S });
        }
    });
    return spots;
}

/** An empty verdict. `foul` is a reason or null; `end` is null or
    { winner: 'shooter' | 'opponent', detail }; `respot` lists ids to put
    back on the foot spot; `log` is already worded for the game log. */
function verdict(){
    return { foul: null, end: null, keepTurn: false, respot: [], log: [] };
}

/**
 * 9-ball (WPA, minus push-out and the three-foul rule). The lowest ball on
 * the table must be struck first; anything that drops after a legal contact
 * counts, and a legal 9 wins the rack, on the break included.
 */
export class NineBallRules {
    constructor(){
        this.id = '9ball';
        this.name = '9-ball';
        this.ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
        this.breakInKitchen = true;
        this.requiresRailAfterContact = true;
    }

    reset(){}

    /** The diamond: 1 at the apex on the foot spot, 9 in the middle of the
        third row, 2-8 wherever they fall. Slot order is apex first, then each
        row left to right, so slot 4 is the middle of the row of three. */
    layout(radius, footX){
        const spots = rackRows([1, 2, 3, 2, 1], radius, footX);
        const ids = new Array(9);
        ids[0] = 1;
        ids[4] = 9;
        const rest = shuffle([2, 3, 4, 5, 6, 7, 8]);
        for (let i = 0; i < 9; i++) if (ids[i] === undefined) ids[i] = rest.pop();
        return { spots, ids };
    }

    lowest(table){
        return lowestOnTable(this.ids, table);
    }

    /** The only legal ball is the lowest still up. */
    targets(who, table){
        const l = this.lowest(table);
        return l === null ? [] : [l];
    }

    /** After potId drops on a legal shot: the next lowest. Nothing after the
        9 — the rack is over. */
    nextTargets(who, table, potId){
        if (potId === 9) return [];
        return this.targets(who, withoutBall(table, potId));
    }

    practiceTargets(table){ return this.targets('player', table); }
    practiceNextTargets(table, potId){ return this.nextTargets('player', table, potId); }

    /** Only the actual break is a cluster break; a barely-touched rack after
        a foul still has to be played on the 1. */
    tableOpen(who, isBreak){ return isBreak; }

    beforeShot(who, table){
        return { lowest: this.lowest(table) };
    }

    judge({ shooter, potted, scratch, firstContact, railAfter, breakRailBalls, wasBreak, snapshot }){
        const v = verdict();
        const rails = breakRailBalls ? breakRailBalls.size : 0;

        if (scratch) v.foul = 'cue ball potted';
        else if (firstContact === null) v.foul = 'the cue ball hit nothing';
        else if (firstContact !== snapshot.lowest)
            v.foul = `wrong ball first (the ${firstContact}, the ${snapshot.lowest} was on)`;
        else if (wasBreak && !potted.length && rails < 4)
            v.foul = 'fewer than four balls to a cushion on the break';
        else if (!potted.length && !railAfter)
            v.foul = 'no ball reached a cushion after contact';

        if (v.foul){
            // Other balls that fell stay down; only the 9 comes back.
            if (potted.includes(9)){
                v.respot.push(9);
                v.log.push('The 9 ball goes back on the foot spot');
            }
            return v;
        }

        if (potted.includes(9)){
            v.end = { winner: 'shooter',
                      detail: `${nameOf(shooter)} potted the 9 ball${wasBreak ? ' on the break' : ''}.` };
            return v;
        }

        v.keepTurn = potted.length > 0;
        if (v.keepTurn){
            v.log.push(shooter === 'player' ? 'Nice — shoot again' : 'The AI stays at the table');
        }
        return v;
    }

    hud(who, table){
        return { next: this.lowest(table),
                 potted: this.ids.filter(id => !onTableIds([id], table).length) };
    }
}

/**
 * 8-ball as the match manager has always played it: the table is open after
 * the break, the first pot claims a group, an opponent's ball dropping off a
 * legal hit stays down, and the 8 ends the game whichever way it goes.
 */
export class EightBallRules {
    constructor(){
        this.id = '8ball';
        this.name = '8-ball';
        this.ids = [...SOLIDS, 8, ...STRIPES];
        this.breakInKitchen = false;
        this.requiresRailAfterContact = false;
        this.reset();
    }

    reset(){
        this.groups = { player: null, ai: null };
    }

    /** A legal WPA rack: the 8 in the middle of the third row, a solid and a
        stripe in the two back corners, the other twelve genuinely random, as
        the rules require ("placed at random"). Pros do not rack the same
        pyramid twice; only the constraints repeat. Slots are apex first, so
        the row of three is slots 3-5 and the back row is 10-14. */
    layout(radius, footX){
        const spots = rackRows([1, 2, 3, 4, 5], radius, footX);
        const solids = shuffle([...SOLIDS]);
        const stripes = shuffle([...STRIPES]);
        const ids = new Array(15);
        ids[4] = 8;                              // middle of the third row
        const solidLeft = Math.random() < 0.5;   // which corner each group takes
        ids[10] = solidLeft ? solids.pop() : stripes.pop();
        ids[14] = solidLeft ? stripes.pop() : solids.pop();
        const rest = shuffle([...solids, ...stripes]);
        for (let i = 0; i < 15; i++) if (ids[i] === undefined) ids[i] = rest.pop();
        return { spots, ids };
    }

    groupIds(group){
        return group === 'solid' ? SOLIDS : STRIPES;
    }

    /** Everything but the 8 while the table is open, then the group, then
        the 8 once the group is down. */
    targets(who, table){
        const group = this.groups[who];
        if (!group) return onTableIds([...SOLIDS, ...STRIPES], table);
        const ids = onTableIds(this.groupIds(group), table);
        return ids.length ? ids : onTableIds([8], table);
    }

    nextTargets(who, table, potId){
        if (potId === 8) return [];
        return this.targets(who, withoutBall(table, potId));
    }

    /** A practice run-out has no groups: every ball is fair game, the 8 too. */
    practiceTargets(table){ return onTableIds(this.ids, table); }
    practiceNextTargets(table, potId){ return onTableIds(this.ids, withoutBall(table, potId)); }

    /** The AI may smash a cluster while it has no group yet. */
    tableOpen(who, isBreak){ return !this.groups[who]; }

    isOnEight(who, table){
        const group = this.groups[who];
        return !!group && onTableIds(this.groupIds(group), table).length === 0;
    }

    beforeShot(who, table){
        return { onEight: this.isOnEight(who, table) };
    }

    /** Was `id` a legal first contact? Open table: anything but the 8. On
        the 8: only the 8. Otherwise the shooter's own group. `onEight` is
        the shooter's status when the shot began. */
    legalFirstContact(who, id, onEight){
        const group = this.groups[who];
        if (!group) return id !== 8;
        if (onEight) return id === 8;
        return groupOf(id) === group;
    }

    judge({ shooter, potted, scratch, firstContact, wasBreak, snapshot }){
        const v = verdict();
        const you = shooter === 'player';
        const name = nameOf(shooter);
        const opp = other(shooter);

        // The 8 ball ends the game whichever way it went down.
        if (potted.includes(8)){
            if (!snapshot.onEight){
                v.end = { winner: 'opponent', detail: `${name} potted the 8 ball too early.` };
            } else if (scratch){
                v.end = { winner: 'opponent', detail: `${name} sank the 8 ball but scratched with it.` };
            } else {
                v.end = { winner: 'shooter', detail: `${name} cleared up and sank the 8 ball.` };
            }
            return v;
        }

        // Fouls: a scratch, a whiff, or the wrong ball first.
        if (scratch) v.foul = 'cue ball potted';
        else if (firstContact === null) v.foul = 'the cue ball hit nothing';
        else if (!this.legalFirstContact(shooter, firstContact, snapshot.onEight))
            v.foul = `wrong ball first (the ${firstContact})`;
        if (v.foul) return v;

        if (wasBreak){
            // Pots off the break keep the turn but leave the table open.
            if (potted.length){
                v.keepTurn = true;
                v.log.push(you ? 'Balls off the break — shoot again, table still open'
                               : 'The AI potted off the break and stays at the table');
            }
            return v;
        }

        if (!this.groups.player){
            // Open table: the first ball potted claims that group.
            const first = potted[0];
            if (first !== undefined){
                const g = groupOf(first);
                this.groups[shooter] = g;
                this.groups[opp] = g === 'solid' ? 'stripe' : 'solid';
                v.log.push(`${name} ${you ? 'are' : 'is'} on ${g}s`);
                v.keepTurn = true;
            }
            return v;
        }

        // WPA: an opponent's ball dropping off a legal hit is no foul and
        // stays down; only whether one of the shooter's OWN balls fell
        // decides who shoots next — the 8 was already judged above.
        const own = this.groups[shooter];
        const oppGroup = this.groups[opp];
        const gifted = potted.find(id => groupOf(id) === oppGroup);
        if (gifted !== undefined){
            v.log.push(you ? `You sank the AI's ${gifted} ball — it stays down`
                           : `The AI sank your ${gifted} ball for you`);
        }
        if (potted.some(id => groupOf(id) === own)){
            v.keepTurn = true;
            v.log.push(you ? 'Nice — shoot again' : 'The AI stays at the table');
        }
        return v;
    }

    hud(who, table){
        return { group: this.groups[who],
                 potted: this.ids.filter(id => !onTableIds([id], table).length) };
    }
}
