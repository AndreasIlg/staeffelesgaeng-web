/**
 * StäffelesGang - The developer's page for highlight photos
 * Pick a highlight, take a photo, look at it once more, publish. The key lies in this browser
 * only; whoever finds the page can do nothing without it.
 */

import { checkToken, loadManifest, publishPhoto, removePhoto } from './publisher.js';

const TOKEN_KEY = 'staeffelesgang.photo_token';
const PHOTO_URL = '../photos/';
/** Longest side in pixels: sharp across the width of a phone at about 300 KB. */
const MAX_SIDE = 1280;
const JPEG_QUALITY = 0.7;
const PAGE_SIZE = 40;
const TYPES = { fountain: 'Brunnen', viewpoint: 'Aussichtspunkt', steps: 'Stäffele', building: 'Bauwerk' };

const $ = (id) => document.getElementById(id);
const screens = ['login', 'list', 'detail', 'preview'];

let token = null;
let highlights = [];
let manifest = { updatedAt: 0, photos: {} };
/** Published from this page: shown from here until the website has them. */
const freshPhotos = {};
let position = null;
let selected = null;
let photo = null;
let visibleRows = PAGE_SIZE;
let listScroll = 0;

function show(screen) {
  for (const id of screens) $(id).hidden = id !== screen;
  if (screen !== 'list') window.scrollTo(0, 0);
}

let messageTimer;
function say(text) {
  clearTimeout(messageTimer);
  $('message').textContent = text;
  $('message').hidden = !text;
  if (text) messageTimer = setTimeout(() => say(''), 8000);
}

/** Runs one action and blocks all buttons meanwhile, so nothing is sent twice. */
let isBusy = false;
async function run(button, busyText, action) {
  if (isBusy) return;
  isBusy = true;
  const text = button.textContent;
  const buttons = [...document.querySelectorAll('button, .button input')].filter((b) => !b.disabled);
  buttons.forEach((b) => (b.disabled = true));
  button.textContent = busyText;
  say('');
  try {
    await action();
  } catch (err) {
    say(err instanceof Error ? err.message : 'Das hat nicht geklappt.');
  } finally {
    isBusy = false;
    buttons.forEach((b) => (b.disabled = false));
    button.textContent = text;
    if (selected && !$('detail').hidden) drawDetail();
  }
}

// --- List -------------------------------------------------------------------

const normalize = (text) =>
  text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

function metersTo(h) {
  const rad = Math.PI / 180;
  const x = (h.lon - position.lon) * Math.cos(((h.lat + position.lat) / 2) * rad);
  const y = h.lat - position.lat;
  return Math.hypot(x, y) * rad * 6371000;
}

const distanceLabel = (m) =>
  m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;
const isOn = (id) => $(id).getAttribute('aria-pressed') === 'true';
const placeOf = (h) => [TYPES[h.type], h.place].filter(Boolean).join(', ');

function drawList() {
  const words = normalize($('search').value).split(/\s+/).filter(Boolean);
  let found = highlights.filter((h) => {
    if (isOn('missing') && (h.hasPhoto || manifest.photos[h.id])) return false;
    if (isOn('own') && !manifest.photos[h.id]) return false;
    const text = normalize(`${h.name} ${placeOf(h)}`);
    return words.every((w) => text.includes(w));
  });
  if (position && isOn('nearby')) found = [...found].sort((a, b) => metersTo(a) - metersTo(b));

  $('count').textContent = found.length === 1 ? '1 Highlight' : `${found.length} Highlights`;
  $('rows').replaceChildren(
    ...found.slice(0, visibleRows).map((h) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'row';
      const name = document.createElement('strong');
      name.textContent = h.name;
      const info = document.createElement('span');
      const state = manifest.photos[h.id] ? 'mein Foto' : h.hasPhoto ? 'Foto in der App' : 'ohne Foto';
      info.textContent = [position && isOn('nearby') ? distanceLabel(metersTo(h)) : null, placeOf(h), state]
        .filter(Boolean)
        .join(', ');
      button.append(name, info);
      button.addEventListener('click', () => {
        listScroll = window.scrollY;
        openDetail(h);
      });
      const item = document.createElement('li');
      item.append(button);
      return item;
    })
  );
  $('more').hidden = found.length <= visibleRows;
}

function redrawFromTop() {
  visibleRows = PAGE_SIZE;
  drawList();
}

function openList() {
  selected = null;
  show('list');
  drawList();
  window.scrollTo(0, listScroll);
}

const locate = () =>
  new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Dein Standort ist gerade nicht verfügbar oder nicht erlaubt.'));
    if (!navigator.geolocation) return fail();
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      fail,
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  });

// --- One highlight ----------------------------------------------------------

