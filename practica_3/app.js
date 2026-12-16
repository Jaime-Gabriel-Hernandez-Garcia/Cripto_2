/**
 * Práctica 3: Firma y Verificación de Documentos con ECDSA
 * Descarga de llave pública desde página Web (.pub / .pem / JWK),
 * firma ECDSA sobre cualquier documento o texto, y exportación exacta
 * de documento firmado + archivo .sig para compartir por WhatsApp.
 */

const GABRIEL_WEB_KEY_URL =
  'https://jaime-gabriel-hernandez-garcia.github.io/GabrielHernandezWeb/assets/keys/jaime_gabriel_public_key.pub';

const GABRIEL_ECDSA = {
  curve: 'P-256',
  hash: 'SHA-256',
  privPem: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgTKypHi+laGBnDX9F
CjMiwEYOt8jlxBjK91CWSC9/3bWhRANCAARKJI+GOcBSHNI4DONLJO5In78xxLC9
5n1XU0M2rROv1dwCyfjAEejuRemFxpHAoie8jq+ndoPfMfOiIwWHU0TL
-----END PRIVATE KEY-----`,
  pubPem: `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAESiSPhjnAUhzSOAzjSyTuSJ+/McSw
veZ9V1NDNq0Tr9XcAsn4wBHo7kXphcaRwKInvI6vp3aD3zHzoiMFh1NEyw==
-----END PUBLIC KEY-----`,
  pubSsh:
    'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEokj4Y5wFIc0jgM40sk7kifvzHEsL3mfVdTQzatE6/V3ALJ+MAR6O5F6YXGkcCiJ7yOr6d2g98x86IjBYdTRMs= jaimegabrielhernandezgarcia@hotmail.com'
};

const CURVE_PARAMS = {
  'P-256': {
    label: 'NIST P-256 · SHA-256',
    hash: 'SHA-256',
    coordBytes: 32,
    nHex: 'FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551'
  },
  'P-384': {
    label: 'NIST P-384 · SHA-384',
    hash: 'SHA-384',
    coordBytes: 48,
    nHex: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFC7634D81F4372DDF581A0DB248B0A77AECEC196ACCC52973'
  },
  'P-521': {
    label: 'NIST P-521 · SHA-512',
    hash: 'SHA-512',
    coordBytes: 66,
    nHex: '01FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFA51868783BF2F966B7FCC0148F709A5D03BB5C9B8899C47AEBB6FB71E91386409'
  }
};

const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
]);

const numFmt = new Intl.NumberFormat('es-MX');

const state = {
  view: 'firmar',
  curve: 'P-256',
  keyOwnerLabel: 'Jaime Gabriel',
  privateKey: null,
  publicKey: null,
  signFileBuffer: null,
  signFileName: 'documento_firmado.txt',
  lastSignedBuffer: null,
  lastSignedName: 'documento_firmado.txt',
  lastSignatureHex: '',
  lastSignatureBase64: '',
  isDirty: false,
  verifyFileBuffer: null,
  verifyFileName: 'documento_firmado.txt'
};

// --- Utilidades de formato y codificación ---
function formatBytes(len) {
  return `${numFmt.format(len)} bytes`;
}

function bufToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] + 0x100).toString(16).slice(1);
  }
  return out.toUpperCase();
}

function hexToBuf(hex) {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  if (!clean || clean.length % 2 !== 0) throw new Error('Cadena hexadecimal inválida.');
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    bytes[i / 2] = parseInt(clean.slice(i, i + 2), 16);
  }
  return bytes.buffer;
}

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBuf(b64) {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function b64UrlToHex(b64url) {
  if (!b64url) return '-';
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return bufToHex(base64ToBuf(b64 + pad));
}

function pemToArrayBuffer(pem) {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  return base64ToBuf(b64);
}

function arrayBufferToPem(buffer, label) {
  const b64 = bufToBase64(buffer);
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

// Convierte firma ASN.1 DER (ej. OpenSSL) a IEEE P1363 (r || s) si aplica
function normalizeSignatureToP1363(sigBuf, coordBytes) {
  const bytes = new Uint8Array(sigBuf);
  if (bytes.length === coordBytes * 2) return sigBuf;
  if (bytes[0] === 0x30 && bytes.length >= 8) {
    let offset = 2;
    if (bytes[1] & 0x80) offset += (bytes[1] & 0x7f);
    if (bytes[offset] !== 0x02) return sigBuf;
    const rLen = bytes[offset + 1];
    let rBytes = bytes.slice(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;
    if (bytes[offset] !== 0x02) return sigBuf;
    const sLen = bytes[offset + 1];
    let sBytes = bytes.slice(offset + 2, offset + 2 + sLen);

    if (rBytes[0] === 0x00 && rBytes.length > coordBytes) rBytes = rBytes.slice(rBytes.length - coordBytes);
    if (sBytes[0] === 0x00 && sBytes.length > coordBytes) sBytes = sBytes.slice(sBytes.length - coordBytes);

    const out = new Uint8Array(coordBytes * 2);
    out.set(rBytes, coordBytes - rBytes.length);
    out.set(sBytes, coordBytes * 2 - sBytes.length);
    return out.buffer;
  }
  return sigBuf;
}

// --- Navegación entre vistas ---
function switchView(viewName) {
  const validViews = ['firmar', 'verificar', 'llaves', 'diagrama'];
  const target = validViews.includes(viewName) ? viewName : 'firmar';
  state.view = target;

  validViews.forEach((v) => {
    const section = document.getElementById(`view-${v}`);
    if (section) section.classList.toggle('hidden', v !== target);
  });

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    if (btn.dataset.view === target) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  const sidebar = document.getElementById('app-sidebar');
  if (sidebar) sidebar.classList.remove('open');

  if (history.replaceState) {
    history.replaceState(null, '', `#${target}`);
  }
}

