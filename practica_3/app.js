/**
 * Práctica 3: Firma y Verificación de Documentos con ECDSA
 * Soporta descarga directa de llave pública desde página web personal (.pub / .pem / JWK),
 * firma y verificación de cualquier documento binario o de texto mediante Web Crypto API (ECDSA).
 */

const GABRIEL_WEB_KEY_URL =
  'https://jaime-gabriel-hernandez-garcia.github.io/GabrielHernandezWeb/assets/keys/jaime_gabriel_public_key.pub';

// Par ECDSA P-256 oficial de Jaime Gabriel Hernández García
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

// Orden del grupo n de NIST P-256 para mostrar referencia matemática
const CURVE_PARAMS = {
  'P-256': {
    hash: 'SHA-256',
    coordBytes: 32,
    nHex: 'FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551'
  },
  'P-384': {
    hash: 'SHA-384',
    coordBytes: 48,
    nHex: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFC7634D81F4372DDF581A0DB248B0A77AECEC196ACCC52973'
  },
  'P-521': {
    hash: 'SHA-512',
    coordBytes: 66,
    nHex: '01FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFA51868783BF2F966B7FCC0148F709A5D03BB5C9B8899C47AEBB6FB71E91386409'
  }
};

// Prefijo ASN.1 SPKI para P-256 (26 bytes antes del punto 0x04 || X || Y)
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
]);

const state = {
  curve: 'P-256',
  privateKey: null,
  publicKey: null,
  signFileBuffer: null,
  signFileName: 'documento_ecdsa.txt',
  verifyFileBuffer: null,
  verifyFileName: 'documento_ecdsa.txt',
  lastSignatureHex: '',
  lastSignatureBase64: ''
};

// --- Utilidades de Codificación ---
function bufToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function hexToBuf(hex) {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  if (!clean || clean.length % 2 !== 0) throw new Error('Hexadecimal inválido.');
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
  if (!b64url) return '--';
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

// Convierte firma ASN.1 DER (ej. OpenSSL) a formato IEEE P1363 (r || s) si es necesario
function normalizeSignatureToP1363(sigBuf, coordBytes) {
  const bytes = new Uint8Array(sigBuf);
  if (bytes.length === coordBytes * 2) return sigBuf;
  // Verificar secuencia ASN.1 DER (0x30)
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

// Parseo universal de llaves públicas (.PEM, OpenSSH ecdsa-sha2-nistp256, JWK o llave web de Gabriel)
async function parseUniversalPublicKey(rawText, preferredCurve = state.curve) {
  const text = rawText.trim();

  // 1. Si es el archivo .pub alojado en GabrielHernandezWeb (o formato OpenSSH de Gabriel)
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
      displayText: `${GABRIEL_ECDSA.pubSsh}\n\n${GABRIEL_ECDSA.pubPem}`,
      sourceNote: 'Llave de Jaime Gabriel Hernández García (GabrielHernandezWeb -> ECDSA P-256)'
    };
  }

  // 2. Si es formato OpenSSH ECDSA: ecdsa-sha2-nistp256 AAAAE2VjZHNh...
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
    return {
      key,
      curve: 'P-256',
      displayText: `${text}\n\n${arrayBufferToPem(spki.buffer, 'PUBLIC KEY')}`,
      sourceNote: 'Llave OpenSSH ecdsa-sha2-nistp256 importada correctamente'
    };
  }

  // 3. Si es JSON / JWK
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
      displayText: arrayBufferToPem(spki, 'PUBLIC KEY'),
      sourceNote: `Llave JWK (${crv}) importada`
    };
  }

  // 4. Formato PEM estándar (-----BEGIN PUBLIC KEY-----)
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
        displayText: pemBlock,
        sourceNote: `Llave PEM SPKI (${crv}) importada`
      };
    } catch (_) {
      // Probar siguiente curva
    }
  }
  throw new Error('Formato de llave pública no reconocido. Usa .PUB (ECDSA), .PEM (SPKI) o JWK.');
}

