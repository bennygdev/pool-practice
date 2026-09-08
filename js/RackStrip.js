/**
 * The 9-ball HUD box: the nine balls in order across the top of the screen,
 * potted ones greyed out with a cross, the lowest ball still on the table
 * ringed as the one to hit next — and, in a match, the two players' name
 * tabs above them with the shooter's lit. Free practice shows the rack
 * alone. Free practice and the match both feed it a table view (see
 * Rules.tableView) and the lowest id.
 */
class RackStrip {
    constructor(root){
        this.root = root;
        this.names = root.querySelector('#nineNames');
        this.tabs = { player: root.querySelector('#nineYou'), ai: root.querySelector('#nineAi') };
        this.strip = root.querySelector('#rackStrip');
        this.icons = new Map();
        this.build();
    }

    /** The nine icons, built once; render() only flips their classes. The
        ball art is the same file the catalogue drawer shows. */
    build(){
        this.strip.innerHTML = '';
        for (let id = 1; id <= 9; id++){
            const icon = document.createElement('span');
            icon.className = 'stripBall';
            icon.dataset.id = id;
            icon.innerHTML =
                `<img src="/assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false">` +
                `<span class="stripNext">next</span>`;
            this.strip.appendChild(icon);
            this.icons.set(id, icon);
        }
    }

    render(table, lowest){
        for (const [id, icon] of this.icons){
            const entry = table.find(b => b.id === id);
            icon.classList.toggle('potted', !entry || !entry.onTable);
            icon.classList.toggle('next', id === lowest);
        }
    }

    /** The name tabs: null hides them (practice); otherwise `info` is
        { active: 'player' | 'ai' | null, status } and the active tab lights
        up with its status ("shooting", "ball in hand") underneath. */
    setPlayers(info){
        this.names.classList.toggle('hide', !info);
        if (!info) return;
        for (const who of ['player', 'ai']){
            const tab = this.tabs[who];
            const on = info.active === who;
            tab.classList.toggle('active', on);
            tab.querySelector('.nineStatus').textContent = on ? (info.status || '') : '';
        }
    }

    /** The rack row itself — hidden during the lag, when nothing is racked. */
    showBalls(on){ this.strip.classList.toggle('hide', !on); }

    show(){ this.root.classList.remove('hide'); }
    hide(){ this.root.classList.add('hide'); }
}

export { RackStrip };
