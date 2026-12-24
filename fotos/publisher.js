/**
 * StäffelesGäng - Publishes highlight photos to this GitHub Pages site
 * Used only by the developer's photo page, with the own GitHub access token. Every change is one
 * commit (picture, list and removal of the old picture together), so the site is never half done.
 * The app reads the list in src/services/livePhotoStore.ts.
 */

const API = 'https://api.github.com/repos/AndreasIlg/staeffelesgaeng-web';
const BRANCH = 'main';
const FOLDER = 'photos';
const MANIFEST_FILE = 'index.json';
const MAX_ATTEMPTS = 3;
/** Named explicitly: otherwise GitHub puts the account's own address into the public commit. */
const COMMIT_IDENTITY = { name: 'StäffelesGäng', email: 'staeffelesgaeng@proton.me' };

export class PhotoPublishError extends Error {}

class HttpError extends Error {
  constructor(status) {
    super(`GitHub ${status}`);
    this.status = status;
  }
}

async function send(token, method, path, body, accept = 'application/vnd.github+json') {
  // The query keeps the browser from answering a GET from its cache
  const url = API + path + (method === 'GET' ? `${path.includes('?') ? '&' : '?'}t=${Date.now()}` : '');
  const res = await fetch(url, {
    method,
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new HttpError(res.status);
  return res;
}

const request = async (token, method, path, body) => (await send(token, method, path, body)).json();

function toPublishError(err) {
  if (err instanceof PhotoPublishError) return err;
  if (err instanceof HttpError) {
    if (err.status === 401) return new PhotoPublishError('Der Schlüssel ist ungültig oder abgelaufen.');
    if (err.status === 403 || err.status === 404) {
      return new PhotoPublishError('Der Schlüssel darf nicht in das Website-Repository schreiben.');
    }
    return new PhotoPublishError(`GitHub hat mit Fehler ${err.status} geantwortet.`);
  }
  return new PhotoPublishError('Keine Verbindung zu GitHub.');
}

/** Whether the token may really write: stores a tiny blob that belongs to no commit. */
export async function checkToken(token) {
  try {
    await request(token, 'POST', '/git/blobs', { content: 'ok', encoding: 'utf-8' });
  } catch (err) {
    throw toPublishError(err);
  }
}

async function readManifest(token, commitSha) {
  const path = `/contents/${FOLDER}/${MANIFEST_FILE}?ref=${commitSha}`;
  let text;
  try {
    text = await (await send(token, 'GET', path, undefined, 'application/vnd.github.raw+json')).text();
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return { updatedAt: 0, photos: {} };
    throw err;
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Reported below
  }
  if (typeof data?.updatedAt !== 'number' || !data.photos || typeof data.photos !== 'object') {
    throw new PhotoPublishError('Die Fotoliste auf der Website ist nicht lesbar.');
  }
  return data;
}

/** The list as it is in the repository; the website itself lags behind by a minute or so. */
export async function loadManifest(token) {
  try {
    const ref = await request(token, 'GET', `/git/ref/heads/${BRANCH}`);
    return await readManifest(token, ref.object.sha);
  } catch (err) {
    throw toPublishError(err);
  }
}

async function change(token, highlightId, photo, now) {
  try {
    const file = `${highlightId}-${now}.jpg`;
    const blob = photo
      ? await request(token, 'POST', '/git/blobs', { content: photo.base64, encoding: 'base64' })
      : null;

    for (let attempt = 1; ; attempt++) {
      const ref = await request(token, 'GET', `/git/ref/heads/${BRANCH}`);
      const parent = ref.object.sha;
      const manifest = await readManifest(token, parent);
      const old = manifest.photos[highlightId];
      if (!photo && !old) return { manifest, file: undefined };

      const photos = { ...manifest.photos };
      if (photo) photos[highlightId] = { file, width: photo.width, height: photo.height };
      else delete photos[highlightId];
      const next = { updatedAt: Math.max(now, manifest.updatedAt + 1), photos };

      const parentCommit = await request(token, 'GET', `/git/commits/${parent}`);
      const entry = { mode: '100644', type: 'blob' };
      const tree = await request(token, 'POST', '/git/trees', {
        base_tree: parentCommit.tree.sha,
        tree: [
          { ...entry, path: `${FOLDER}/${MANIFEST_FILE}`, content: JSON.stringify(next, null, 1) + '\n' },
          ...(blob ? [{ ...entry, path: `${FOLDER}/${file}`, sha: blob.sha }] : []),
          ...(old ? [{ ...entry, path: `${FOLDER}/${old.file}`, sha: null }] : []),
        ],
      });
      const commit = await request(token, 'POST', '/git/commits', {
        message: `${photo ? (old ? 'Replace' : 'Add') : 'Remove'} photo of highlight ${highlightId}`,
        tree: tree.sha,
        parents: [parent],
        author: COMMIT_IDENTITY,
        committer: COMMIT_IDENTITY,
      });
      try {
        await request(token, 'PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false });
        return { manifest: next, file: photo ? file : undefined };
      } catch (err) {
        // Someone pushed in between: start again from the new state
        const isOutdated = err instanceof HttpError && (err.status === 409 || err.status === 422);
        if (!isOutdated || attempt >= MAX_ATTEMPTS) throw err;
      }
    }
  } catch (err) {
    throw toPublishError(err);
  }
}

/** Adds or replaces the photo of a highlight. */
export const publishPhoto = (token, highlightId, photo, now = Date.now()) => change(token, highlightId, photo, now);

/** Takes the published photo of a highlight off the site again. */
export const removePhoto = (token, highlightId, now = Date.now()) => change(token, highlightId, null, now);
