const form = document.querySelector('#portfolio-unlock');
const password = document.querySelector('#password');
const status = document.querySelector('#password-status');
const button = form.querySelector('button');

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

async function keyFromShareToken(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid share token');
  const bytes = Uint8Array.from(atob(token.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  const wrappingKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['unwrapKey']);
  const response = await fetch('/portfolio-data/share-key.bin', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load the share key');
  const wrapped = new Uint8Array(await response.arrayBuffer());
  if (wrapped.byteLength !== 60) throw new Error('Invalid share key');
  return crypto.subtle.unwrapKey(
    'raw', wrapped.subarray(12), wrappingKey, { name: 'AES-GCM', iv: wrapped.subarray(0, 12) },
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']
  );
}

async function unlock(getKey, shared = false) {
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = shared ? 'Opening the portfolio…' : '';

  try {
    if (!globalThis.crypto?.subtle || !navigator.serviceWorker) {
      status.textContent = 'Open the portfolio in a browser that supports secure web apps.';
      return;
    }

    const response = await fetch('/portfolio-data/manifest.bin', { cache: 'no-cache' });
    if (!response.ok) throw new Error('Could not load the portfolio');
    const manifest = new Uint8Array(await response.arrayBuffer());
    const key = await getKey(manifest);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: manifest.subarray(16, 28) }, key, manifest.subarray(28)
    );
    const { files } = JSON.parse(new TextDecoder().decode(plaintext));

    await navigator.serviceWorker.register('/portfolio-worker.js', { updateViaCache: 'none' });
    const registration = await navigator.serviceWorker.ready;
    await activateSession(registration.active, key);

    const path = decodeURIComponent(location.pathname);
    password.value = '';
    if (!shared && (path === '/' || Object.hasOwn(files, path))) location.reload();
    else location.replace('/');
  } catch (error) {
    if (shared) status.textContent = 'This link could not open the portfolio. Enter the password to continue.';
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

if (location.hash.startsWith('#share=')) {
  const token = location.hash.slice('#share='.length);
  history.replaceState(null, '', location.pathname + location.search);
  unlock(() => keyFromShareToken(token), true);
}
