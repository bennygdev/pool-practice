/**
 * The 9-ball strip: the nine balls in order, potted ones greyed out, the next
 * one ringed, and in a match the players' name tabs above.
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

    /** The nine icons, built once; render() only flips their classes. */
    build(){
        this.strip.innerHTML = '';
        for (let id = 1; id <= 9; id++){
            const icon = document.createElement('span');
            icon.className = 'stripBall';
            icon.dataset.id = id;
            icon.innerHTML =
                `<img src="assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false">` +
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

    /** The ball row, hidden during the lag. */

    showBalls(on){ this.strip.classList.toggle('hide', !on); }

    show(){ this.root.classList.remove('hide'); }
    hide(){ this.root.classList.add('hide'); }
}

export { RackStrip };