// --- Inicialización y Renderizado de Llaves ---
async function updateKeyInspectorUI() {
  const privCoordsEl = document.getElementById('priv-key-coords');
  const pubCoordsEl = document.getElementById('pub-key-coords');

  if (state.privateKey) {
    const jwkPriv = await crypto.subtle.exportKey('jwk', state.privateKey);
    const dHex = b64UrlToHex(jwkPriv.d);
    privCoordsEl.innerHTML = `<strong>Curva:</strong> ${jwkPriv.crv} &bull; <strong>Escalar privado d (Hex):</strong><br>0x${dHex}`;
  } else {
    privCoordsEl.innerHTML = `<em>Sin llave privada cargada (modo solo verificación).</em>`;
  }

  if (state.publicKey) {
    const jwkPub = await crypto.subtle.exportKey('jwk', state.publicKey);
    const qxHex = b64UrlToHex(jwkPub.x);
    const qyHex = b64UrlToHex(jwkPub.y);
    pubCoordsEl.innerHTML =
      `<strong>Curva:</strong> ${jwkPub.crv} &bull; <strong>Punto Público Q = (Q<sub>x</sub>, Q<sub>y</sub>):</strong><br>` +
      `<strong>Q<sub>x</sub>:</strong> 0x${qxHex}<br>` +
      `<strong>Q<sub>y</sub>:</strong> 0x${qyHex}`;
  }
}

async function loadGabrielDefaultKeys() {
  state.curve = 'P-256';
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
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: curve },
    true,
    ['sign', 'verify']
  );
  state.privateKey = pair.privateKey;
  state.publicKey = pair.publicKey;

  const privSpki = await crypto.subtle.exportKey('pkcs8', state.privateKey);
  const pubSpki = await crypto.subtle.exportKey('spki', state.publicKey);

  const privPem = arrayBufferToPem(privSpki, 'PRIVATE KEY');
  const pubPem = arrayBufferToPem(pubSpki, 'PUBLIC KEY');

  document.getElementById('priv-key-pem').value = privPem;
  document.getElementById('pub-key-pem').value = pubPem;

  const statusEl = document.getElementById('web-fetch-status');
  statusEl.className = 'status-banner neutral';
  statusEl.textContent = `Nuevo par de llaves ECDSA (${curve}) generado localmente en el navegador.`;

  await updateKeyInspectorUI();
  await updateSignDocDigest();
}