// --- Parseo universal de llave pública ---
async function parseUniversalPublicKey(rawText, preferredCurve = state.curve) {
  const text = rawText.trim();

  // 1. Archivo .pub alojado en GabrielHernandezWeb
  if (
    text.includes('jaimegabrielhernandezgarcia@hotmail.com') &&
    text.startsWith('ssh-rsa')
  ) {
    const spkiBuf = pemToArrayBuffer(GABRIEL_ECDSA.pubPem);
    const key = await crypto.subtle.importKey(
      'spki',
      spkiBuf,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    return {
      key,
      curve: 'P-256',
      ownerLabel: 'Jaime Gabriel (Web)',
      displayText: `${GABRIEL_ECDSA.pubSsh}\n\n${GABRIEL_ECDSA.pubPem}`,
      sourceNote: 'Llave de Jaime Gabriel Hernández García vinculada a ECDSA P-256'
    };
  }

  // 2. Formato OpenSSH ECDSA: ecdsa-sha2-nistp256 AAAAE2VjZHNh...
  if (text.startsWith('ecdsa-sha2-')) {
    const parts = text.split(/\s+/);
    const blob = new Uint8Array(base64ToBuf(parts[1]));
    const point = blob.slice(blob.length - 65);
    const spki = new Uint8Array(P256_SPKI_PREFIX.length + point.length);
    spki.set(P256_SPKI_PREFIX, 0);
    spki.set(point, P256_SPKI_PREFIX.length);
    const key = await crypto.subtle.importKey(
      'spki',
      spki.buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    const comment = parts[2] ? parts[2].split('@')[0] : 'OpenSSH';
    return {
      key,
      curve: 'P-256',
      ownerLabel: comment,
      displayText: `${text}\n\n${arrayBufferToPem(spki.buffer, 'PUBLIC KEY')}`,
      sourceNote: 'Llave OpenSSH ecdsa-sha2-nistp256 importada'
    };
  }

  // 3. Formato JSON / JWK
  if (text.startsWith('{')) {
    const jwk = JSON.parse(text);
    const crv = jwk.crv || preferredCurve;
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: crv },
      true,
      ['verify']
    );
    const spki = await crypto.subtle.exportKey('spki', key);
    return {
      key,
      curve: crv,
      ownerLabel: 'JWK importada',
      displayText: arrayBufferToPem(spki, 'PUBLIC KEY'),
      sourceNote: `Llave JWK (${crv}) importada`
    };
  }

  // 4. Formato PEM estándar (SPKI)
  const pemMatch = text.match(/-----BEGIN [^-]*PUBLIC KEY-----[\s\S]+?-----END [^-]*PUBLIC KEY-----/);
  const pemBlock = pemMatch ? pemMatch[0] : text;
  const spkiBuf = pemToArrayBuffer(pemBlock);

  for (const crv of [preferredCurve, 'P-256', 'P-384', 'P-521']) {
    try {
      const key = await crypto.subtle.importKey(
        'spki',
        spkiBuf,
        { name: 'ECDSA', namedCurve: crv },
        true,
        ['verify']
      );
      return {
        key,
        curve: crv,
        ownerLabel: 'PEM SPKI',
        displayText: pemBlock,
        sourceNote: `Llave PEM SPKI (${crv}) importada`
      };
    } catch (_) {
      // Probar siguiente curva
    }
  }

  throw new Error('Formato de llave pública no reconocido. Usa .pub (ECDSA), .pem (SPKI) o JWK.');
}

// --- Sincronización de interfaz de llaves ---
async function updateKeyInspectorUI() {
  const privCoordsEl = document.getElementById('priv-key-coords');
  const pubCoordsEl = document.getElementById('pub-key-coords');
  const topCurveEl = document.getElementById('topbar-curve-label');
  const verifyKeyLabel = document.getElementById('verify-key-active-label');

  if (topCurveEl && CURVE_PARAMS[state.curve]) {
    topCurveEl.textContent = CURVE_PARAMS[state.curve].label;
  }

  if (verifyKeyLabel) {
    verifyKeyLabel.textContent = `Activa: ${state.keyOwnerLabel} · ${state.curve}`;
  }

  if (state.privateKey) {
    const jwkPriv = await crypto.subtle.exportKey('jwk', state.privateKey);
    const dHex = b64UrlToHex(jwkPriv.d);
    privCoordsEl.innerHTML = `<span class="code-well-label">Escalar privado d (${jwkPriv.crv})</span><code>0x${dHex}</code>`;
  } else {
    privCoordsEl.innerHTML = `<span class="code-well-label">Escalar privado d</span><code>Sin llave privada cargada (modo solo verificación)</code>`;
  }

  if (state.publicKey) {
    const jwkPub = await crypto.subtle.exportKey('jwk', state.publicKey);
    const qxHex = b64UrlToHex(jwkPub.x);
    const qyHex = b64UrlToHex(jwkPub.y);
    pubCoordsEl.innerHTML =
      `<span class="code-well-label">Punto público Q = (Qx, Qy) en ${jwkPub.crv}</span>` +
      `<code>Qx: 0x${qxHex}<br>Qy: 0x${qyHex}</code>`;
  }
}