function drawDetail() {
  const own = manifest.photos[selected.id];
  $('name').textContent = selected.name;
  $('place').textContent = placeOf(selected);
  $('current').hidden = !own;
  if (own) {
    $('current').src = freshPhotos[own.file] ?? PHOTO_URL + own.file;
    $('current').alt = `Mein Foto: ${selected.name}`;
  } else {
    $('current').removeAttribute('src');
  }
  $('state').textContent = own
    ? 'Dieses Foto sehen alle Nutzer.'
    : selected.hasPhoto
      ? 'In der App ist schon ein Foto. Deins ersetzt es.'
      : 'Noch kein Foto.';
  $('pick-label').textContent = own ? 'Foto ersetzen' : 'Foto hinzufügen';
  $('remove').hidden = !own;
}

function openDetail(h) {
  selected = h;
  say('');
  drawDetail();
  show('detail');
}

/** Shrinks the picture. Drawing it anew also drops the GPS position and time of the original. */
async function preparePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error('Das Bild lässt sich nicht öffnen.');
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob) throw new Error('Das Foto konnte nicht verarbeitet werden.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { url: URL.createObjectURL(blob), base64: btoa(binary), width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openPreview() {
  $('preview-name').textContent = selected.name;
  $('photo').src = photo.url;
  $('zoom').classList.remove('large');
  show('preview');
}

function closePreview() {
  photo = null;
  $('photo').removeAttribute('src');
  drawDetail();
  show('detail');
}

// --- Start ------------------------------------------------------------------

async function enter(nextToken) {
  const [list, current] = await Promise.all([
    fetch('highlights.json').then((res) => {
      if (!res.ok) throw new Error('Die Liste der Highlights fehlt.');
      return res.json();
    }),
    loadManifest(nextToken),
  ]);
  token = nextToken;
  highlights = list;
  manifest = current;
  openList();
}

function logout() {
  localStorage.removeItem(TOKEN_KEY);
  token = null;
  $('token').value = '';
  show('login');
}

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('token').value.trim();
  run(event.target.querySelector('button'), 'Wird geprüft …', async () => {
    await checkToken(input);
    await enter(input);
    localStorage.setItem(TOKEN_KEY, input);
    $('token').value = '';
  });
});
$('logout').addEventListener('click', logout);
$('search').addEventListener('input', redrawFromTop);
$('more').addEventListener('click', () => {
  visibleRows += PAGE_SIZE;
  drawList();
});
for (const id of ['missing', 'own']) {
  $(id).addEventListener('click', () => {
    $(id).setAttribute('aria-pressed', String(!isOn(id)));
    // Without an own photo and with one exclude each other
    const other = id === 'missing' ? 'own' : 'missing';
    if (isOn(id)) $(other).setAttribute('aria-pressed', 'false');
    redrawFromTop();
  });
}
$('nearby').addEventListener('click', () => {
  if (isOn('nearby')) {
    $('nearby').setAttribute('aria-pressed', 'false');
    redrawFromTop();
    return;
  }
  run($('nearby'), 'Suche Standort …', async () => {
    position = await locate();
    $('nearby').setAttribute('aria-pressed', 'true');
    redrawFromTop();
  });
});
$('back').addEventListener('click', openList);
$('file').addEventListener('change', () => {
  const [file] = $('file').files;
  if (!file) return;
  run($('pick-label'), 'Foto wird vorbereitet …', async () => {
    photo = await preparePhoto(file);
    openPreview();
  }).finally(() => {
    // Otherwise picking the same photo again would do nothing
    $('file').value = '';
  });
});
$('zoom').addEventListener('click', () => $('zoom').classList.toggle('large'));
$('discard').addEventListener('click', closePreview);
$('publish').addEventListener('click', () => {
  run($('publish'), 'Wird veröffentlicht …', async () => {
    // On an error the preview stays open: the photo need not be taken again
    const result = await publishPhoto(token, selected.id, photo);
    manifest = result.manifest;
    freshPhotos[result.file] = photo.url;
    closePreview();
    say('Veröffentlicht. Alle sehen es, sobald ihre App das nächste Mal abgleicht.');
  });
});
$('remove').addEventListener('click', () => {
  if (!window.confirm(`Dein Foto von „${selected.name}“ bei allen Nutzern löschen?`)) return;
  run($('remove'), 'Wird gelöscht …', async () => {
    manifest = (await removePhoto(token, selected.id)).manifest;
    say('Gelöscht.');
  });
});

const stored = localStorage.getItem(TOKEN_KEY);
if (window.top !== window.self) {
  // Never inside a foreign page, where clicks could be hijacked
  document.body.textContent = '';
} else if (stored) {
  enter(stored).catch((err) => {
    show('login');
    $('token').value = stored;
    say(err.message);
  });
} else {
  show('login');
}
