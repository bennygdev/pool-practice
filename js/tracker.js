const CMS_URL = 'https://hello.outerpixel.com';
const LIVE_HOST = 'pool.outerpixel.com';

function send(event){
    if (window.location.hostname !== LIVE_HOST) return;
    fetch(`${CMS_URL}/api/pool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            event,
            path: window.location.pathname,
            referrer: document.referrer || null,
        }),
        keepalive: true,
    }).catch(() => { /* tracking is best-effort */ });
}

/** One ping on page load. */
export function trackVisit(){ send('visit'); }

/** A game action: 'practice' or 'match'. */
export function trackAction(event){ send(event); }