async function loadGabrielDefaultKeys() {
  state.curve = 'P-256';
  state.keyOwnerLabel = 'Jaime Gabriel';
  document.getElementById('curve-select').value = 'P-256';

  const privBuf = pemToArrayBuffer(GABRIEL_ECDSA.privPem);
  const pubBuf = pemToArrayBuffer(GABRIEL_ECDSA.pubPem);

  state.privateKey = await crypto.subtle.importKey(
    'pkcs8',
    privBuf,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign']
  );

  state.publicKey = await crypto.subtle.importKey(
    'spki',
    pubBuf,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify']
  );

  document.getElementById('priv-key-pem').value = GABRIEL_ECDSA.privPem;
  document.getElementById('pub-key-pem').value = `${GABRIEL_ECDSA.pubSsh}\n\n${GABRIEL_ECDSA.pubPem}`;

  await updateKeyInspectorUI();
  await updateSignDocDigest();
}

async function generateNewKeyPair(curve) {
  state.curve = curve;
  state.keyOwnerLabel = 'Par local';
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: curve },
    true,
    ['sign', 'verify']
  );
  state.privateKey = pair.privateKey;
  state.publicKey = pair.publicKey;

  const privPkcs8 = await crypto.subtle.exportKey('pkcs8', state.privateKey);
  const pubSpki = await crypto.subtle.exportKey('spki', state.publicKey);

  document.getElementById('priv-key-pem').value = arrayBufferToPem(privPkcs8, 'PRIVATE KEY');
  document.getElementById('pub-key-pem').value = arrayBufferToPem(pubSpki, 'PUBLIC KEY');

  const statusEl = document.getElementById('web-fetch-status');
  statusEl.className = 'notice-line';
  statusEl.textContent = `Nuevo par ECDSA (${curve}) generado localmente con Web Crypto CSPRNG.`;

  markSignDirty();
  await updateKeyInspectorUI();
  await signCurrentDocument();
}

// --- Descarga e importación de llave pública Web ---
async function fetchPublicKeyFromWeb(customUrl) {
  const urlInput = document.getElementById('web-key-url');
  const verifyUrlInput = document.getElementById('verify-web-key-url');
  const statusEl = document.getElementById('web-fetch-status');
  const verifyKeyLabel = document.getElementById('verify-key-active-label');

  const url = (customUrl !== undefined ? customUrl : urlInput.value).trim();
  urlInput.value = url;
  verifyUrlInput.value = url;

  if (!url) {
    statusEl.className = 'notice-line invalid';
    statusEl.textContent = 'Ingresa una URL válida de llave pública.';
    return false;
  }

  statusEl.className = 'notice-line';
  statusEl.textContent = `Descargando llave pública desde ${url} ...`;
  verifyKeyLabel.textContent = 'Descargando llave Web...';

  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const rawKeyText = await response.text();

    const parsed = await parseUniversalPublicKey(rawKeyText, state.curve);
    state.publicKey = parsed.key;
    state.curve = parsed.curve;
    state.keyOwnerLabel = parsed.ownerLabel;
    document.getElementById('curve-select').value = parsed.curve;
    document.getElementById('pub-key-pem').value = parsed.displayText;

    await updateKeyInspectorUI();

    statusEl.className = 'notice-line valid';
    statusEl.textContent = `Llave descargada desde Web (${parsed.sourceNote}).`;
    verifyKeyLabel.className = 'pill pos';
    return true;
  } catch (err) {
    statusEl.className = 'notice-line invalid';
    statusEl.textContent = `No se pudo descargar desde la URL (${err.message}). Verifica CORS o importa el archivo .pub descargado.`;
    verifyKeyLabel.className = 'pill neg';
    verifyKeyLabel.textContent = 'Error al cargar URL';
    return false;
  }
}

async function importPublicKeyFile(file) {
  if (!file) return false;
  const text = await file.text();
  const parsed = await parseUniversalPublicKey(text, state.curve);
  state.publicKey = parsed.key;
  state.curve = parsed.curve;
  state.keyOwnerLabel = file.name;
  document.getElementById('curve-select').value = parsed.curve;
  document.getElementById('pub-key-pem').value = parsed.displayText;
  await updateKeyInspectorUI();

  const statusEl = document.getElementById('web-fetch-status');
  statusEl.className = 'notice-line valid';
  statusEl.textContent = `Archivo "${file.name}" importado (${parsed.sourceNote}).`;

  const verifyKeyLabel = document.getElementById('verify-key-active-label');
  verifyKeyLabel.className = 'pill pos';
  return true;
}

// --- Manejo de bytes y nombres del documento ---
function getDesiredSignFilename() {
  const input = document.getElementById('sign-filename-input');
  const clean = (input ? input.value : '').trim();
  return clean || 'documento_firmado.txt';
}

function getSignDocumentBytes() {
  if (state.signFileBuffer) return state.signFileBuffer;
  const text = document.getElementById('sign-doc-text').value;
  return new TextEncoder().encode(text).buffer;
}

