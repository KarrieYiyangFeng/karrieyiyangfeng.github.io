const form = document.querySelector('#portfolio-unlock');
const password = document.querySelector('#password');
const status = document.querySelector('#password-status');
const button = form.querySelector('button');
const shareError = 'The link could not open the portfolio. Reload to try the link again, or enter the password.';

function activateSession(worker, key) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => {
      port1.close();
      reject(new Error('Unlock timed out'));
    }, 15000);
    port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      port1.close();
      if (data === true) resolve();
      else reject(new Error('Could not store the session'));
    };
    worker.postMessage({ key }, [port2]);
  });
}

async function keyFromPassword(manifest) {
  const passwordKey = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password.value), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: manifest.subarray(0, 16), iterations: 600000 },
    passwordKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
  );
}

async function loadAccessData(path, refresh) {
  const url = refresh ? path + '?retry=' + Date.now() : path;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Could not load portfolio access data');
    return new Uint8Array(await response.arrayBuffer());
  } finally {
    clearTimeout(timeout);
  }
}

async function keyFromShareToken(token, refresh) {
  const bytes = Uint8Array.from(atob(token.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  const wrappingKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['unwrapKey']);
  const wrapped = await loadAccessData('/portfolio-data/share-key.bin', refresh);
  if (wrapped.byteLength !== 60) throw new Error('Invalid share key');
  return crypto.subtle.unwrapKey(
    'raw', wrapped.subarray(12), wrappingKey, { name: 'AES-GCM', iv: wrapped.subarray(0, 12) },
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']
  );
}

async function openSession(getKey, refresh) {
  const manifest = await loadAccessData('/portfolio-data/manifest.bin', refresh);
  const key = await getKey(manifest, refresh);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: manifest.subarray(16, 28) }, key, manifest.subarray(28)
  );
  const { files } = JSON.parse(new TextDecoder().decode(plaintext));

  await navigator.serviceWorker.register('/portfolio-worker.js', { updateViaCache: 'none' });
  const registration = await navigator.serviceWorker.ready;
  await activateSession(registration.active, key);
  return files;
}

async function unlock(getKey, shared = false) {
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = '';
  if (shared) {
    const opening = document.createElement('span');
    opening.className = 'opening';
    opening.textContent = 'Opening the portfolio…';
    status.append(opening);
  }

  try {
    if (!globalThis.crypto?.subtle || !navigator.serviceWorker) {
      status.textContent = 'Open the portfolio in a browser that supports secure web apps.';
      return;
    }

    let files;
    try {
      files = await openSession(getKey, false);
    } catch (error) {
      if (!shared) throw error;
      files = await openSession(getKey, true);
    }

    const path = decodeURIComponent(location.pathname);
    password.value = '';
    if (!shared && (path === '/' || Object.hasOwn(files, path))) location.reload();
    else location.replace('/');
  } catch (error) {
    if (shared) status.textContent = shareError;
    else if (error.name === 'OperationError') status.textContent = 'Incorrect password. Try again.';
    else status.textContent = 'The portfolio could not open. Please try again.';
    password.focus();
  } finally {
    button.disabled = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  unlock(keyFromPassword);
});

function openSharedLink() {
  let fragment = location.hash.slice(1);
  try {
    fragment = decodeURIComponent(fragment);
  } catch {
    // Treat a malformed percent escape as part of an invalid token.
  }
  const match = /^share\s*=\s*(.*)$/.exec(fragment.trim());
  if (!match) return;
  const token = match[1];
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    status.textContent = shareError;
    return;
  }
  unlock((_, refresh) => keyFromShareToken(token, refresh), true);
}

window.addEventListener('hashchange', openSharedLink);
openSharedLink();
