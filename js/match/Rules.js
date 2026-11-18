/**
 * Game rules as plain objects: how to rack, what is legal to hit, what a
 * finished shot means and what the HUD shows. No THREE, cannon or DOM, so it
 * runs under `node --test`. Tables are passed as { id, onTable } lists built
 * with tableView(game.balls).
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

/** The { id, onTable } list the rules read. Object balls only: the cue ball
    (0) and the AI's lag ball (-1) are left out. */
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

/** Spacing of a frozen rack: neighbours 0.01 mm apart, a template-tight
    rack. The springy contacts (Cluster.js) carry the push through the pack;
    a 0.1 mm gap, a fifth of how far the balls squash at break speed, sent
    most of it to the two back corner balls and the break came up dry. */
export function rackSpacing(radius){
    const S = 2 * radius + 0.00001;
    return { S, ROW: S * Math.sqrt(3) / 2 };
}

/** Rack spots from the foot spot back toward the foot cushion. `rows` is the
    number of balls per row, apex first; each row runs from -z to +z. */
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

/** Rack spots as a random rack has them: each ball a few microns off its
    spot in a random direction, under half the gap rackSpacing leaves, so
    neighbours never overlap. The break magnifies it: no two spreads come
    out alike, while the pack plays as tight as the perfect rack. */
export function looseSpots(spots, radius){
    const { S } = rackSpacing(radius);
    const most = 0.4 * (S - 2 * radius);
    return spots.map(({ x, z }) => {
        const a = 2 * Math.PI * Math.random(), r = most * Math.sqrt(Math.random());
        return { x: x + r * Math.cos(a), z: z + r * Math.sin(a) };
    });
}

// How finely nearestFreeSpot searches: rings this far apart round the spot,
// with points this far apart on each ring, so the ball lands within 2 mm of
// the nearest free point.
const FREE_STEP = 0.002;

/** The nearest spot to `at` ({ x, z }) where a ball of `radius` is clear
    of every ball in `others` ([{ x, z }]) by 2 mm, with its centre on the
    bed (|x| <= xMax, |z| <= zMax): `at` itself when nothing is in the way,
    else the first clear point on rings round it, each ring tried from the
    head rail side (-x) round. Null when no point is clear. */
export function nearestFreeSpot(at, others, radius, xMax, zMax){
    const gap = 2 * radius + 0.002;
    const clear = (x, z) => Math.abs(x) <= xMax && Math.abs(z) <= zMax &&
        others.every(o => Math.hypot(o.x - x, o.z - z) >= gap);
    if (clear(at.x, at.z)) return { x: at.x, z: at.z };
    const reach = Math.hypot(xMax + Math.abs(at.x), zMax + Math.abs(at.z));
    for (let r = FREE_STEP; r <= reach; r += FREE_STEP){
        const n = Math.ceil(2 * Math.PI * r / FREE_STEP);
        for (let k = 0; k < n; k++){
            const a = Math.PI + 2 * Math.PI * k / n;
            const x = at.x + r * Math.cos(a), z = at.z + r * Math.sin(a);
            if (clear(x, z)) return { x, z };
        }
    }
    return null;
}

// An 8-ball rack's rows, apex first. Slots run apex first, then each row
// from -z to +z: the 8 sits in slot 4 (middle of the row of three), the back
// corners are slots 10 and 14.
const EIGHT_ROWS = [1, 2, 3, 4, 5];
const EIGHT_SLOT = 4, BACK_CORNERS = [10, 14];

let separatedPatterns = null;

/** The 8-ball rack patterns that keep solids and stripes furthest apart, as
    Heyball's rules ask ("other solid and stripe balls should be separated as
    far as possible"): of every legal split, those with the fewest touching
    pairs from the same group, then the fewest side by side in a row. Sixteen
    tie: every row alternates, and the back row breaks once, since its
    corners must differ. Each is a list of 'solid' | 'stripe' | 'eight' by
    slot. Worked out once. */
function mostSeparated(){
    if (separatedPatterns) return separatedPatterns;
    const slots = [];
    EIGHT_ROWS.forEach((n, row) => { for (let i = 0; i < n; i++) slots.push([row, i]); });
    const slotAt = (row, i) => slots.findIndex(([r, k]) => r === row && k === i);
    // Each touching pair once: the neighbour to the right, and the two behind.
    const touching = [];
    slots.forEach(([row, i], a) => {
        for (const [r, k] of [[row, i + 1], [row + 1, i], [row + 1, i + 1]]){
            const b = slotAt(r, k);
            if (b >= 0 && a !== EIGHT_SLOT && b !== EIGHT_SLOT) touching.push({ a, b, sameRow: r === row });
        }
    });
    const open = slots.map((_, k) => k).filter(k => k !== EIGHT_SLOT);
    let best = null, found = [];
    for (let mask = 0; mask < 1 << open.length; mask++){
        const pattern = slots.map(() => 'stripe');
        pattern[EIGHT_SLOT] = 'eight';
        let solids = 0;
        open.forEach((k, bit) => { if (mask & (1 << bit)){ pattern[k] = 'solid'; solids++; } });
        if (solids !== SOLIDS.length) continue;
        if (pattern[BACK_CORNERS[0]] === pattern[BACK_CORNERS[1]]) continue;
        let same = 0, sameInRow = 0;
        for (const { a, b, sameRow } of touching){
            if (pattern[a] !== pattern[b]) continue;
            same++;
            if (sameRow) sameInRow++;
        }
        const score = same * 100 + sameInRow;
        if (best === null || score < best){ best = score; found = [pattern]; }
        else if (score === best) found.push(pattern);
    }
    separatedPatterns = found;
    return found;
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

    /** After potId drops on a legal shot: the next lowest, nothing after the 9. */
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
 * 8-ball: open table after the break, the first pot claims a group, an
 * opponent's ball potted off a legal hit stays down, and the 8 ends the game
 * either way.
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
        stripe in the back corners, the rest random. Slots are apex first, so
        the row of three is 3-5 and the back row 10-14. A Heyball rack also
        keeps solids and stripes as far apart as they go (mostSeparated), one
        of those patterns at random with the numbers shuffled. */
    layout(radius, footX, heyball = false){
        const spots = rackRows(EIGHT_ROWS, radius, footX);
        if (heyball){
            const patterns = mostSeparated();
            const pattern = patterns[(Math.random() * patterns.length) | 0];
            const solids = shuffle([...SOLIDS]), stripes = shuffle([...STRIPES]);
            const ids = pattern.map(g => g === 'eight' ? 8 : g === 'solid' ? solids.pop() : stripes.pop());
            return { spots, ids };
        }
        const solids = shuffle([...SOLIDS]);
        const stripes = shuffle([...STRIPES]);
        const ids = new Array(15);
        ids[EIGHT_SLOT] = 8;
        const solidLeft = Math.random() < 0.5;   // which corner each group takes
        ids[BACK_CORNERS[0]] = solidLeft ? solids.pop() : stripes.pop();
        ids[BACK_CORNERS[1]] = solidLeft ? stripes.pop() : solids.pop();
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

        // WPA: an opponent's ball potted off a legal hit stays down with no
        // foul; only the shooter's own group decides who shoots next.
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