function getVerifyDocumentBytes() {
  if (state.verifyFileBuffer) return state.verifyFileBuffer;
  const text = document.getElementById('verify-doc-text').value;
  return new TextEncoder().encode(text).buffer;
}

function updateShareFileLabels() {
  const fileName = state.isDirty ? getDesiredSignFilename() : (state.lastSignedName || getDesiredSignFilename());
  const docBytesLen = state.lastSignedBuffer ? state.lastSignedBuffer.byteLength : getSignDocumentBytes().byteLength;
  const sigBytesLen = CURVE_PARAMS[state.curve].coordBytes * 2;

  document.getElementById('dl-doc-name-label').textContent = fileName;
  document.getElementById('dl-doc-size-label').textContent = `Documento exacto · ${formatBytes(docBytesLen)}`;
  document.getElementById('dl-sig-name-label').textContent = `${fileName}.sig`;
  document.getElementById('dl-sig-size-label').textContent = `Firma ECDSA · ${sigBytesLen} bytes (${sigBytesLen * 2} hex)`;
}

function markSignDirty() {
  state.isDirty = true;
  const pill = document.getElementById('sign-status-pill');
  if (pill) {
    pill.className = 'pill warn';
    pill.innerHTML = `<span class="pill-dot"></span><span>Cambios sin firmar</span>`;
  }
  updateShareFileLabels();
}

async function updateSignDocDigest() {
  const docBytes = getSignDocumentBytes();
  const hashName = CURVE_PARAMS[state.curve].hash;
  const digestBuf = await crypto.subtle.digest(hashName, docBytes);
  const digestHex = bufToHex(digestBuf);

  document.getElementById('sign-bytes-val').textContent = formatBytes(docBytes.byteLength);
  document.getElementById('sign-hash-val').textContent = `0x${digestHex}`;
  return { docBytes, digestHex, hashName };
}

// --- Firma ECDSA ---
async function signCurrentDocument() {
  try {
    const privText = document.getElementById('priv-key-pem').value.trim();
    if (privText) {
      const privBuf = pemToArrayBuffer(privText);
      state.privateKey = await crypto.subtle.importKey(
        'pkcs8',
        privBuf,
        { name: 'ECDSA', namedCurve: state.curve },
        true,
        ['sign']
      );
    }

    if (!state.privateKey) {
      alert('Carga o genera una llave privada ECDSA en la sección "Llaves y Web" para firmar.');
      return false;
    }

    const fileName = getDesiredSignFilename();
    state.signFileName = fileName;

    const { docBytes, digestHex, hashName } = await updateSignDocDigest();
    const coordBytes = CURVE_PARAMS[state.curve].coordBytes;

    const sigBuffer = await crypto.subtle.sign(
      { name: 'ECDSA', hash: { name: hashName } },
      state.privateKey,
      docBytes
    );

    const sigHex = bufToHex(sigBuffer);
    const sigB64 = bufToBase64(sigBuffer);
    const rHex = sigHex.slice(0, coordBytes * 2);
    const sHex = sigHex.slice(coordBytes * 2);

    // Guardar instantánea exacta de los bytes firmados y su firma para descarga segura
    state.lastSignedBuffer = docBytes.slice(0);
    state.lastSignedName = fileName;
    state.lastSignatureHex = sigHex;
    state.lastSignatureBase64 = sigB64;
    state.isDirty = false;

    document.getElementById('sig-r-val').textContent = `0x${rHex}`;
    document.getElementById('sig-s-val').textContent = `0x${sHex}`;
    document.getElementById('sign-output-hex').value = sigHex;

    const pill = document.getElementById('sign-status-pill');
    pill.className = 'pill pos';
    pill.innerHTML = `<span class="pill-dot"></span><span>Firmado · ${state.curve}</span>`;

    updateShareFileLabels();

    const logEl = document.getElementById('sign-math-log');
    logEl.innerHTML = `
      <div class="step-line"><strong>Documento firmado:</strong> "${fileName}" (${formatBytes(docBytes.byteLength)})</div>
      <div class="step-line"><strong>Resumen e = ${hashName}(M):</strong> 0x${digestHex}</div>
      <div class="step-line"><strong>Nonce efímero CSPRNG k &isin; [1, n-1]:</strong> Punto R = k &middot; G = (x₁, y₁) en ${state.curve}</div>
      <div class="step-line"><span class="hl-pos">Componente r = x₁ mod n (${coordBytes} bytes):</span> 0x${rHex}</div>
      <div class="step-line"><span class="hl-pos">Componente s = k⁻¹(e + d&middot;r) mod n (${coordBytes} bytes):</span> 0x${sHex}</div>
      <div class="step-line"><strong>Codificación Base64:</strong> ${sigB64}</div>
    `;
    return true;
  } catch (err) {
    alert('Error al firmar documento: ' + err.message);
    return false;
  }
}

