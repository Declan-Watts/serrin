const sky = document.querySelector('.sky');
const modes = document.querySelectorAll('[data-mode]');
for (const toggle of modes) toggle.addEventListener('click', () => {
  const mode = toggle.dataset.mode;
  if (sky.dataset.light === mode) return;
  sky.dataset.light = mode;
  for (const other of modes) other.setAttribute('aria-pressed', String(toggle === other));
  const image = document.querySelector('#model');
  image.src = 'images/' + mode + '.webp';
  image.alt = mode === 'night' ? 'A cutaway home after dark with the living room dimmed for a film' :
    'A furnished five-room model with three rooms lit';
});
const dialog = document.querySelector('dialog');
if (dialog?.showModal) {
  const video = dialog.querySelector('video');
  video.textTracks.addEventListener('change', () => {
    video.classList.toggle('captions', Array.from(video.textTracks).some(track => track.mode === 'showing'));
  });
  if (location.protocol === 'file:') video.querySelector('track').src = 'data:text/vtt;base64,V0VCVlRUCgowMDowMDowMC40MTAgLS0+IDAwOjAwOjAzLjM5MApZb3Uga25vdyB5b3VyIHdheSBhcm91bmQgeW91ciBob21lLgoKMDA6MDA6MDMuOTUwIC0tPiAwMDowMDowNi45MzAKU28gd2h5IGh1bnQgZm9yIGEgc3dpdGNoIGluIGEgbGlzdD8KCjAwOjAwOjA3LjU2MCAtLT4gMDA6MDA6MDkuNjkwCldpdGggU2VycmluLCB5b3VyIGZsb29yIHBsYW4KCjAwOjAwOjEwLjAxMCAtLT4gMDA6MDA6MTEuNDAwCmlzIHRoZSBjb250cm9sIHBhbmVsLgoKMDA6MDA6MTIuMDEwIC0tPiAwMDowMDoxMi45ODAKVGFwIHRoZSBraXRjaGVuLgoKMDA6MDA6MTMuNTMwIC0tPiAwMDowMDoxNC45MTAKVGhlIGxpZ2h0cyBjb21lIG9uLgoKMDA6MDA6MTUuNTgwIC0tPiAwMDowMDoxNy41OTAKSG9sZCB0byBkaW0gdGhlbS4KCjAwOjAwOjE4LjA4MCAtLT4gMDA6MDA6MTkuMTEwClJlYWR5IGZvciBhIGZpbG0/CgowMDowMDoxOS42MzAgLS0+IDAwOjAwOjIwLjgzMApDbG9zZSB0aGUgYmxpbmRzCgowMDowMDoyMS4xNTAgLS0+IDAwOjAwOjIzLjU1MAphbmQgc2V0IHRoZSBsaWdodHMgaW4gb25lIHRhcC4KCjAwOjAwOjI0LjAwMCAtLT4gMDA6MDA6MjUuMDAwCkNoZWNrIHRoZSBwb3dlci4KCjAwOjAwOjI1LjU0MCAtLT4gMDA6MDA6MjcuMjAwClR1cm4gdXAgdGhlIGhlYXQuCgowMDowMDoyNy42ODAgLS0+IDAwOjAwOjI5LjA2MApDaGVjayB0aGUgZmFtaWx5IGNhbGVuZGFyLgoKMDA6MDA6MjkuNDIwIC0tPiAwMDowMDozMC4yMDAKUGljbmljIHRvZGF5IQoKMDA6MDA6MzAuNjQwIC0tPiAwMDowMDozMi43NjAKQmxhbmtldCBwYWNrZWQ/IFRpY2sgaXQgb2ZmLgoKMDA6MDA6MzMuMzEwIC0tPiAwMDowMDozNi4wMDAKQWRkIHN0cmF3YmVycmllcyB0byB0aGUgc2hvcHBpbmcgbGlzdC4KCjAwOjAwOjM2LjUxMCAtLT4gMDA6MDA6MzkuMjQwCkFuZCBzZWUgd2hvc2UgdHVybiBpdCBpcyB0byBmZWVkIHRoZSBjYXQuCgowMDowMDozOS43MjAgLS0+IDAwOjAwOjQxLjQxMApCcmluZyB5b3VyIG93biAzRCBtb2RlbAoKMDA6MDA6NDEuNzAwIC0tPiAwMDowMDo0My44ODAKYW5kIGNvbm5lY3QgSG9tZSBBc3Npc3RhbnQuCgowMDowMDo0NC40OTAgLS0+IDAwOjAwOjQ1LjA3MApTZXJyaW4uCgowMDowMDo0NS40MDAgLS0+IDAwOjAwOjQ2LjMzMApPcGVuIHNvdXJjZS4KCjAwOjAwOjQ2LjcxMCAtLT4gMDA6MDA6NDcuNTYwCllvdXJzIHRvIHJ1bi4K';
  for (const play of document.querySelectorAll('[data-film]')) play.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.showModal();
    video.play().catch(() => video.focus());
  });
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => video.pause());
}
