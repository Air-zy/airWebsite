// one page, two tabs: the map (/anime/) and the recommender (/anime/recommend). the path says which, so either can be
// bookmarked. switching keeps the rest of the address (the picks after the #)

let tab = null;
function setTab(name) {
  if (tab === name) return;
  tab = name;
  document.body.dataset.tab = name;
  for (const t of ['map', 'recs']) {
    const b = $('#tab-' + t), on = t === name;
    b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    $('#view-' + t).hidden = !on;
  }
  history.replaceState(null, '', (name === 'map' ? '/anime/' : '/anime/recommend') + location.search + location.hash);
  document.title = name === 'map' ? 'Anime map' : 'Anime recommendations';
  if (name === 'map') mapShow(); else Recs.show();
}
$('#tab-map').onclick = () => setTab('map');
$('#tab-recs').onclick = () => setTab('recs');
// the arrow keys move between tabs, as tabs do
$('.tabs').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const next = tab === 'map' ? 'recs' : 'map';
  setTab(next); $('#tab-' + next).focus(); e.preventDefault();
});
// / jumps to the tab's search box from anywhere; escape closes the map's panel
addEventListener('keydown', e => {
  if (e.target.closest('input')) return;
  if (e.key === '/') { $(tab === 'map' ? '#q' : '#rq').focus(); e.preventDefault(); }
  else if (e.key === 'Escape' && tab === 'map' && side) closeSide();
});
// the bar wraps on narrow windows: what sits under it starts where it ends
const barHeight = () => document.documentElement.style.setProperty('--bar', $('.bar').offsetHeight + 'px');
new ResizeObserver(barHeight).observe($('.bar'));

$('#credit').innerHTML = CREDIT;
Recs.init();
setTab(location.pathname === '/anime/recommend' ? 'recs' : 'map');