// --- Verificación ECDSA ---
async function verifyCurrentDocument() {
  const verdictBox = document.getElementById('verify-verdict-box');
  const verdictTitle = document.getElementById('verify-verdict-title');
  const verdictSub = document.getElementById('verify-verdict-sub');
  const verdictPill = document.getElementById('verify-verdict-pill');
  const stripAuth = document.getElementById('strip-auth-val');
  const stripHash = document.getElementById('strip-hash-val');
  const stripEq = document.getElementById('strip-eq-val');
  const logEl = document.getElementById('verify-math-log');

  try {
    const pubText = document.getElementById('pub-key-pem').value.trim();
    if (pubText) {
      const parsed = await parseUniversalPublicKey(pubText, state.curve);
      state.publicKey = parsed.key;
      state.curve = parsed.curve;
      await updateKeyInspectorUI();
    }

    if (!state.publicKey) {
      verdictBox.className = 'verdict-box invalid';
      verdictTitle.textContent = 'Sin llave pública activa';
      verdictSub.textContent = 'Carga la llave pública del autor desde su URL Web o sube su archivo .pub / .pem.';
      verdictPill.className = 'pill neg';
      verdictPill.textContent = 'Falta llave';
      return;
    }

    const sigRaw = document.getElementById('verify-sig-input').value.trim();
    if (!sigRaw) {
      verdictBox.className = 'verdict-box invalid';
      verdictTitle.textContent = 'Falta la firma digital (.sig)';
      verdictSub.textContent = 'Sube el archivo .sig recibido o pega la cadena hexadecimal / Base64.';
      verdictPill.className = 'pill neg';
      verdictPill.textContent = 'Falta firma';
      return;
    }

    const coordBytes = CURVE_PARAMS[state.curve].coordBytes;
    const hashName = CURVE_PARAMS[state.curve].hash;
    const nHex = CURVE_PARAMS[state.curve].nHex;

    let sigBuffer;
    if (sigRaw.startsWith('{')) {
      const pkg = JSON.parse(sigRaw);
      sigBuffer = hexToBuf(pkg.signatureHex || (pkg.r + pkg.s));
    } else if (/^[0-9a-fA-F\s]+$/.test(sigRaw)) {
      sigBuffer = hexToBuf(sigRaw);
    } else {
      sigBuffer = base64ToBuf(sigRaw);
    }

    sigBuffer = normalizeSignatureToP1363(sigBuffer, coordBytes);
    const sigHex = bufToHex(sigBuffer);
    const rHex = sigHex.slice(0, coordBytes * 2);

    const docBytes = getVerifyDocumentBytes();
    const digestBuf = await crypto.subtle.digest(hashName, docBytes);
    const digestHex = bufToHex(digestBuf);

    const isValid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: { name: hashName } },
      state.publicKey,
      sigBuffer,
      docBytes
    );

    const jwkPub = await crypto.subtle.exportKey('jwk', state.publicKey);
    const qxHex = b64UrlToHex(jwkPub.x);

    if (isValid) {
      verdictBox.className = 'verdict-box valid';
      verdictTitle.textContent = 'Firma ECDSA válida: documento íntegro y auténtico';
      verdictSub.textContent = `Los ${formatBytes(docBytes.byteLength)} coinciden bit a bit con la firma generada por la llave privada asociada a ${state.keyOwnerLabel} (${state.curve}).`;
      verdictPill.className = 'pill pos';
      verdictPill.innerHTML = `<span class="pill-dot"></span><span>Auténtica</span>`;

      stripAuth.className = 'strip-val num pos';
      stripAuth.textContent = `Verificada (${state.curve})`;
      stripHash.className = 'strip-val num pos';
      stripHash.textContent = `${hashName} íntegro (${formatBytes(docBytes.byteLength)})`;
      stripEq.className = 'strip-val num pos';
      stripEq.textContent = `v ≡ r (0x${rHex.slice(0, 12)}…)`;

      logEl.innerHTML = `
        <div class="step-line"><strong>Verificación de intervalo:</strong> r, s &isin; [1, n-1] con n = 0x${nHex.slice(0, 24)}… &rarr; cumplido</div>
        <div class="step-line"><strong>Resumen del documento recibido e = ${hashName}(M'):</strong> 0x${digestHex}</div>
        <div class="step-line"><strong>Inverso modular:</strong> w = s⁻¹ mod n &bull; u₁ = (e &middot; w) mod n &bull; u₂ = (r &middot; w) mod n</div>
        <div class="step-line"><strong>Punto de verificación en ${state.curve}:</strong> (x₁, y₁) = u₁&middot;G + u₂&middot;Q (Qx = 0x${qxHex.slice(0, 24)}…)</div>
        <div class="step-line"><span class="hl-pos">Igualdad confirmada:</span> v = x₁ mod n = 0x${rHex} &equiv; r</div>
      `;
    } else {
      verdictBox.className = 'verdict-box invalid';
      verdictTitle.textContent = 'Firma ECDSA inválida: verificación rechazada';
      verdictSub.textContent = 'El documento fue modificado después de firmarse, la firma (.sig) está alterada o la llave pública no corresponde al firmante.';
      verdictPill.className = 'pill neg';
      verdictPill.innerHTML = `<span class="pill-dot"></span><span>Rechazada</span>`;

      stripAuth.className = 'strip-val num neg';
      stripAuth.textContent = 'No coincide';
      stripHash.className = 'strip-val num neg';
      stripHash.textContent = `0x${digestHex.slice(0, 14)}…`;
      stripEq.className = 'strip-val num neg';
      stripEq.textContent = 'v ≠ r';

      logEl.innerHTML = `
        <div class="step-line"><strong>Resumen calculado del documento recibido e = ${hashName}(M'):</strong> 0x${digestHex}</div>
        <div class="step-line"><span class="hl-neg">Componente r esperado en la firma:</span> 0x${rHex}</div>
        <div class="step-line"><span class="hl-neg">Resultado en curva ${state.curve}:</span> v = x₁ mod n &ne; r (integridad o autoría inválida)</div>
      `;
    }
  } catch (err) {
    verdictBox.className = 'verdict-box invalid';
    verdictTitle.textContent = 'Error de formato al verificar';
    verdictSub.textContent = err.message;
    verdictPill.className = 'pill neg';
    verdictPill.textContent = 'Error';
  }
}

