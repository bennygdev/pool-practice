// Pings the CMS (hello.outerpixel.com) once on load so pool.outerpixel.com
// visits show up in the dashboard's Pool tab — mirrors how the portfolio site
// reports page views. Fire-and-forget: a tracking failure must never affect
// the game. The CMS enriches the record with IP / country / device from the
// Cloudflare edge, so we only send the path and referrer.
const CMS_URL = 'https://hello.outerpixel.com';

function send(event){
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

/** A game action: 'practice' (Free Practice started) or 'match' (Match vs AI
    started). Anything else is treated as a plain visit by the CMS. */
export function trackAction(event){ send(event); }
