const { invoke } = window.__TAURI__.core;
const screen = document.getElementById('screen');
const box = document.getElementById('box');
let start = null;

function area(e) {
  const left = Math.max(0, Math.min(start.clientX, e.clientX));
  const top = Math.max(0, Math.min(start.clientY, e.clientY));
  return { left, top, width: Math.max(start.clientX, e.clientX) - left, height: Math.max(start.clientY, e.clientY) - top };
}

function draw(e) {
  for (const [side, value] of Object.entries(area(e))) box.style[side] = `${value}px`;
  box.hidden = false;
}

function finish(chosen = null) {
  start = null;
  box.hidden = true;
  invoke('snip', { area: chosen });
}

addEventListener('pointerdown', (e) => {
  if (e.button) return finish();
  start = e;
  document.body.setPointerCapture(e.pointerId);
  draw(e);
});
addEventListener('pointermove', (e) => start && draw(e));
addEventListener('pointerup', (e) => {
  if (!start) return;
  const { left, top, width, height } = area(e);
  if (width < 5 || height < 5) { // a click, not a drag: let the user try again
    start = null;
    box.hidden = true;
    return;
  }
  const scale = screen.naturalWidth / innerWidth;
  finish([left, top, width, height].map((v) => Math.round(v * scale)));
});
addEventListener('keydown', (e) => e.key === 'Escape' && finish());
addEventListener('contextmenu', (e) => e.preventDefault());

window.__TAURI__.event.listen('screen', async () => {
  URL.revokeObjectURL(screen.src);
  screen.src = URL.createObjectURL(new Blob([await invoke('screen')]));
  await screen.decode();
  await invoke('show_snip');
});