// --- Descarga exacta de archivos (preserva bytes crudos) ---
function downloadRawBytes(bufferOrUint8, filename, mime = 'application/octet-stream') {
  const part = bufferOrUint8 instanceof ArrayBuffer ? new Uint8Array(bufferOrUint8) : bufferOrUint8;
  const blob = new Blob([part], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadTextFile(text, filename, mime = 'text/plain;charset=utf-8') {
  downloadRawBytes(new TextEncoder().encode(text), filename, mime);
}

async function ensureSignedBeforeDownload() {
  if (state.isDirty || !state.lastSignedBuffer || !state.lastSignatureHex) {
    return await signCurrentDocument();
  }
  // Permitir actualizar el nombre si el usuario solo cambió el campo de nombre
  state.lastSignedName = getDesiredSignFilename();
  updateShareFileLabels();
  return true;
}

// --- Carga de archivos (Click + Drag & Drop) ---
async function loadSignFile(file) {
  if (!file) return;
  state.signFileBuffer = await file.arrayBuffer();
  state.signFileName = file.name;
  document.getElementById('sign-filename-input').value = file.name;

  const pill = document.getElementById('sign-file-pill');
  pill.className = 'pill pos';
  pill.textContent = `${file.name} (${formatBytes(file.size)})`;

  const signTextEl = document.getElementById('sign-doc-text');
  try {
    const preview = new TextDecoder('utf-8', { fatal: true }).decode(state.signFileBuffer.slice(0, 4096));
    signTextEl.value = preview;
  } catch (_) {
    signTextEl.value = `[Archivo binario cargado: ${file.name} · ${formatBytes(file.size)}. La firma se calcula sobre sus bytes originales]`;
  }
  signTextEl.readOnly = true;

  await signCurrentDocument();
}

async function loadVerifyDocFile(file) {
  if (!file) return;
  state.verifyFileBuffer = await file.arrayBuffer();
  state.verifyFileName = file.name;

  const pill = document.getElementById('verify-file-pill');
  pill.className = 'pill pos';
  pill.textContent = `${file.name} (${formatBytes(file.size)})`;

  const verifyTextEl = document.getElementById('verify-doc-text');
  try {
    verifyTextEl.value = new TextDecoder('utf-8', { fatal: true }).decode(state.verifyFileBuffer.slice(0, 4096));
  } catch (_) {
    verifyTextEl.value = `[Archivo binario a verificar: ${file.name} · ${formatBytes(file.size)}]`;
  }
}

async function loadVerifySigFile(file) {
  if (!file) return;
  const text = (await file.text()).trim();
  document.getElementById('verify-sig-input').value = text;
  const sigPill = document.getElementById('verify-sig-pill');
  if (sigPill) {
    sigPill.className = 'pill pos';
    sigPill.textContent = file.name;
  }
}

async function handleVerifyFileBatch(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  let docLoaded = false;
  let sigLoaded = false;

  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.sig') || lower.endsWith('.ecdsa.json')) {
      await loadVerifySigFile(f);
      sigLoaded = true;
    } else {
      await loadVerifyDocFile(f);
      docLoaded = true;
    }
  }

  if ((docLoaded || sigLoaded) && document.getElementById('verify-sig-input').value.trim()) {
    await verifyCurrentDocument();
  }
}

function attachDropzone(zoneEl, onFiles) {
  if (!zoneEl) return;
  ['dragenter', 'dragover'].forEach((evtName) => {
    zoneEl.addEventListener(evtName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evtName) => {
    zoneEl.addEventListener(evtName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.remove('dragover');
    });
  });
  zoneEl.addEventListener('drop', async (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      await onFiles(files);
    }
  });
}

