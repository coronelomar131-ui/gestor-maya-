// Checador: llave secreta, firmas y códigos. Todo lo que se guarda va firmado con una llave que solo existe en el
// servidor (se deriva de FIREBASE_SERVICE_ACCOUNT, que ya está en Vercel; no hay que configurar nada). Quien escriba
// directo en la base no puede inventar ni cambiar un registro sin que se note.
const crypto = require('crypto');

let guardada = null;
function llave() {
  const origen = String(process.env.FIREBASE_SERVICE_ACCOUNT || '');
  if (guardada && guardada.origen === origen) return guardada;
  let cuenta = {};
  try { cuenta = JSON.parse(origen || '{}'); } catch (e) { cuenta = {}; }
  const secreto = String(cuenta.private_key || '');
  if (!secreto) throw new Error('Falta la variable FIREBASE_SERVICE_ACCOUNT');
  const clave = crypto.createHmac('sha256', secreto).update('maya-checador-v1').digest();
  guardada = { origen, clave, id: crypto.createHash('sha256').update(clave).digest('hex').slice(0, 6) };
  return guardada;
}
const hmac = texto => crypto.createHmac('sha256', llave().clave).update(texto).digest('base64url');
const iguales = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Texto siempre igual para los mismos datos (la base no respeta el orden de los campos)
function canon(v, nivel) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  const n = (nivel || 0) + 1;
  if (n > 12) return '"?"';
  if (Array.isArray(v)) return '[' + v.map(x => canon(x, n)).join(',') + ']';
  // Nada de lo que guarda el checador es un tipo especial de la base: si alguien mete uno por fuera, no se recorre
  const base = Object.getPrototypeOf(v);
  if (base && Object.getPrototypeOf(base)) return '"?"';
  return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k], n)).join(',') + '}';
}

// "donde" (colección y documento) entra en la firma: una copia pegada en otro lado no vale
function sellar(donde, datos) {
  const limpio = Object.assign({}, datos);
  delete limpio.firma;
  delete limpio.id_doc;
  limpio.firma = llave().id + '.' + hmac(donde + '|' + canon(limpio));
  return limpio;
}
function valido(donde, datos) {
  if (!datos || typeof datos.firma !== 'string') return false;
  try { return iguales(datos.firma, sellar(donde, datos).firma); } catch (e) { return false; }
}

// ── Reto: hora, número de un solo uso y gesto pedido ("x" = sin foto), firmados. Sirve unos minutos y solo para esa persona ──
const VIDA_RETO = 3 * 60000;
const firmaReto = (uid, t, n, g) => hmac('reto|' + uid + '|' + t + '|' + n + '|' + g);
const crearReto = (uid, ahora, n, g) => [ahora, n, g, firmaReto(uid, ahora, n, g)].join('.');
function leerReto(uid, reto, ahora) {
  const m = /^(\d{10,16})\.([a-f0-9]{16})\.(x|\d{1,3})\.([A-Za-z0-9_-]{20,60})$/.exec(String(reto || ''));
  if (!m) return null;
  const t = Number(m[1]);
  return ahora - t >= -5000 && ahora - t <= VIDA_RETO && iguales(m[4], firmaReto(uid, t, m[2], m[3])) ? { t, n: m[2], g: m[3] } : null;
}

// ── Reto de la computadora fija: sirve unos minutos, solo para esa sesión y desde el mismo internet que lo pidió (una
// respuesta copiada no sirve para anotar otro internet) ──
const firmaPc = (uid, ip, t, n) => hmac('pc|' + uid + '|' + ip + '|' + t + '|' + n);
const crearRetoPc = (uid, ip, ahora) => { const n = azar(8); return [ahora, n, firmaPc(uid, ip, ahora, n)].join('.'); };
function retoPcValido(uid, ip, reto, ahora) {
  const m = /^(\d{10,16})\.([a-f0-9]{16})\.([A-Za-z0-9_-]{20,60})$/.exec(String(reto || ''));
  if (!m) return false;
  const t = Number(m[1]);
  return ahora - t >= -5000 && ahora - t <= VIDA_RETO && iguales(m[3], firmaPc(uid, ip, t, m[2]));
}

// ── Código de la pantalla de la oficina: 6 números que cambian cada 30 segundos ──
const PASO = 30000;
const ATRAS = 2; // se aceptan el actual y los 2 anteriores (da tiempo de escribirlo y de que el GPS responda)
const ventanaDe = ahora => Math.floor(ahora / PASO);
function codigoDe(kiosco, ventana) {
  const b = crypto.createHmac('sha256', llave().clave).update('qr|' + kiosco + '|' + ventana).digest();
  return String(b.readUInt32BE(0) % 1000000).padStart(6, '0');
}
function codigoValido(codigo, kioscos, ahora) {
  const c = String(codigo || '').replace(/\D/g, '');
  if (c.length !== 6) return null;
  const w = ventanaDe(ahora);
  for (const k of kioscos) for (let i = 0; i <= ATRAS; i++) if (iguales(c, codigoDe(k, w - i))) return { k, w: w - i, c };
  return null;
}

// ── Enlace de pantalla (kiosco): solo sirve para pedir códigos. Se revisa la firma antes de leer la base ──
const enlaceKiosco = id => 'k1.' + id + '.' + hmac('kiosco|' + id);
function kioscoDe(token) {
  const m = /^k1\.([a-f0-9]{12})\.([A-Za-z0-9_-]{20,60})$/.exec(String(token || ''));
  return m && iguales(m[2], hmac('kiosco|' + m[1])) ? m[1] : null;
}

// ── El teléfono: llave propia que no se puede copiar (la genera el navegador); aquí se revisa su firma ──
const texto64 = v => typeof v === 'string' && /^[A-Za-z0-9_-]{40,50}$/.test(v);
function aparatoDe(aparato, mensaje) {
  const j = aparato && aparato.jwk;
  if (!j || j.kty !== 'EC' || j.crv !== 'P-256' || !texto64(j.x) || !texto64(j.y) || typeof aparato.firma !== 'string' || aparato.firma.length > 200) return null;
  try {
    const jwk = { kty: 'EC', crv: 'P-256', x: j.x, y: j.y };
    const ok = crypto.verify('sha256', Buffer.from(mensaje), { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(aparato.firma, 'base64url'));
    return ok ? { h: crypto.createHash('sha256').update(j.x + '.' + j.y).digest('hex').slice(0, 24) } : null;
  } catch (e) { return null; }
}
const azar = n => crypto.randomBytes(n).toString('hex');

module.exports = { sellar, valido, canon, crearReto, leerReto, crearRetoPc, retoPcValido, VIDA_RETO, PASO, ATRAS, ventanaDe, codigoDe, codigoValido, enlaceKiosco, kioscoDe, aparatoDe, azar };
