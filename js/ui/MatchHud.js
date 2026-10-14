// Ball colours, shared by a solid and the stripe eight above it.
const BALL_COLORS = {
    1: '#f5c61f', 2: '#123ecd', 3: '#cd1b12', 4: '#8412cd',
    5: '#ff7f00', 6: '#269c0f', 7: '#a20000', 8: '#111111',
};

const colorOf = id => BALL_COLORS[id <= 8 ? id : id - 8];

/** One side's 8-ball panel: its group, and the group's balls and the 8 with
    the potted ones dimmed. `hud` is the rules' { group, potted }. */
export function renderGroupPanel(panelId, { group, potted }, rules){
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
    const ids = [...rules.groupIds(group), 8];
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
