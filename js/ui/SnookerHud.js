import { ballInfo, ballName, isRed } from '../match/SnookerSpec.js';

const $ = id => document.getElementById(id);
const cap = s => s[0].toUpperCase() + s.slice(1);
const hex = id => '#' + ballInfo(id).color.toString(16).padStart(6, '0');

/** A small ball of the colour of `id` (any red for the reds), then `text`. */
function chip(text, id = null){
    const el = document.createElement('span');
    el.className = 'snkChip';
    if (id !== null){
        const dot = document.createElement('span');
        dot.className = 'snkDot';
        dot.style.background = hex(id);
        el.appendChild(dot);
    }
    el.appendChild(document.createTextNode(text));
    return el;
}

/**
 * The snooker scoreboard, in the pool panels' place on the snooker table,
 * and the snooker choices (who breaks off, what to do after a foul). Plain
 * DOM: SnookerMatch and GameState hand it the numbers.
 *
 * Words on it: "ball on" is the ball the striker must hit first; a free
 * ball (after a foul that leaves the next player snookered, rule 12) lets
 * them treat any ball as the ball on; "snookers needed" is how many fouls
 * of 4 a player needs from the other to catch up, being further behind
 * than the points left on the table.
 */
class SnookerHud {
    constructor(){
        this.el = $('snookerHud');
        this.info = $('snkInfo');
        this.ask = $('snookerAsk');
        this.onPick = null;
    }

    /** A frame against the AI. `s`: { scores, frames: { player, ai },
        bestOf, striker ('player' | 'ai' | null), lag, break, ballOn ({ ids,
        label } from the rules), nominated (id or null), freeBall,
        pointsLeft, snookers ({ player, ai } snookers needed), missWarning,
        reSpottedBlack, claim, concede (show those buttons) }. */
    showMatch(s){
        this.el.classList.remove('practice', 'hide');
        for (const [who, id] of [['player', 'snkYou'], ['ai', 'snkAi']]){
            const side = $(id);
            side.classList.toggle('active', s.striker === who);
            side.querySelector('.snkScore').textContent = s.scores[who];
        }
        const frames = $('snkFrames');
        if (s.bestOf > 1){
            frames.innerHTML = `<span class="snkFrameScore">${s.frames.player} - ${s.frames.ai}</span>` +
                               `<span class="snkBestOf">frames, best of ${s.bestOf}</span>`;
        } else {
            frames.textContent = 'Snooker';
        }

        if (s.lag){
            this.info.replaceChildren(chip('Lag for the break'));
            for (const id of ['snkFreeBall', 'snkWarning', 'claimBtn', 'concedeBtn']) $(id).classList.add('hide');
            return;
        }
        const chips = [];
        if (s.striker) chips.push(chip(`Break ${s.break}`));
        chips.push(...this.onChips(s.ballOn, s.nominated, s.freeBall));
        chips.push(chip(`${s.pointsLeft} left`));
        for (const who of ['player', 'ai']){
            const n = s.snookers[who];
            if (n) chips.push(chip(`${who === 'player' ? 'You need' : 'AI needs'} ${n} snooker${n > 1 ? 's' : ''}`));
        }
        if (s.reSpottedBlack) chips.push(chip('Re-spotted black'));
        this.info.replaceChildren(...chips);

        $('snkFreeBall').classList.toggle('hide', !s.freeBall);
        $('snkWarning').classList.toggle('hide', !s.missWarning);
        $('claimBtn').classList.toggle('hide', !s.claim);
        $('concedeBtn').classList.toggle('hide', !s.concede);
    }

    /** Practice with the rules: `p` = { break, high, ballOn, redsLeft }. */
    showPractice(p){
        this.el.classList.add('practice');
        this.el.classList.remove('hide');
        const chips = [chip(`Your break ${p.break}`)];
        if (p.high) chips.push(chip(`Best ${p.high}`));
        chips.push(...this.onChips(p.ballOn, null, false));
        chips.push(chip(`${p.redsLeft} red${p.redsLeft === 1 ? '' : 's'} left`));
        this.info.replaceChildren(...chips);
        for (const id of ['snkFreeBall', 'snkWarning', 'claimBtn', 'concedeBtn']) $(id).classList.add('hide');
    }

    /** "On: Red", "On: a colour" (and the nominated one), "On: Pink"; with
        a free ball the ball nominated as it. */
    onChips(ballOn, nominated, freeBall){
        const out = [];
        if (!ballOn || !ballOn.ids.length){
            out.push(chip('Frame over'));
            return out;
        }
        const label = ballOn.label;
        if (label === 'red') out.push(chip('On: red', ballOn.ids.find(isRed) ?? 1));
        else if (label === 'colour') out.push(chip('On: a colour'));
        else out.push(chip(`On: ${label}`, ballOn.ids[0]));
        if (nominated !== null && nominated !== undefined){
            // A red met first after a red is a foul: say so before the shot.
            out.push(label === 'colour' && isRed(nominated)
                ? chip('Aiming at a red: a foul, a colour is on', nominated)
                : chip(`${freeBall ? 'Free ball' : 'Nominated'}: ${cap(ballName(nominated))}`, nominated));
        }
        return out;
    }

    hide(){
        this.el.classList.add('hide');
        this.closeAsk();
    }

    /* ---------- Choices ---------- */

    /** A choice over the table (it stays in view): `title`, a few `lines`
        of explanation, and `options` [{ label, value }], the first the
        usual pick. `pick(value)` runs once, on a click. */
    choose(title, lines, options, pick){
        $('askTitle').textContent = title;
        $('askBody').replaceChildren(...lines.map(text => {
            const p = document.createElement('p');
            p.textContent = text;
            return p;
        }));
        $('askButtons').replaceChildren(...options.map((o, i) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = o.label;
            btn.dataset.value = o.value;
            if (i === 0) btn.classList.add('primary');
            btn.onclick = () => {
                if (this.onPick !== pick) return;
                this.closeAsk();
                pick(o.value);
            };
            return btn;
        }));
        this.onPick = pick;
        this.ask.classList.remove('hide');
    }

    get choosing(){
        return !!this.onPick;
    }

    closeAsk(){
        this.onPick = null;
        this.ask.classList.add('hide');
    }
}

export { SnookerHud };