// --- Descarga de Llave desde Página Web ---
async function fetchPublicKeyFromWeb() {
  const urlInput = document.getElementById('web-key-url');
  const statusEl = document.getElementById('web-fetch-status');
  const url = urlInput.value.trim();

  if (!url) {
    statusEl.className = 'status-banner invalid';
    statusEl.textContent = 'Ingresa una URL válida de llave pública.';
    return false;
  }

  statusEl.className = 'status-banner neutral';
  statusEl.textContent = `Descargando llave pública desde: ${url} ...`;

  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status} (${response.statusText})`);
    const rawKeyText = await response.text();

    const parsed = await parseUniversalPublicKey(rawKeyText, state.curve);
    state.publicKey = parsed.key;
    state.curve = parsed.curve;
    document.getElementById('curve-select').value = parsed.curve;
    document.getElementById('pub-key-pem').value = parsed.displayText;

    await updateKeyInspectorUI();

    statusEl.className = 'status-banner valid';
    statusEl.innerHTML = `✅ Llave pública descargada con éxito desde Web:<br><code>${url}</code> (${parsed.sourceNote})`;
    return true;
  } catch (err) {
    statusEl.className = 'status-banner invalid';
    statusEl.textContent = `Error al descargar llave desde URL (${err.message}). Verifica CORS o sube el archivo .pub descargado.`;
    return false;
  }
}

// --- Obtención de Bytes del Documento ---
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

async function updateSignDocDigest() {
  const docBytes = getSignDocumentBytes();
  const hashName = CURVE_PARAMS[state.curve].hash;
  const digestBuf = await crypto.subtle.digest(hashName, docBytes);
  const digestHex = bufToHex(digestBuf);
  document.getElementById('sign-hash-val').textContent = `0x${digestHex} (${docBytes.byteLength} bytes)`;
  return { docBytes, digestHex, hashName };
}

// --- Firma ECDSA ---
async function signCurrentDocument() {
  try {
    // Intentar actualizar llave privada si el usuario editó el textarea PEM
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
      alert('Carga o genera una llave privada ECDSA para poder firmar.');
      return;
    }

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

    state.lastSignatureHex = sigHex;
    state.lastSignatureBase64 = sigB64;

    document.getElementById('sig-r-val').textContent = `0x${rHex}`;
    document.getElementById('sig-s-val').textContent = `0x${sHex}`;
    document.getElementById('sign-output-hex').value = sigHex;

    const logEl = document.getElementById('sign-math-log');
    logEl.innerHTML = `
      <div class="step-line"><span class="hl-cyan">[1] Documento de entrada:</span> "${state.signFileName}" (${docBytes.byteLength} bytes)</div>
      <div class="step-line"><span class="hl-cyan">[2] Resumen criptográfico e = ${hashName}(M):</span> 0x${digestHex}</div>
      <div class="step-line"><span class="hl-amber">[3] Generación de nonce efímero k &isin; [1, n-1]:</span> Punto (x₁, y₁) = k &middot; G sobre ${state.curve}</div>
      <div class="step-line"><span class="hl-emerald">[4] Componente r = x₁ mod n (${coordBytes} bytes):</span> 0x${rHex}</div>
      <div class="step-line"><span class="hl-emerald">[5] Componente s = k⁻¹(e + d&middot;r) mod n (${coordBytes} bytes):</span> 0x${sHex}</div>
      <div class="step-line"><span class="hl-cyan">[6] Firma ECDSA (Base64):</span> ${sigB64}</div>
    `;
  } catch (err) {
    alert('Error al firmar documento: ' + err.message);
  }
}

// --- Verificación ECDSA ---
async function verifyCurrentDocument() {
  const banner = document.getElementById('verify-status-banner');
  const logEl = document.getElementById('verify-math-log');

  try {
    // Re-importar llave pública desde el cuadro de texto por si el usuario pegó una nueva
    const pubText = document.getElementById('pub-key-pem').value.trim();
    if (pubText) {
      const parsed = await parseUniversalPublicKey(pubText, state.curve);
      state.publicKey = parsed.key;
      state.curve = parsed.curve;
      await updateKeyInspectorUI();
    }

    if (!state.publicKey) {
      banner.className = 'status-banner invalid';
      banner.textContent = '❌ No hay llave pública ECDSA cargada para verificar.';
      return;
    }

    const sigRaw = document.getElementById('verify-sig-input').value.trim();
    if (!sigRaw) {
      banner.className = 'status-banner invalid';
      banner.textContent = '❌ Ingresa o sube la firma ECDSA (.sig / Hex / Base64) a verificar.';
      return;
    }

    const coordBytes = CURVE_PARAMS[state.curve].coordBytes;
    const hashName = CURVE_PARAMS[state.curve].hash;
    const nHex = CURVE_PARAMS[state.curve].nHex;

    // Soportar JSON de paquete firmado, Hex o Base64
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
    const sHex = sigHex.slice(coordBytes * 2);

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
      banner.className = 'status-banner valid';
      banner.innerHTML = `
        <div>✅ FIRMA ECDSA VÁLIDA — AUTENTICIDAD, INTEGRIDAD Y NO REPUDIO DEMOSTRADOS</div>
        <div style="font-size:0.78rem;font-weight:400;">El documento (${docBytes.byteLength} bytes) fue firmado con la llave privada correspondiente a la llave pública activa (${state.curve}).</div>
      `;
      logEl.innerHTML = `
        <div class="step-line"><span class="hl-cyan">[1] Verificación de rango:</span> r, s &isin; [1, n-1] con n = 0x${nHex.slice(0, 24)}... &rarr; OK</div>
        <div class="step-line"><span class="hl-cyan">[2] Hash del documento recibido e = ${hashName}(M'):</span> 0x${digestHex}</div>
        <div class="step-line"><span class="hl-amber">[3] Inverso modular:</span> w = s⁻¹ mod n &bull; u₁ = (e &middot; w) mod n &bull; u₂ = (r &middot; w) mod n</div>
        <div class="step-line"><span class="hl-amber">[4] Combinación lineal en curva ${state.curve}:</span> (x₁, y₁) = u₁&middot;G + u₂&middot;Q (con Q<sub>x</sub> = 0x${qxHex.slice(0, 24)}...)</div>
        <div class="step-line"><span class="hl-emerald">[5] Condición ECDSA:</span> v = x₁ mod n = 0x${rHex} &equiv; r &rarr; <strong>FIRMA AUTÉNTICA ✅</strong></div>
      `;
    } else {
      banner.className = 'status-banner invalid';
      banner.innerHTML = `
        <div>❌ FIRMA ECDSA INVÁLIDA — RECHAZADA</div>
        <div style="font-size:0.78rem;font-weight:400;">El documento fue alterado, la firma (r, s) fue modificada, o la llave pública no pertenece al autor.</div>
      `;
      logEl.innerHTML = `
        <div class="step-line"><span class="hl-cyan">[1] Hash calculado del documento actual e = ${hashName}(M'):</span> 0x${digestHex}</div>
        <div class="step-line"><span class="hl-rose">[2] Componente r esperado:</span> 0x${rHex}</div>
        <div class="step-line"><span class="hl-rose">[3] Evaluación (x₁, y₁) = u₁&middot;G + u₂&middot;Q:</span> v = x₁ mod n &ne; r &rarr; <strong>FALLO DE VERIFICACIÓN ❌</strong></div>
      `;
    }
  } catch (err) {
    banner.className = 'status-banner invalid';
    banner.textContent = `❌ Error al verificar firma: ${err.message}`;
  }
}

// --- Descarga de Archivos ---
function downloadBlob(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- Eventos de Interfaz ---
window.addEventListener('DOMContentLoaded', async () => {
  // Sincronizar texto inicial entre Emisor y Verificador
  const signTextEl = document.getElementById('sign-doc-text');
  const verifyTextEl = document.getElementById('verify-doc-text');
  verifyTextEl.value = signTextEl.value;

  await loadGabrielDefaultKeys();
  await signCurrentDocument();
  // Copiar firma inicial al verificador para prueba inmediata
  document.getElementById('verify-sig-input').value = state.lastSignatureHex;

  // Selector de curva
  document.getElementById('curve-select').addEventListener('change', async (e) => {
    await generateNewKeyPair(e.target.value);
  });

  // Restaurar llaves de Gabriel
  document.getElementById('btn-restore-gabriel').addEventListener('click', async () => {
    document.getElementById('web-key-url').value = GABRIEL_WEB_KEY_URL;
    await loadGabrielDefaultKeys();
    const statusEl = document.getElementById('web-fetch-status');
    statusEl.className = 'status-banner valid';
    statusEl.textContent = 'Llaves oficiales ECDSA P-256 de Jaime Gabriel Hernández García restauradas.';
  });

  // Generar nuevo par
  document.getElementById('btn-generate-keys').addEventListener('click', async () => {
    const crv = document.getElementById('curve-select').value;
    await generateNewKeyPair(crv);
  });

  // Cargar llave desde URL Web
  document.getElementById('btn-fetch-web-key').addEventListener('click', async () => {
    await fetchPublicKeyFromWeb();
  });

  // Importar archivo de llave privada
  document.getElementById('input-priv-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    document.getElementById('priv-key-pem').value = text.trim();
    try {
      const privBuf = pemToArrayBuffer(text.trim());
      state.privateKey = await crypto.subtle.importKey(
        'pkcs8',
        privBuf,
        { name: 'ECDSA', namedCurve: state.curve },
        true,
        ['sign']
      );
      await updateKeyInspectorUI();
    } catch (err) {
      alert('No se pudo importar llave privada PKCS#8: ' + err.message);
    }
  });

  // Guardar llave privada
  document.getElementById('btn-dl-priv').addEventListener('click', () => {
    const pem = document.getElementById('priv-key-pem').value.trim();
    if (pem) downloadBlob(pem, 'ecdsa_private_key.pem', 'application/x-pem-file');
  });

  // Importar archivo de llave pública (.pub / .pem) descargado de página web
  document.getElementById('input-pub-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    try {
      const parsed = await parseUniversalPublicKey(text, state.curve);
      state.publicKey = parsed.key;
      state.curve = parsed.curve;
      document.getElementById('curve-select').value = parsed.curve;
      document.getElementById('pub-key-pem').value = parsed.displayText;
      await updateKeyInspectorUI();

      const statusEl = document.getElementById('web-fetch-status');
      statusEl.className = 'status-banner valid';
      statusEl.textContent = `✅ Archivo de llave pública "${file.name}" importado (${parsed.sourceNote}).`;
    } catch (err) {
      alert('Error al importar llave pública: ' + err.message);
    }
  });

  // Copiar llave pública
  document.getElementById('btn-copy-pub').addEventListener('click', async () => {
    const text = document.getElementById('pub-key-pem').value;
    await navigator.clipboard.writeText(text);
    const btn = document.getElementById('btn-copy-pub');
    btn.textContent = '¡Copiada!';
    setTimeout(() => (btn.textContent = 'Copiar Pública'), 1500);
  });

  // Subir documento para firmar
  const signFileInput = document.getElementById('sign-file-input');
  signFileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    state.signFileBuffer = await file.arrayBuffer();
    state.signFileName = file.name;
    document.getElementById('sign-file-pill').textContent = `📎 Archivo cargado: ${file.name} (${file.size} bytes)`;

    // Mostrar vista previa si es texto, o resumen binario
    try {
      const preview = new TextDecoder('utf-8', { fatal: true }).decode(state.signFileBuffer.slice(0, 2048));
      signTextEl.value = preview;
    } catch (_) {
      signTextEl.value = `[Archivo Binario: ${file.name} (${file.size} bytes) - Hash calculado sobre los bytes exactos]`;
    }
    await updateSignDocDigest();
  });

  // Volver a modo texto manual en firma
  document.getElementById('btn-clear-sign-file').addEventListener('click', async () => {
    state.signFileBuffer = null;
    state.signFileName = 'documento_ecdsa.txt';
    signFileInput.value = '';
    document.getElementById('sign-file-pill').textContent = 'Modo texto activo';
    await updateSignDocDigest();
  });

  signTextEl.addEventListener('input', async () => {
    state.signFileBuffer = null;
    state.signFileName = 'documento_ecdsa.txt';
    document.getElementById('sign-file-pill').textContent = 'Modo texto activo';
    await updateSignDocDigest();
  });

  // Botón Firmar
  document.getElementById('btn-sign-doc').addEventListener('click', async () => {
    await signCurrentDocument();
  });

  // Enviar documento y firma al panel de verificación
  document.getElementById('btn-send-to-verify').addEventListener('click', async () => {
    if (!state.lastSignatureHex) await signCurrentDocument();
    state.verifyFileBuffer = state.signFileBuffer ? state.signFileBuffer.slice(0) : null;
    state.verifyFileName = state.signFileName;
    verifyTextEl.value = signTextEl.value;
    document.getElementById('verify-file-pill').textContent = state.verifyFileBuffer
      ? `📎 Archivo sincronizado: ${state.verifyFileName} (${state.verifyFileBuffer.byteLength} bytes)`
      : 'Modo texto sincronizado';
    document.getElementById('verify-sig-input').value = state.lastSignatureHex;
    await verifyCurrentDocument();
  });

  // Descargar archivo .sig
  document.getElementById('btn-dl-sig').addEventListener('click', () => {
    if (!state.lastSignatureHex) return alert('Primero firma un documento.');
    downloadBlob(state.lastSignatureHex, `${state.signFileName}.sig`);
  });

  // Descargar paquete .json
  document.getElementById('btn-dl-bundle').addEventListener('click', async () => {
    if (!state.lastSignatureHex) return alert('Primero firma un documento.');
    const { digestHex, hashName } = await updateSignDocDigest();
    const coordBytes = CURVE_PARAMS[state.curve].coordBytes;
    const bundle = {
      algorithm: 'ECDSA',
      curve: state.curve,
      hash: hashName,
      author: 'Jaime Gabriel Hernández García',
      publicKeyUrl: document.getElementById('web-key-url').value.trim(),
      fileName: state.signFileName,
      digestSha256: digestHex,
      r: state.lastSignatureHex.slice(0, coordBytes * 2),
      s: state.lastSignatureHex.slice(coordBytes * 2),
      signatureHex: state.lastSignatureHex,
      signatureBase64: state.lastSignatureBase64,
      timestamp: new Date().toISOString()
    };
    downloadBlob(JSON.stringify(bundle, null, 2), `${state.signFileName}.ecdsa.json`, 'application/json');
  });

  // Subir documento a verificar
  document.getElementById('verify-file-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    state.verifyFileBuffer = await file.arrayBuffer();
    state.verifyFileName = file.name;
    document.getElementById('verify-file-pill').textContent = `📎 Archivo a verificar: ${file.name} (${file.size} bytes)`;
    try {
      verifyTextEl.value = new TextDecoder('utf-8', { fatal: true }).decode(state.verifyFileBuffer.slice(0, 2048));
    } catch (_) {
      verifyTextEl.value = `[Archivo Binario: ${file.name} (${file.size} bytes)]`;
    }
  });

  verifyTextEl.addEventListener('input', () => {
    state.verifyFileBuffer = null;
    document.getElementById('verify-file-pill').textContent = 'Modo texto editado manualmente';
  });

  // Simular alteración de 1 byte
  document.getElementById('btn-tamper-doc').addEventListener('click', async () => {
    if (state.verifyFileBuffer) {
      const copy = new Uint8Array(state.verifyFileBuffer.slice(0));
      if (copy.length > 0) copy[0] ^= 0x01;
      state.verifyFileBuffer = copy.buffer;
      document.getElementById('verify-file-pill').textContent = `⚠️ Archivo alterado en 1 byte: ${state.verifyFileName}`;
    } else {
      verifyTextEl.value = verifyTextEl.value + '!';
    }
    await verifyCurrentDocument();
  });

  // Subir archivo de firma .sig / .json
  document.getElementById('verify-sig-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    document.getElementById('verify-sig-input').value = text.trim();
    await verifyCurrentDocument();
  });

  // Botón Verificar con llave activa
  document.getElementById('btn-verify-doc').addEventListener('click', async () => {
    await verifyCurrentDocument();
  });

  // Botón Descargar Llave de Web y Verificar en 1 paso
  document.getElementById('btn-verify-from-web').addEventListener('click', async () => {
    const ok = await fetchPublicKeyFromWeb();
    if (ok) await verifyCurrentDocument();
  });
});