// --- Inicialización de eventos ---
window.addEventListener('DOMContentLoaded', async () => {
  // Ruta inicial desde hash si existe
  const initialHash = (window.location.hash || '').replace('#', '');
  if (['firmar', 'verificar', 'llaves', 'diagrama'].includes(initialHash)) {
    switchView(initialHash);
  }

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelector('.brand-mark').addEventListener('click', (e) => {
    e.preventDefault();
    switchView('firmar');
  });

  document.getElementById('btn-menu-toggle').addEventListener('click', () => {
    document.getElementById('app-sidebar').classList.toggle('open');
  });

  const signTextEl = document.getElementById('sign-doc-text');
  const verifyTextEl = document.getElementById('verify-doc-text');
  verifyTextEl.value = signTextEl.value;

  await loadGabrielDefaultKeys();
  await signCurrentDocument();
  document.getElementById('verify-sig-input').value = state.lastSignatureHex;

  // --- Eventos de Llaves y Web ---
  document.getElementById('curve-select').addEventListener('change', async (e) => {
    await generateNewKeyPair(e.target.value);
  });

  document.getElementById('btn-restore-gabriel').addEventListener('click', async () => {
    document.getElementById('web-key-url').value = GABRIEL_WEB_KEY_URL;
    document.getElementById('verify-web-key-url').value = GABRIEL_WEB_KEY_URL;
    await loadGabrielDefaultKeys();
    await signCurrentDocument();
    const statusEl = document.getElementById('web-fetch-status');
    statusEl.className = 'notice-line valid';
    statusEl.textContent = 'Llaves ECDSA P-256 de Jaime Gabriel Hernández García restauradas.';
  });

  document.getElementById('btn-generate-keys').addEventListener('click', async () => {
    const crv = document.getElementById('curve-select').value;
    await generateNewKeyPair(crv);
  });

  // Sincronizar ambos campos de URL Web
  const webUrlEl = document.getElementById('web-key-url');
  const verifyWebUrlEl = document.getElementById('verify-web-key-url');
  webUrlEl.addEventListener('input', () => {
    verifyWebUrlEl.value = webUrlEl.value;
  });
  verifyWebUrlEl.addEventListener('input', () => {
    webUrlEl.value = verifyWebUrlEl.value;
  });

  document.getElementById('btn-fetch-web-key').addEventListener('click', async () => {
    await fetchPublicKeyFromWeb(webUrlEl.value);
  });

  document.getElementById('btn-verify-fetch-key').addEventListener('click', async () => {
    await fetchPublicKeyFromWeb(verifyWebUrlEl.value);
  });

  document.getElementById('input-pub-file').addEventListener('change', async (e) => {
    try {
      await importPublicKeyFile(e.target.files[0]);
    } catch (err) {
      alert('Error al importar llave pública: ' + err.message);
    }
  });

  document.getElementById('verify-pub-file-input').addEventListener('change', async (e) => {
    try {
      const ok = await importPublicKeyFile(e.target.files[0]);
      if (ok && document.getElementById('verify-sig-input').value.trim()) {
        await verifyCurrentDocument();
      }
    } catch (err) {
      alert('Error al importar llave pública: ' + err.message);
    }
  });

  document.getElementById('input-priv-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = (await file.text()).trim();
    document.getElementById('priv-key-pem').value = text;
    try {
      const privBuf = pemToArrayBuffer(text);
      state.privateKey = await crypto.subtle.importKey(
        'pkcs8',
        privBuf,
        { name: 'ECDSA', namedCurve: state.curve },
        true,
        ['sign']
      );
      markSignDirty();
      await updateKeyInspectorUI();
    } catch (err) {
      alert('No se pudo importar llave privada PKCS#8: ' + err.message);
    }
  });

  document.getElementById('btn-dl-priv').addEventListener('click', () => {
    const pem = document.getElementById('priv-key-pem').value.trim();
    if (pem) downloadTextFile(pem, 'ecdsa_private_key.pem', 'application/x-pem-file');
  });

  document.getElementById('btn-copy-pub').addEventListener('click', async () => {
    const text = document.getElementById('pub-key-pem').value;
    await navigator.clipboard.writeText(text);
    const btn = document.getElementById('btn-copy-pub');
    btn.textContent = 'Copiada';
    setTimeout(() => (btn.textContent = 'Copiar pública'), 1400);
  });

  // --- Eventos de Firma y Descarga (WhatsApp) ---
  const signFileInput = document.getElementById('sign-file-input');
  signFileInput.addEventListener('change', async (e) => {
    await loadSignFile(e.target.files[0]);
  });

  attachDropzone(document.getElementById('sign-dropzone'), async (files) => {
    await loadSignFile(files[0]);
  });

  document.getElementById('btn-clear-sign-file').addEventListener('click', async () => {
    state.signFileBuffer = null;
    state.signFileName = 'documento_firmado.txt';
    signFileInput.value = '';
    signTextEl.readOnly = false;
    document.getElementById('sign-filename-input').value = 'documento_firmado.txt';
    const pill = document.getElementById('sign-file-pill');
    pill.className = 'pill';
    pill.textContent = 'Texto manual';
    markSignDirty();
    await updateSignDocDigest();
  });

  signTextEl.addEventListener('input', async () => {
    if (state.signFileBuffer) {
      state.signFileBuffer = null;
      signTextEl.readOnly = false;
      const pill = document.getElementById('sign-file-pill');
      pill.className = 'pill';
      pill.textContent = 'Texto manual';
    }
    markSignDirty();
    await updateSignDocDigest();
  });

  document.getElementById('sign-filename-input').addEventListener('input', () => {
    state.signFileName = getDesiredSignFilename();
    if (!state.isDirty) {
      state.lastSignedName = state.signFileName;
    }
    updateShareFileLabels();
  });

  document.getElementById('btn-sign-doc').addEventListener('click', async () => {
    await signCurrentDocument();
  });

  // Descargar solo el documento firmado (bytes exactos)
  document.getElementById('btn-dl-doc').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;
    downloadRawBytes(state.lastSignedBuffer, state.lastSignedName);
  });

  // Descargar solo la firma (.sig)
  document.getElementById('btn-dl-sig').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;
    downloadTextFile(state.lastSignatureHex, `${state.lastSignedName}.sig`);
  });

  // Descargar ambos (Documento + .sig) en 1 clic para enviar por WhatsApp
  document.getElementById('btn-dl-both').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;
    downloadRawBytes(state.lastSignedBuffer, state.lastSignedName);
    setTimeout(() => {
      downloadTextFile(state.lastSignatureHex, `${state.lastSignedName}.sig`);
    }, 240);
  });

  // Copiar firma en Hex
  document.getElementById('btn-copy-sig').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;
    await navigator.clipboard.writeText(state.lastSignatureHex);
    const btn = document.getElementById('btn-copy-sig');
    btn.textContent = 'Copiada';
    setTimeout(() => (btn.textContent = 'Copiar Hex'), 1400);
  });

  // Descargar paquete JSON
  document.getElementById('btn-dl-bundle').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;
    const hashName = CURVE_PARAMS[state.curve].hash;
    const digestBuf = await crypto.subtle.digest(hashName, state.lastSignedBuffer);
    const digestHex = bufToHex(digestBuf);
    const coordBytes = CURVE_PARAMS[state.curve].coordBytes;

    const bundle = {
      algorithm: 'ECDSA',
      curve: state.curve,
      hash: hashName,
      author: 'Jaime Gabriel Hernández García',
      publicKeyUrl: document.getElementById('web-key-url').value.trim(),
      fileName: state.lastSignedName,
      byteLength: state.lastSignedBuffer.byteLength,
      digestHex,
      r: state.lastSignatureHex.slice(0, coordBytes * 2),
      s: state.lastSignatureHex.slice(coordBytes * 2),
      signatureHex: state.lastSignatureHex,
      signatureBase64: state.lastSignatureBase64,
      timestamp: new Date().toISOString()
    };
    downloadTextFile(JSON.stringify(bundle, null, 2), `${state.lastSignedName}.ecdsa.json`, 'application/json');
  });

  // Enviar documento exacto y firma al Verificador y cambiar de vista
  document.getElementById('btn-send-to-verify').addEventListener('click', async () => {
    const ok = await ensureSignedBeforeDownload();
    if (!ok) return;

    if (state.signFileBuffer) {
      state.verifyFileBuffer = state.lastSignedBuffer.slice(0);
      state.verifyFileName = state.lastSignedName;
      const pill = document.getElementById('verify-file-pill');
      pill.className = 'pill pos';
      pill.textContent = `${state.verifyFileName} (${formatBytes(state.verifyFileBuffer.byteLength)})`;
      verifyTextEl.value = signTextEl.value;
    } else {
      state.verifyFileBuffer = null;
      state.verifyFileName = state.lastSignedName;
      verifyTextEl.value = new TextDecoder().decode(state.lastSignedBuffer);
      const pill = document.getElementById('verify-file-pill');
      pill.className = 'pill';
      pill.textContent = 'Texto sincronizado';
    }

    document.getElementById('verify-sig-input').value = state.lastSignatureHex;
    const sigPill = document.getElementById('verify-sig-pill');
    sigPill.className = 'pill pos';
    sigPill.textContent = `${state.lastSignedName}.sig`;

    switchView('verificar');
    await verifyCurrentDocument();
  });

  // --- Eventos de Verificación ---
  document.getElementById('verify-file-input').addEventListener('change', async (e) => {
    await handleVerifyFileBatch(e.target.files);
  });

  attachDropzone(document.getElementById('verify-dropzone'), async (files) => {
    await handleVerifyFileBatch(files);
  });

  const verifySigFileInput = document.getElementById('verify-sig-file');
  verifySigFileInput.addEventListener('change', async (e) => {
    await loadVerifySigFile(e.target.files[0]);
    await verifyCurrentDocument();
  });

  const verifySigDropzone = document.getElementById('verify-sig-dropzone');
  verifySigDropzone.addEventListener('click', () => verifySigFileInput.click());
  attachDropzone(verifySigDropzone, async (files) => {
    await handleVerifyFileBatch(files);
  });

  verifyTextEl.addEventListener('input', () => {
    state.verifyFileBuffer = null;
    const pill = document.getElementById('verify-file-pill');
    pill.className = 'pill warn';
    pill.textContent = 'Texto editado';
  });

  document.getElementById('btn-tamper-doc').addEventListener('click', async () => {
    if (state.verifyFileBuffer) {
      const copy = new Uint8Array(state.verifyFileBuffer.slice(0));
      if (copy.length > 0) copy[0] ^= 0x01;
      state.verifyFileBuffer = copy.buffer;
      const pill = document.getElementById('verify-file-pill');
      pill.className = 'pill neg';
      pill.textContent = `Alterado (1 byte): ${state.verifyFileName}`;
    } else {
      verifyTextEl.value = verifyTextEl.value + ' ';
      const pill = document.getElementById('verify-file-pill');
      pill.className = 'pill neg';
      pill.textContent = 'Texto alterado (1 byte)';
    }
    await verifyCurrentDocument();
  });

  document.getElementById('btn-verify-doc').addEventListener('click', async () => {
    await verifyCurrentDocument();
  });

  document.getElementById('btn-verify-from-web').addEventListener('click', async () => {
    const ok = await fetchPublicKeyFromWeb(verifyWebUrlEl.value);
    if (ok) await verifyCurrentDocument();
  });
});
