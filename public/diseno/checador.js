// Checador: pantalla de entradas y salidas. Aquí NO se decide nada ni se escribe en la base: todo se manda a
// /api/checador y el servidor pone la hora y revisa las pruebas (ubicación, teléfono, código de pantalla, internet,
// foto con el gesto que él pide). La ubicación y la cámara solo se usan al checar o al "Probar mi conexión" (y la
// ubicación, además, en la computadora fija de una oficina). También dibuja la "pantalla de la oficina" (kiosco) y lo de
// Dirección: quién llegó hoy, reporte con Excel, correcciones y ajustes. Sin escuchas: lee solo cuando se abre.
import { icono } from './iconos.js';

const URL_QR = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const aviso = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);

const NOMBRE = { entrada: 'Entrada', comida_sale: 'Salida a comer', comida_regresa: 'Regreso de comer', salida: 'Salida', justificante: 'Justificante' };
const NIVEL = { puntual: ['Puntual', 'bien'], tolerancia: ['En tolerancia', 'bien'], retardo: ['Retardo', 'ojo'], grave: ['Retardo grave', 'mal'] };
const SITUACION = { a_tiempo: ['A tiempo', 'bien'], retardo: ['Retardo', 'ojo'], falta: ['No ha llegado', 'mal'], por_llegar: ['Por llegar', ''], justificado: ['Justificado', ''], descanso: ['Descanso', ''], sin_entrada: ['Sin entrada', 'ojo'] };
const MOTIVOS = { sin_foto: 'Sin foto', foto: 'Foto no válida', reto: 'Foto o solicitud caducada o ya usada', aviso: 'No aceptó el aviso de la foto', lejos: 'Intentó checar lejos de la oficina', precision: 'GPS impreciso', ubicacion_vieja: 'Ubicación vieja', sin_ubicacion: 'Sin ubicación', otro_telefono: 'Con otro teléfono', sin_telefono: 'Teléfono no identificado', red: 'Fuera del wifi de su oficina', sin_red: 'Falta registrar el wifi de su oficina', codigo: 'Código de pantalla equivocado o caducado', sin_codigo: 'Sin código de pantalla', telefono_ajeno: 'Con el teléfono de otra persona', muchas_fotos: 'Mandó demasiadas fotos en el día', relay: 'Su aparato escondía el internet (Relay privado o VPN)', sin_oficina: 'Falta registrar la ubicación de su oficina', permiso_ubicacion: 'No dio permiso de ubicación', permiso_camara: 'No dio permiso de cámara', sin_camara: 'No le funcionó la cámara', nfc: 'Sin tarjeta NFC o tarjeta no válida', sin_nfc: 'Falta crear la tarjeta NFC de su oficina', presencia: 'Ningún candado de presencia coincidió' };
const DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];
const ZONA = 'America/Mexico_City';

// ── Lo que viene en la dirección (se lee al cargar, antes de que otra parte la limpie) ──
const enlaceKiosco = (/^#kiosco=([A-Za-z0-9._-]+)$/.exec(location.hash) || [])[1] || '';
let codigoDelQr = '', irDirecto = false;
try {
  const q = new URLSearchParams(location.search);
  if (q.has('checar')) {
    codigoDelQr = q.get('checar').replace(/\D/g, '').slice(0, 6);
    irDirecto = !codigoDelQr; // ?checar=wa: el enlace que manda Pepito por WhatsApp (ENTRADA o SALIDA)
    q.delete('checar');
    history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
} catch (e) { /* dirección rara */ }

// ── Tarjeta NFC (candado opcional): la tarjeta pegada en la oficina guarda un enlace con ?nfc=<oficina>.<clave> ──
// Al abrirlo, la clave se guarda 15 minutos (solo en esta pestaña) y se quita de la barra de direcciones para que no
// se comparta por captura o copia. Aquí no se decide nada: el servidor revisa la clave al checar.
const CLAVE_NFC = 'chk.nfc', VIDA_NFC = 15 * 60000, FORMA_NFC = /^[A-Za-z0-9]{1,16}\.[A-Za-z0-9_-]{24,64}$/;
let tarjetaNfc = null; // { v: '<oficina>.<clave>', t: cuándo se leyó }
let irPorNfc = false, avisarNfc = false, nfcPintado = false;
// Vale si tiene la forma correcta y no tiene más de 15 minutos
const nfcVigente = (x, ahora) => (x && typeof x.v === 'string' && FORMA_NFC.test(x.v) && Number.isFinite(x.t) && ahora - x.t < VIDA_NFC && x.t - ahora < 60000 ? x.v : '');
// Acepta el enlace completo de la tarjeta o solo el valor "oficina.clave"
function nfcDeTexto(texto) {
  const s = String(texto == null ? '' : texto).trim();
  if (FORMA_NFC.test(s)) return s;
  try { const v = new URL(s).searchParams.get('nfc'); return v && FORMA_NFC.test(v) ? v : ''; } catch (e) { return ''; }
}
function guardarNfc(v, ahora) {
  tarjetaNfc = { v, t: ahora == null ? Date.now() : ahora };
  try { sessionStorage.setItem(CLAVE_NFC, JSON.stringify(tarjetaNfc)); } catch (e) { /* sin almacenamiento: queda en memoria */ }
}
function olvidarNfc() {
  tarjetaNfc = null;
  try { sessionStorage.removeItem(CLAVE_NFC); } catch (e) { /* sin almacenamiento */ }
}
// La tarjeta leída que sigue vigente ('' si no hay o ya caducó)
function tarjetaActual() {
  if (!tarjetaNfc) { try { tarjetaNfc = JSON.parse(sessionStorage.getItem(CLAVE_NFC)); } catch (e) { tarjetaNfc = null; } }
  const v = nfcVigente(tarjetaNfc, Date.now());
  if (!v && tarjetaNfc) olvidarNfc();
  return v;
}
// ── Modo "Basta con uno": ubicación, wifi o tarjeta NFC (lo que esté prendido); con cualquiera que coincida se puede checar ──
const NOMBRE_PRESENCIA = { ubicacion: 'ubicación', red: 'wifi', wifi: 'wifi', nfc: 'tarjeta NFC' };
function candadosPresencia(e) {
  if (e && Array.isArray(e.candadosPresencia)) return e.candadosPresencia.filter(c => c === 'ubicacion' || c === 'red' || c === 'nfc');
  const r = (e && e.requiere) || {};
  return ['ubicacion', 'red', 'nfc'].filter(c => r[c]);
}
// Los que de verdad le sirven (a un candado sin ubicación, wifi o tarjeta registrados no se le puede pedir nada)
const usablesMio = e => candadosPresencia(e).filter(k => !(k === 'ubicacion' && e.faltaOficina) && !(k === 'red' && e.faltaWifi) && !(k === 'nfc' && e.faltaNfc));
// "Basta con uno" solo cambia algo cuando a esa persona le aplican dos o más candados de presencia
const presenciaAlguno = e => !!e && e.modoPresencia === 'alguno' && candadosPresencia(e).length >= 2;
function textoBasta(lista) {
  const f = { ubicacion: 'estar en la oficina (ubicación)', red: 'estar en su wifi', nfc: 'acercar el celular a la tarjeta NFC' };
  const l = lista.map(c => f[c]).filter(Boolean);
  return 'Basta con una: ' + (l.length > 1 ? l.slice(0, -1).join(', ') + ' o ' + l[l.length - 1] : l.join(''));
}
// "ubicacion=lejos, red=red" -> "ubicación: Intentó checar lejos de la oficina; wifi: Fuera del wifi de su oficina"
function detallePresencia(det) {
  return String(det || '').split(',').map(p => p.trim().split('=')).filter(p => p.length === 2 && NOMBRE_PRESENCIA[p[0]])
    .map(([c, m]) => NOMBRE_PRESENCIA[c] + ': ' + (MOTIVOS[m] || m)).join('; ');
}
// Espera la ubicación solo un rato (ms); si no llega, sigue sin ella. Nunca rechaza
const conTope = (promesa, ms) => Promise.race([promesa.then(u => u, () => null), new Promise(ok => setTimeout(() => ok(null), ms))]);
// Android con Chrome puede leer y escribir tarjetas desde la página; iPhone no (ahí se abre sola al acercarla)
const hayNdef = () => typeof window !== 'undefined' && 'NDEFReader' in window && window.isSecureContext !== false;
try {
  const q = new URLSearchParams(location.search);
  if (q.has('nfc')) {
    const v = nfcDeTexto(q.get('nfc'));
    if (v) guardarNfc(v);
    irPorNfc = avisarNfc = true;
    q.delete('nfc');
    history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
} catch (e) { /* dirección rara */ }

// ── Hablar con el servidor ──
async function api(datos, conSesion = true) {
  const cab = { 'Content-Type': 'application/json' };
  if (conSesion) {
    const u = window.auth && window.auth.currentUser;
    if (!u) throw Object.assign(new Error('Inicia sesión de nuevo'), { status: 401 });
    try { cab.Authorization = 'Bearer ' + await u.getIdToken(); } catch (e) {
      throw Object.assign(new Error('No hay conexión con el sistema. Revisa tu internet y vuelve a intentar.'), { motivo: 'red_caida' });
    }
  }
  let r, j;
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), 25000);
  try {
    r = await fetch('/api/checador', { method: 'POST', headers: cab, body: JSON.stringify(datos), signal: corte.signal });
    j = await r.json();
  } catch (e) {
    throw Object.assign(new Error('No hay conexión con el sistema. Revisa tu internet y vuelve a intentar.'), { motivo: 'red_caida' });
  } finally { clearTimeout(reloj); }
  if (!r.ok) throw Object.assign(new Error(j.error || 'No se pudo. Inténtalo de nuevo.'), { status: r.status, motivo: j.motivo });
  return j;
}

// ── Fechas ──
let desfase = 0; // hora del servidor menos la del aparato
const ahora = () => Date.now() + desfase;
const horaDe = (t, segundos) => new Date(t).toLocaleTimeString('es-MX', Object.assign({ timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, segundos ? { second: '2-digit' } : {}));
const fechaDe = t => new Date(t).toLocaleDateString('en-CA', { timeZone: ZONA });
const fechaLarga = f => { const s = new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }); return s.charAt(0).toUpperCase() + s.slice(1); };
const fechaCorta = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const minutos = n => (n >= 60 ? Math.floor(n / 60) + ' h ' + (n % 60) + ' min' : n + ' min');

// ── La llave de este teléfono: se genera aquí y no se puede copiar a otro (el navegador no deja sacarla) ──
function base64url(bytes) { return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function abrirLlavero() {
  return new Promise((si, no) => {
    const r = indexedDB.open('maya-checador', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('llave');
    r.onsuccess = () => si(r.result);
    r.onerror = () => no(r.error);
  });
}
async function enLlavero(modo, accion) {
  const db = await abrirLlavero();
  try {
    return await new Promise((si, no) => {
      const t = db.transaction('llave', modo);
      const r = accion(t.objectStore('llave'));
      t.oncomplete = () => si(r.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  } finally { db.close(); }
}
// "par" es la del teléfono; "pc", la de la computadora fija de una oficina
async function llaveDelTelefono(cual = 'par') {
  let par = await enLlavero('readonly', s => s.get(cual));
  if (!par) {
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', k.publicKey);
    // add: si otra pestaña ya la creó, se usa la suya
    await enLlavero('readwrite', s => s.add({ privada: k.privateKey, jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }, cual)).catch(() => {});
    par = await enLlavero('readonly', s => s.get(cual));
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  return par;
}
// Lo mismo que arma el servidor para revisar la firma
async function firmar(llave, reto, tipo, ubic, codigo, huella) {
  const texto = ['maya-checador', reto, tipo, ubic ? ubic.lat : '', ubic ? ubic.lng : '', ubic ? ubic.precision : '', codigo || '', huella || ''].join('|');
  return { jwk: llave.jwk, firma: base64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, llave.privada, new TextEncoder().encode(texto))) };
}
const paraMandar = u => (u ? { lat: u.lat, lng: u.lng, precision: u.precision, edad: Math.max(0, Date.now() - u.tomada) } : null);
function nombreAparato() {
  const u = navigator.userAgent;
  const equipo = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Computadora Windows' : /Mac OS/.test(u) ? 'Mac' : 'Aparato';
  const nav = /SamsungBrowser/.test(u) ? 'Samsung' : /Edg/.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /CriOS|Chrome/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '';
  return (equipo + ' ' + nav).trim();
}

// ── Ubicación: solo en este momento. Espera unos segundos a que el GPS se afine ──
const AYUDA_PERMISO = /iPhone|iPad/.test(navigator.userAgent)
  ? 'En tu iPhone: Ajustes > Privacidad y seguridad > Localización > (tu navegador) > "Al usar la app" y activa "Ubicación precisa". Luego recarga.'
  : 'Toca el candado junto a la dirección de la página > Permisos > Ubicación > Permitir. Luego recarga.';
function pedirUbicacion(buena) {
  return new Promise((si, no) => {
    if (!navigator.geolocation) return no(new Error('Este aparato no puede dar su ubicación.'));
    let mejor = null, listo = false, id = null, ultimoError = null;
    const t0 = Date.now();
    const fin = () => {
      if (listo) return;
      listo = true;
      clearTimeout(tope); clearTimeout(corto); clearTimeout(duro);
      if (id !== null) navigator.geolocation.clearWatch(id);
      if (mejor) return si({ lat: mejor.coords.latitude, lng: mejor.coords.longitude, precision: mejor.coords.accuracy, edad: Math.max(0, Date.now() - mejor.timestamp), tomada: mejor.timestamp });
      const c = ultimoError && ultimoError.code;
      no(Object.assign(new Error(c === 1 ? 'No diste permiso de ubicación y sin ella no se puede checar. ' + AYUDA_PERMISO
        : 'Tu teléfono no pudo obtener la ubicación. Prende la ubicación (GPS), acércate a una ventana o a la puerta y vuelve a intentar. Si te salió un aviso pidiendo permiso, toca Permitir.'), { motivo: c === 1 ? 'permiso_ubicacion' : 'sin_ubicacion' }));
    };
    // El reloj de 20 s corre solo cuando el aviso de permiso ya se contestó (en iPhone puede tardar), con tope duro de 2 min
    let tope = null, corto = null;
    const armar = () => { if (!tope && !listo) tope = setTimeout(fin, 20000); };
    const duro = setTimeout(fin, 120000);
    id = navigator.geolocation.watchPosition(p => {
      armar();
      if (!mejor || p.coords.accuracy <= mejor.coords.accuracy) mejor = p;
      if (mejor.coords.accuracy <= Math.min(35, buena)) fin();
      else if (mejor.coords.accuracy <= buena && !corto) corto = setTimeout(fin, Math.max(500, 5000 - (Date.now() - t0)));
    }, e => { armar(); ultimoError = e; if (e.code === 1) fin(); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    if (listo) navigator.geolocation.clearWatch(id);
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'geolocation' }).then(r => {
          if (r.state !== 'prompt') armar();
          else r.onchange = () => { if (r.state !== 'prompt') armar(); };
        }, armar);
      } else armar();
    } catch (x) { armar(); }
  });
}

// ── iPhone y VPN: esconden por dónde salen a internet y así el wifi no se reconoce ──
// (el iPad, y el iPhone con "sitio para computadora", se anuncian como Mac: se distinguen porque tienen pantalla táctil)
const ES_IPHONE = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const ES_MOVIL = ES_IPHONE || /Android|Mobile/i.test(navigator.userAgent);
const ayudaPara = (motivo, texto) => (motivo === 'relay' || /escondiendo/.test(texto || '') ? (ES_IPHONE ? 'iphone' : 'vpn') : motivo === 'red' && ES_IPHONE ? 'iphone' : '');
function htmlPasos(cual) {
  if (!cual) return '';
  const pasos = cual === 'iphone' ? [
    'Abre <b>Configuración</b> (Ajustes) y entra a <b>Wi-Fi</b>.',
    'Toca la <b>(i)</b> que está junto a la red del trabajo.',
    'Apaga <b>"Limitar rastreo de dirección IP"</b>. Hazlo en <b>cada red</b> del trabajo (la de 5G y la de 2G).',
    '¿Sigue igual? En Configuración toca <b>tu nombre</b>, luego <b>iCloud</b>, <b>Relay privado</b>, y apágalo.',
    'Si usas una <b>VPN</b> (o la app WARP de Cloudflare), apágala.',
    'Regresa aquí y toca <b>Probar mi conexión</b>.'
  ] : [
    'Apaga cualquier <b>VPN</b> o app para esconder tu conexión (por ejemplo WARP, de Cloudflare).',
    'Quédate conectado al <b>wifi del trabajo</b> (sin datos del celular).',
    'Regresa aquí y toca <b>Probar mi conexión</b>.'
  ];
  return `<div class="chk-pasos"><b>${cual === 'iphone' ? '¿Ya estás en el wifi del trabajo? Revisa tu iPhone:' : 'Revisa tu aparato:'}</b><ol>${pasos.map(p => `<li>${p}</li>`).join('')}</ol></div>`;
}

// ── La foto: solo cámara en vivo (no hay forma de escoger un archivo), con el gesto que pide el servidor ──
const ENTRADA_O_SALIDA = t => t === 'entrada' || t === 'salida';
const A_MANO = ' Si tu cámara no funciona, pide a Dirección que registre tu hora a mano.';
const AYUDA_CAMARA = /iPhone|iPad/.test(navigator.userAgent)
  ? 'En tu iPhone: Ajustes > Safari > Cámara > "Permitir" (si usas Chrome: Ajustes > Chrome > Cámara). Luego cierra la página y vuelve a abrirla.'
  : 'Toca el candado junto a la dirección de la página > Permisos > Cámara > Permitir. Luego recarga.';
const parar = flujo => { if (flujo) flujo.getTracks().forEach(t => t.stop()); };
const falloCamara = (texto, motivo) => Object.assign(new Error(texto + A_MANO), { motivo });
async function abrirCamara() {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    throw falloCamara('Este navegador no deja usar la cámara. Abre el gestor en Safari (iPhone) o Chrome, no desde dentro de WhatsApp o Facebook.', 'sin_camara');
  }
  let tarde = false, reloj = null;
  const pedida = navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  pedida.then(f => { if (tarde) parar(f); }, () => {});
  try {
    return await Promise.race([pedida, new Promise((si, no) => { reloj = setTimeout(() => { tarde = true; no(Object.assign(new Error(), { name: 'Espera' })); }, 60000); })]);
  } catch (e) {
    const n = (e && e.name) || '';
    if (/NotAllowed|Security|PermissionDenied/.test(n)) throw falloCamara('No diste permiso para usar la cámara y sin foto no se puede checar. ' + AYUDA_CAMARA, 'permiso_camara');
    if (/NotFound|DevicesNotFound|Overconstrained/.test(n)) throw falloCamara('No encontré ninguna cámara en este aparato. Checa desde tu teléfono.', 'sin_camara');
    if (/NotReadable|TrackStart|Abort/.test(n)) throw falloCamara('No se pudo prender la cámara: puede que otra app la esté usando. Ciérrala (o reinicia el teléfono) y vuelve a intentar.', 'sin_camara');
    if (n === 'Espera') throw falloCamara('La cámara no respondió. Acepta el permiso cuando aparezca. ' + AYUDA_CAMARA, 'sin_camara');
    throw falloCamara('No se pudo abrir la cámara. Vuelve a intentar.', 'sin_camara');
  } finally { clearTimeout(reloj); }
}
// Comprime el cuadro que se está viendo hasta que pese poco (objetivo 20 a 40 KB)
function comprimir(video) {
  const w = video.videoWidth, h = video.videoHeight;
  const lienzo = document.createElement('canvas');
  const x = lienzo.getContext('2d');
  let url = '';
  const cabe = () => (url.length - url.indexOf(',')) * 0.75 <= 40000;
  for (const lado of [480, 400, 320]) {
    const k = Math.min(1, lado / Math.max(w, h));
    lienzo.width = Math.round(w * k); lienzo.height = Math.round(h * k);
    x.drawImage(video, 0, 0, lienzo.width, lienzo.height);
    for (const calidad of [0.75, 0.62, 0.5, 0.4]) {
      url = lienzo.toDataURL('image/jpeg', calidad);
      if (cabe()) break;
    }
    if (cabe()) break;
  }
  // ¿Casi todo negro? Mejor decirlo aquí que mandar una foto que no sirve
  const mini = document.createElement('canvas');
  mini.width = 32; mini.height = 24;
  const m = mini.getContext('2d');
  m.drawImage(lienzo, 0, 0, 32, 24);
  const p = m.getImageData(0, 0, 32, 24).data;
  let luz = 0;
  for (let i = 0; i < p.length; i += 4) luz += p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11;
  return { url, oscura: luz / (p.length / 4) < 20 };
}
function ventana(id, titulo, cuerpo, pie) {
  const v = document.createElement('div');
  v.className = 'modal-overlay open';
  v.id = id;
  v.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="${id}-t" style="max-width:520px">
    <div class="modal-head"><h3 id="${id}-t">${esc(titulo)}</h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>
    <div class="modal-body chk-form">${cuerpo}</div>
    <div class="modal-footer">${pie}</div></div>`;
  document.body.appendChild(v);
  return v;
}
// Reemplazo de window.confirm y window.prompt. En iPhone esas ventanitas del navegador a veces no salen y responden
// "cancelar" solas, y entonces no se guardaba nada. Estas son parte de la pantalla del sistema.
function confirmar(texto, si, no) {
  return new Promise(resolver => {
    const viejas = document.getElementById('chk-m-confirmar');
    if (viejas) viejas.remove();
    const v = ventana('chk-m-confirmar', 'Confirma', `<p style="white-space:pre-line;margin:0">${esc(texto)}</p>`,
      `<button type="button" class="btn btn-secondary" data-no style="width:auto">${esc(no || 'Cancelar')}</button><button type="button" class="btn btn-primary" data-si style="width:auto">${esc(si || 'Sí, continuar')}</button>`);
    let listo = false, parar = () => {};
    const fin = r => { if (listo) return; listo = true; parar(); v.remove(); resolver(r); };
    parar = alCerrar(v, () => fin(false));
    v.addEventListener('click', e => {
      if (e.target.closest('[data-si]')) fin(true);
      else if (e.target.closest('[data-no], .modal-close') || e.target === v) fin(false);
    });
    const b = v.querySelector('[data-si]');
    if (b) b.focus();
  });
}
function pedirTexto(titulo, inicial) {
  return new Promise(resolver => {
    const viejas = document.getElementById('chk-m-texto');
    if (viejas) viejas.remove();
    const v = ventana('chk-m-texto', 'Escribe', `<label>${esc(titulo)}<input type="text" maxlength="40" data-texto value="${esc(inicial || '')}"></label>`,
      '<button type="button" class="btn btn-secondary" data-no style="width:auto">Cancelar</button><button type="button" class="btn btn-primary" data-si style="width:auto">Aceptar</button>');
    let listo = false, parar = () => {};
    const campo = v.querySelector('[data-texto]');
    const fin = ok => { if (listo) return; listo = true; const t = campo.value; parar(); v.remove(); resolver(ok ? t : null); };
    parar = alCerrar(v, () => fin(false));
    v.addEventListener('click', e => {
      if (e.target.closest('[data-si]')) fin(true);
      else if (e.target.closest('[data-no], .modal-close') || e.target === v) fin(false);
    });
    campo.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); fin(true); } });
    campo.focus();
  });
}
// Avisa cuando la ventana deja de verse, por lo que sea (botón Atrás, cambio de módulo, la quitaron)
function alCerrar(v, fn) {
  const mirar = setInterval(() => { if (!v.isConnected || !v.classList.contains('open')) { clearInterval(mirar); fn(); } }, 200);
  return () => clearInterval(mirar);
}
const textoAviso = dias => `<p>Para comprobar que eres tú, al checar tu <b>entrada</b> y tu <b>salida</b> se toma una <b>foto en ese momento</b> con la cámara de enfrente, haciendo un gesto que te pide el sistema.</p>
  <ul class="chk-puntos"><li>Solo la ve <b>Dirección</b>.</li><li>Se usa únicamente para el control de asistencia.</li><li>Se guarda en el sistema de Maya Autopartes y <b>se borra sola después de ${Number(dias) || 60} días</b>.</li>
  <li>No hay reconocimiento automático de caras: la revisa una persona.</li><li>La cámara solo se prende cuando tocas el botón de checar (o "Probar mi conexión", que no toma foto). No graba video ni sonido.</li></ul>
  <p class="chk-suave">Si tienes dudas, o quieres ver, corregir o pedir que se borre tu información, habla con Dirección.</p>`;
function aceptarAviso(dias) {
  return new Promise(si => {
    const v = ventana('chk-m-aviso', 'Antes de tu primera foto', textoAviso(dias),
      '<button type="button" class="btn btn-secondary" data-cerrar>Cancelar</button><button type="button" class="btn btn-primary" data-acepto style="width:auto">Entendido, tomar mi foto</button>');
    let listo = false;
    const fin = r => { if (listo) return; listo = true; dejar(); v.remove(); si(r); };
    const dejar = alCerrar(v, () => fin(false));
    v.addEventListener('click', e => {
      if (e.target.closest('[data-acepto]')) fin(true);
      else if (e.target.closest('.modal-close, [data-cerrar]')) fin(false);
    });
  });
}
// Muestra la cámara con el gesto y regresa la foto en JPEG (null si se canceló)
function tomarFoto(flujo, gesto, tipo, vida, ubicacion) {
  return new Promise((si, no) => {
    const v = ventana('chk-m-foto', 'Foto para checar tu ' + NOMBRE[tipo].toLowerCase(),
      `<p class="chk-gesto"><small>Haz este gesto y toma la foto:</small><b>${esc(gesto)}</b></p>
      <div class="chk-visor"><video playsinline muted autoplay></video><img alt="Tu foto" hidden></div>
      <p class="chk-suave">Que se vean tu cara y tu mano. La imagen se ve como en un espejo: tu izquierda es tu izquierda.</p>
      <p class="chk-mensaje mal" role="alert"></p>`,
      '<button type="button" class="btn btn-secondary" data-cerrar>Cancelar</button><button type="button" class="btn btn-secondary" data-repetir hidden>Repetir</button><button type="button" class="btn btn-primary" data-tomar style="width:auto" disabled>Tomar foto</button><button type="button" class="btn btn-primary" data-enviar style="width:auto" hidden>Enviar y checar</button>');
    const video = $('video', v), img = $('img', v), nota = $('.chk-mensaje', v), tomar = $('[data-tomar]', v);
    let foto = '', listo = false, imagen = null, tope = null;
    const oculta = () => { if (document.hidden) fin(null, new Error('Se cerró la cámara porque saliste de la pantalla. Toca el botón otra vez.')); };
    function fin(r, error) {
      if (listo) return;
      listo = true;
      dejar(); clearTimeout(tope); clearInterval(imagen);
      document.removeEventListener('visibilitychange', oculta);
      parar(flujo); video.srcObject = null; v.remove();
      if (error) no(error); else si(r);
    }
    const dejar = alCerrar(v, () => fin(null));
    document.addEventListener('visibilitychange', oculta);
    tope = setTimeout(() => fin(null, new Error('Se acabó el tiempo para la foto. Toca el botón otra vez.')), Math.max(30000, (vida || 180000) - 10000));
    // Si el aparato apaga la cámara (una llamada, otra app, un tropiezo del navegador), se vuelve a prender una vez
    let reabierta = false;
    const vigilar = () => flujo.getVideoTracks()[0].addEventListener('ended', async () => {
      if (listo) return;
      if (reabierta) return fin(null, falloCamara('La cámara se apagó. Vuelve a intentar.', 'sin_camara'));
      reabierta = true;
      tomar.disabled = true;
      try {
        await new Promise(ok => setTimeout(ok, 800));
        if (listo) return;
        const nuevo = await abrirCamara();
        if (listo) return parar(nuevo);
        parar(flujo);
        flujo = nuevo; video.srcObject = flujo; video.play().catch(() => {});
        vigilar(); esperarImagen();
      } catch (e) { fin(null, e); }
    });
    // Si la ubicación falla (sin permiso, apagada) no tiene caso seguir con la foto
    if (ubicacion) ubicacion.catch(e => fin(null, e));
    video.muted = true;
    video.srcObject = flujo;
    video.play().catch(() => {});
    function esperarImagen() {
      clearInterval(imagen);
      imagen = setInterval(() => { if (video.videoWidth && video.readyState >= 2) { tomar.disabled = false; clearInterval(imagen); } }, 200);
    }
    vigilar(); esperarImagen();
    const ver = tomada => {
      video.hidden = tomada; img.hidden = !tomada;
      tomar.hidden = tomada; $('[data-repetir]', v).hidden = !tomada; $('[data-enviar]', v).hidden = !tomada;
    };
    v.addEventListener('click', e => {
      if (e.target.closest('.modal-close, [data-cerrar]')) return fin(null);
      if (e.target.closest('[data-tomar]') && !tomar.disabled) {
        const f = comprimir(video);
        if (f.oscura) { nota.textContent = 'Se ve muy oscura o la cámara está tapada. Busca más luz y vuelve a tomarla.'; return; }
        nota.textContent = '';
        foto = f.url; img.src = foto; ver(true);
      } else if (e.target.closest('[data-repetir]')) { foto = ''; ver(false); video.play().catch(() => {}); }
      else if (e.target.closest('[data-enviar]') && foto) fin(foto.slice(foto.indexOf(',') + 1));
    });
  });
}
const huellaDe = async base64 => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(atob(base64), c => c.charCodeAt(0))))).map(b => b.toString(16).padStart(2, '0')).join('');

// ── Librería del QR (la misma de las etiquetas) ──
let pidiendoQr = null;
function cargarQr() {
  if (window.qrcode) return Promise.resolve(true);
  if (!pidiendoQr) {
    pidiendoQr = new Promise(ok => {
      const s = document.createElement('script');
      const fin = bien => { pidiendoQr = null; if (!bien) s.remove(); ok(bien); };
      s.src = URL_QR; s.onload = () => fin(!!window.qrcode); s.onerror = () => fin(false);
      document.head.appendChild(s);
    });
  }
  return pidiendoQr;
}
function svgQr(texto) {
  if (!window.qrcode) return '';
  const q = window.qrcode(0, 'M');
  q.addData(texto); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
}

// ══ Pantalla de la oficina (kiosco) ══
let kiosco = null;
function abrirPantalla(token) {
  if (kiosco) return;
  const capa = document.createElement('div');
  capa.className = 'chk-kiosco';
  capa.setAttribute('role', 'dialog');
  capa.setAttribute('aria-label', 'Pantalla del checador');
  capa.innerHTML = `<div class="chk-k-barra"><button type="button" data-k="completa">Pantalla completa</button>${token ? '' : '<button type="button" data-k="cerrar" data-cerrar>Cerrar</button>'}</div>
    <h1>Maya Autopartes · Checador</h1>
    <p class="chk-k-hora"></p><p class="chk-k-fecha"></p>
    <div class="chk-k-qr" aria-hidden="true"></div>
    <p class="chk-k-codigo" aria-live="off">··· ···</p>
    <div class="chk-k-tiempo"><i></i></div>
    <p class="chk-k-nota">Al llegar, abre <b>Checador</b> en tu teléfono y escribe este código (cambia cada 30 segundos). También puedes escanearlo con la cámara. Para la salida no se necesita.</p>
    <p class="chk-k-error" role="alert"></p>
    <p class="chk-k-ojo"></p>`;
  // Lo de atrás queda apagado: ni con el teclado se llega al sistema mientras se muestra la pantalla
  const apagados = Array.from(document.body.children).filter(x => !x.inert && x.tagName !== 'SCRIPT');
  apagados.forEach(x => { x.inert = true; });
  document.body.appendChild(capa);
  const foco = e => { if (!capa.contains(e.target) && e.target.blur) e.target.blur(); };
  const teclas = e => {
    if (capa.contains(e.target) && ['Tab', 'Enter', ' '].includes(e.key)) return;
    e.stopImmediatePropagation();
    if (!/^(F\d+|Tab)$/.test(e.key) && !e.ctrlKey && !e.metaKey) e.preventDefault();
  };
  document.addEventListener('focusin', foco, true);
  window.addEventListener('keydown', teclas, true);
  const k = kiosco = { codigos: [], paso: 30000, visto: '', pidiendo: false, reintentar: 0, muerto: false, candado: null };
  const despierto = async () => { try { k.candado = await navigator.wakeLock.request('screen'); } catch (e) { /* el aparato no deja */ } };
  const alVolver = () => { if (!document.hidden) despierto(); };
  despierto();
  document.addEventListener('visibilitychange', alVolver);
  async function pedir() {
    k.pidiendo = true;
    try {
      const antes = Date.now();
      const r = await api(token ? { accion: 'codigos', kiosco: token } : { accion: 'codigos' }, !token);
      desfase = r.ahora - (antes + Date.now()) / 2;
      k.codigos = r.codigos; k.paso = r.paso;
      $('.chk-k-error', capa).textContent = '';
      cargarQr().then(() => { k.visto = ''; });
    } catch (e) {
      $('.chk-k-error', capa).textContent = e.message;
      // Un enlace quitado no vuelve a preguntar: no gasta la cuota. Lo demás se reintenta sin prisa
      if (e.status === 401) { k.muerto = true; k.codigos = []; }
      const permiso = e.status === 403 || e.status === 409;
      if (permiso) k.codigos = [];
      k.reintentar = Date.now() + (e.motivo === 'cuota' ? 10 * 60000 : permiso ? 5 * 60000 : 30000);
    }
    k.pidiendo = false;
  }
  function latido() {
    const t = ahora();
    $('.chk-k-hora', capa).textContent = horaDe(t, true);
    $('.chk-k-fecha', capa).textContent = fechaLarga(fechaDe(t));
    const i = k.codigos.findIndex(c => t >= c.desde && t < c.desde + k.paso);
    const c = k.codigos[i];
    if ((c ? c.codigo : '-') !== k.visto) {
      k.visto = c ? c.codigo : '-';
      $('.chk-k-codigo', capa).textContent = c ? c.codigo.slice(0, 3) + ' ' + c.codigo.slice(3) : '··· ···';
      $('.chk-k-qr', capa).innerHTML = c ? svgQr(location.origin + '/?checar=' + c.codigo) : '';
    }
    $('.chk-k-tiempo i', capa).style.width = c ? Math.max(0, 100 - (t - c.desde) / k.paso * 100) + '%' : '0';
    const ojo = !token ? 'Aquí está abierta tu cuenta: quien toque "Cerrar" puede usarla. Si esta pantalla se va a quedar sola, usa el enlace de pantalla en un aparato sin sesión.'
      : window.auth && window.auth.currentUser ? 'Ojo: en este aparato hay una cuenta abierta. Ciérrala antes de dejar la pantalla sola.' : '';
    if ($('.chk-k-ojo', capa).textContent !== ojo) $('.chk-k-ojo', capa).textContent = ojo;
    // Pide códigos para varios minutos de una vez
    if (!k.muerto && !k.pidiendo && Date.now() >= k.reintentar && (i < 0 || k.codigos.length - i <= 2)) { k.reintentar = Date.now() + 15000; pedir(); }
  }
  const reloj = setInterval(latido, 500);
  latido();
  capa.addEventListener('click', e => {
    const b = e.target.closest('[data-k]');
    if (!b) return;
    if (b.dataset.k === 'completa') {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (capa.requestFullscreen) capa.requestFullscreen().catch(() => {});
    } else {
      clearInterval(reloj);
      document.removeEventListener('visibilitychange', alVolver);
      document.removeEventListener('focusin', foco, true);
      window.removeEventListener('keydown', teclas, true);
      apagados.forEach(x => { x.inert = false; });
      if (k.candado) k.candado.release().catch(() => {});
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      capa.remove(); kiosco = null;
    }
  });
}
if (enlaceKiosco) abrirPantalla(enlaceKiosco);
// Pegar el enlace en una pestaña que ya tenía el gestor abierto solo cambia lo de después del #
window.addEventListener('hashchange', () => {
  const m = /^#kiosco=([A-Za-z0-9._-]+)$/.exec(location.hash);
  if (m) abrirPantalla(m[1]);
});

// ══ Módulo ══
let mod = $('#mod-checador');
if (!mod) {
  mod = document.createElement('div');
  mod.className = 'module-view';
  mod.id = 'mod-checador';
  ($('.content') || document.body).appendChild(mod);
}
let uid = null, est = null, errorEstado = '', cargadoEn = 0, cargando = false, trabajando = false;
let pestana = 'mio', mensaje = null, codigo = '';
let avisoAceptado = ''; // quién aceptó el aviso de la foto en esta sesión (el servidor lo guarda al checar)
const vistas = new Map(); // fotos ya pedidas por Dirección, para no volver a gastar lecturas
let hoy = null, rango = null, ajustes = null, errorDir = '';
const pidiendo = new Set(); // qué se está pidiendo: hoy, rango, ajustes, guardar
const activo = () => mod.classList.contains('active');
const sesionUid = () => (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || '';

function olvidar() { enlaceVisible = null; est = null; hoy = rango = ajustes = null; mensaje = null; vistas.clear(); avisoAceptado = ''; errorEstado = errorDir = ''; pestana = 'mio'; cargadoEn = 0; codigo = ''; }

async function cargarEstado(forzar) {
  if (cargando || (!forzar && Date.now() - cargadoEn < 15000)) return;
  cargando = true;
  const quien = sesionUid();
  try {
    const r = await api({ accion: 'estado' });
    if (quien !== sesionUid()) return;
    est = r; errorEstado = ''; desfase = r.ahora - Date.now(); cargadoEn = Date.now();
  } catch (e) { errorEstado = e.message; }
  finally { cargando = false; }
  pintar();
}
function alAbrir() {
  if (sesionUid() !== uid) { uid = sesionUid(); olvidar(); }
  if (codigoDelQr) { codigo = codigoDelQr; codigoDelQr = ''; pestana = 'mio'; }
  if (avisarNfc) { avisarNfc = false; pestana = 'mio'; if (tarjetaActual()) aviso('Tarjeta leída. Ya puedes checar.', 'success'); else aviso('Ese enlace de tarjeta no es válido o ya caducó. Acerca otra vez el celular a la tarjeta de la oficina.', 'error'); }
  pintar();
  cargarEstado();
}

// ── Mi pantalla ──
function siguiente() {
  const r = {};
  (est.registros || []).forEach(x => { r[x.tipo] = x; });
  if (!r.entrada) return { principal: 'entrada', otros: [], r };
  if (r.salida) return { principal: null, otros: [], r };
  if (est.comida && r.comida_sale && !r.comida_regresa) return { principal: 'comida_regresa', otros: ['salida'], r };
  return { principal: 'salida', otros: est.comida && !r.comida_sale ? ['comida_sale'] : [], r };
}
// El código de pantalla es opcional y, si Dirección lo activa, nunca se pide a la salida
const pideCodigo = (exige, tipo) => !!exige.qr && tipo !== 'salida';
const TEXTO_BOTON = { entrada: 'Checar entrada', salida: 'Checar salida', comida_sale: 'Salgo a comer', comida_regresa: 'Regreso de comer' };

function htmlHistorial() {
  const dias = new Map();
  (est.historial || []).forEach(h => { if (!dias.has(h.fecha)) dias.set(h.fecha, []); dias.get(h.fecha).push(h); });
  const filas = [...dias.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 20).map(([f, l]) => {
    const orden = l.slice().sort((a, b) => a.t - b.t);
    return `<li><b>${esc(fechaCorta(f))}</b><span>${orden.map(x => `${esc(NOMBRE[x.tipo])} ${esc(x.hora)}${x.manual ? ' <em class="chk-etq">manual</em>' : ''}`).join(' · ')}</span></li>`;
  });
  return `<section class="table-card chk-caja chk-historial"><h3>Mi historial</h3>
    ${filas.length ? `<ul>${filas.join('')}</ul>` : '<p class="chk-suave">Todavía no tienes registros.</p>'}</section>`;
}
function olvidoReciente() {
  const antes = (est.historial || []).filter(h => h.fecha < est.hoy).map(h => h.fecha).sort().pop();
  if (!antes) return '';
  const l = est.historial.filter(h => h.fecha === antes);
  return l.some(h => h.tipo === 'entrada') && !l.some(h => h.tipo === 'salida') ? antes : '';
}
function htmlMio() {
  if (!est) return `<section class="table-card chk-caja">${errorEstado ? `<p class="chk-alerta" role="alert">${esc(errorEstado)}</p><button type="button" class="btn btn-secondary" data-chk="recargar">Reintentar</button>` : (window.mayaCarga ? window.mayaCarga.html('checador') : '<p class="chk-suave">Cargando…</p>')}</section>`;
  if (!est.configurado) {
    const roto = est.estadoConfig !== 'nueva';
    return `<section class="table-card chk-caja"><p class="${roto ? 'chk-alerta' : 'chk-suave'}">${roto ? 'La configuración del checador fue modificada o borrada por fuera del sistema. ' : 'El checador todavía no está configurado. '}${est.direccion ? 'Configúralo en Ajustes.' : 'Avísale a Dirección.'}</p>
      ${est.direccion ? '<button type="button" class="btn btn-primary" data-pestana="ajustes">Ir a Ajustes</button>' : ''}</section>`;
  }
  if (!est.checa) return '<section class="table-card chk-caja"><p class="chk-suave">Dirección marcó que tú no necesitas checar.</p></section>';
  const s = siguiente();
  const olvido = olvidoReciente();
  const exige = est.requiere || {};
  const alguno = presenciaAlguno(est) && usablesMio(est).length > 0;
  const botonesHoy = [s.principal].concat(s.otros).filter(Boolean);
  const campoCodigo = botonesHoy.some(t => pideCodigo(exige, t));
  const registrados = (est.registros || []).map(r => `<li><b>${esc(r.hora)}</b> ${esc(NOMBRE[r.tipo])}${r.manual ? ' <em class="chk-etq">manual</em>' : ''}</li>`).join('');
  return `<section class="table-card chk-caja chk-principal">
      <p class="chk-fecha">${esc(fechaLarga(est.hoy))}${est.laboral ? '' : ' · día de descanso'}</p>
      <p class="chk-reloj">${esc(horaDe(ahora()))}</p>
      ${registrados ? `<ul class="chk-hoy">${registrados}</ul>` : '<p class="chk-suave">Hoy todavía no checas.</p>'}
      ${olvido ? `<p class="chk-aviso">El ${esc(fechaCorta(olvido))} no checaste salida. Si trabajaste, pide a Dirección una corrección.</p>` : ''}
      ${(est.oficinas || []).length ? `<p class="chk-suave">${est.oficinas.length > 1 ? 'Puedes checar en: ' : 'Tu oficina: '}<b>${esc(est.oficinas.join(', '))}</b></p>` : ''}
      ${est.faltaOficina && !alguno ? '<p class="chk-aviso">Dirección todavía no registra la ubicación de tu oficina.</p>' : ''}
      ${est.faltaWifi && !alguno ? '<p class="chk-aviso">Dirección todavía no registra el wifi de tu oficina.</p>' : ''}
      ${alguno ? htmlBasta() : exige.nfc ? htmlNfcMio() : ''}
      ${campoCodigo ? `<label class="chk-codigo">Código de la pantalla de la oficina${botonesHoy.includes('salida') ? ' (para la salida no se pide)' : ''}
        <input type="text" id="chk-codigo" inputmode="numeric" autocomplete="off" maxlength="7" placeholder="000 000" value="${esc(codigo)}"></label>` : ''}
      ${s.principal ? `<button type="button" class="chk-boton ${s.principal === 'salida' ? 'salida' : ''}${trabajando ? ' mk-ocupado' : ''}" data-checar="${s.principal}"${trabajando ? ' disabled aria-busy="true"' : ''}>${icono(s.principal === 'salida' ? 'log-out' : 'clock', 30)}<span>${TEXTO_BOTON[s.principal]}</span></button>`
      : '<p class="chk-listo">' + icono('circle-check', 24) + ' Ya checaste tu salida. Hasta mañana.</p>'}
      ${s.otros.length ? `<div class="chk-otros">${s.otros.map(t => `<button type="button" class="btn btn-secondary" data-checar="${t}"${trabajando ? ' disabled' : ''}>${TEXTO_BOTON[t]}</button>`).join('')}</div>` : ''}
      <p class="chk-mensaje ${mensaje ? mensaje.tipo : ''}" role="${mensaje && mensaje.tipo === 'mal' ? 'alert' : 'status'}">${mensaje ? esc(mensaje.texto) : ''}</p>
      ${htmlPasos(mensaje && mensaje.ayuda)}
      <button type="button" class="btn btn-secondary chk-probar${trabajando ? ' mk-ocupado' : ''}" data-chk="probar"${trabajando ? ' disabled aria-busy="true"' : ''}>${icono('circle-check', 18)} Probar mi conexión</button>
      ${est.foto && ENTRADA_O_SALIDA(s.principal) ? '<p class="chk-suave">Se va a abrir la cámara para una foto con un gesto.</p>' : ''}
      <p class="chk-privacidad">${est.foto ? icono('camera', 14) + ' La foto de tu entrada y salida solo la ve Dirección y se borra después de ' + Number(est.fotoDias) + ' días. <button type="button" class="chk-enlace" data-chk="aviso">Ver aviso</button><br>' : ''}${exige.ubicacion ? icono('map-pin', 14) + ' Tu ubicación se pide solo en el momento de checar, para comprobar que estás en la oficina. No se te sigue.' + (alguno && candadosPresencia(est).includes('nfc') ? ' Si ya leíste la tarjeta NFC, no se espera la ubicación.' : '') : 'No se pide tu ubicación.'}
        ${exige.telefono ? (est.telefono ? '<br>Tu teléfono ligado: ' + esc(est.telefono.equipo) + '. Si cambias de teléfono, pide a Dirección que lo libere.' : '<br>El primer teléfono con el que cheques queda ligado a ti: hazlo desde el tuyo, sin modo incógnito.') : ''}</p>
    </section>${htmlHistorial()}`;
}

// Tarjeta NFC en la pantalla de checar: qué falta, o "Tarjeta leída"
function htmlNfcMio() {
  const hay = !!tarjetaActual();
  nfcPintado = hay;
  if (est.faltaNfc) return '<p class="chk-aviso">Dirección todavía no crea la tarjeta NFC de tu oficina. Avísale.</p>';
  if (hay) return `<p class="chk-nfc bien" role="status">${icono('circle-check', 18)} <b>Tarjeta leída</b> <span>Ya puedes checar.</span></p>`;
  return `<div class="chk-nfc" role="status"><b>Acerca tu celular a la tarjeta NFC de la oficina</b>
    <span>${ES_IPHONE ? 'Toca con la parte de arriba de tu iPhone la tarjeta (iPhone XS o más nuevo) y abre el aviso que sale. No hace falta instalar nada.' : 'Prende el NFC de tu celular (en Ajustes) y toca la tarjeta con la parte de atrás.'} Luego toca el botón de checar.</span>
    ${hayNdef() ? '<button type="button" class="btn btn-secondary" data-chk="leernfc">Leer tarjeta</button>' : ''}</div>`;
}
// Modo "Basta con uno": no se dice qué candado falta, se dicen las formas de checar
function htmlBasta() {
  const lista = usablesMio(est), hay = !!tarjetaActual();
  nfcPintado = hay;
  const conNfc = lista.includes('nfc');
  if (conNfc && hay) return `<p class="chk-nfc bien" role="status">${icono('circle-check', 18)} <b>Tarjeta leída</b> <span>Ya puedes checar: con la tarjeta no hace falta esperar la ubicación.</span></p>`;
  return `<div class="chk-nfc" role="status"><b>${esc(textoBasta(lista))}</b>
    ${conNfc ? `<span>${ES_IPHONE ? 'Con tarjeta: toca con la parte de arriba de tu iPhone la tarjeta (iPhone XS o más nuevo) y abre el aviso que sale.' : 'Con tarjeta: prende el NFC de tu celular y toca la tarjeta con la parte de atrás.'}</span>` : ''}
    <span>Luego toca el botón de checar.</span>
    ${conNfc && hayNdef() ? '<button type="button" class="btn btn-secondary" data-chk="leernfc">Leer tarjeta</button>' : ''}</div>`;
}
// Android/Chrome: leer la tarjeta sin salir de esta pantalla
let leyendoNfc = null;
const textoDeRegistro = r => { try { return new TextDecoder(r.encoding || 'utf-8').decode(r.data); } catch (e) { return ''; } };
async function leerTarjeta() {
  if (leyendoNfc) return;
  if (!hayNdef()) return decir('Este navegador no puede leer la tarjeta desde aquí. Acerca tu celular a la tarjeta NFC de la oficina: se abre solo.', 'mal');
  const corte = new AbortController();
  leyendoNfc = corte;
  const reloj = setTimeout(() => corte.abort(), 60000);
  let leida = false;
  try {
    const lector = new NDEFReader();
    await lector.scan({ signal: corte.signal });
    decir('Acerca tu celular a la tarjeta NFC de la oficina…');
    await new Promise(ok => {
      corte.signal.addEventListener('abort', ok);
      lector.onreadingerror = () => decir('No se pudo leer esa tarjeta. Acércala otra vez.', 'mal');
      lector.onreading = e => {
        const v = Array.from((e.message && e.message.records) || []).map(r => nfcDeTexto(textoDeRegistro(r))).find(Boolean);
        if (!v) return decir('Esa tarjeta no es la de la oficina. Prueba con la que está pegada en la oficina.', 'mal');
        guardarNfc(v); leida = true; corte.abort();
      };
    });
    if (leida) { mensaje = null; aviso('Tarjeta leída. Ya puedes checar.', 'success'); pintar(); }
    else decir('No se leyó ninguna tarjeta. Toca "Leer tarjeta" para intentar otra vez.', 'mal');
  } catch (e) {
    const n = (e && e.name) || '';
    decir(/NotAllowed|Security/.test(n) ? 'No diste permiso para usar el NFC. Toca el candado junto a la dirección de la página > Permisos > NFC > Permitir.'
      : /NotSupported/.test(n) ? 'Este celular no tiene NFC o lo tiene apagado. Préndelo en los ajustes del celular.'
      : n === 'AbortError' ? '' : 'No se pudo leer la tarjeta. Acerca el celular a la tarjeta o vuelve a intentar.', n === 'AbortError' ? '' : 'mal');
  } finally { clearTimeout(reloj); leyendoNfc = null; }
}

function decir(texto, tipo) {
  mensaje = texto ? { texto, tipo: tipo || '' } : null;
  const p = $('.chk-mensaje', mod);
  if (p) { p.textContent = texto || ''; p.className = 'chk-mensaje ' + (tipo || ''); p.setAttribute('role', tipo === 'mal' ? 'alert' : 'status'); }
}
async function checar(tipo) {
  if (trabajando || !est) return;
  if (est.requiere && est.requiere.nfc && !tarjetaActual() && !presenciaAlguno(est)) {
    mensaje = { tipo: 'mal', texto: est.faltaNfc ? 'Dirección todavía no crea la tarjeta NFC de tu oficina. Avísale.' : 'Acerca tu celular a la tarjeta NFC de la oficina para checar.' };
    return pintar();
  }
  const entrada = (est.registros || []).find(r => r.tipo === 'entrada');
  if (tipo === 'salida' && entrada && ahora() - entrada.t < 60 * 60000 && !await confirmar('Tu entrada fue hace ' + Math.max(1, Math.round((ahora() - entrada.t) / 60000)) + ' min. ¿Seguro que ya sales?')) return;
  const exige = est.requiere || {};
  const alguno = presenciaAlguno(est); // con "basta con uno" la ubicación ayuda pero no es indispensable
  const campo = $('#chk-codigo', mod);
  const conCodigo = pideCodigo(exige, tipo);
  const cod = conCodigo && campo ? campo.value.replace(/\D/g, '') : '';
  if (conCodigo && cod.length !== 6) { decir('Escribe los 6 números que salen en la pantalla de la oficina.', 'mal'); if (campo) campo.focus(); return; }
  trabajando = true;
  $$('[data-checar]', mod).forEach(b => { b.disabled = true; });
  const quien = sesionUid();
  let flujo = null;
  const cancelado = () => { mensaje = { tipo: '', texto: 'No se checó nada.' }; };
  let errGps = null; // por qué falló el GPS (se agrega al aviso si ningún candado de presencia pasó)
  try {
    const conFoto = est.foto && ENTRADA_O_SALIDA(tipo);
    const avisar = async () => {
      if (est.avisoFoto || avisoAceptado === quien) return true;
      if (!(await aceptarAviso(est.fotoDias))) return false;
      avisoAceptado = quien;
      return true;
    };
    if (conFoto && !(await avisar())) return cancelado();
    let llave = null;
    try { llave = await llaveDelTelefono(); } catch (e) { console.warn('checador: sin llave del teléfono', e); }
    if (!llave && exige.telefono) throw new Error('No se pudo identificar tu teléfono. No uses modo incógnito y actualiza tu navegador.');
    // Primero el permiso de cámara (puede tardar) y luego el gesto, que dura pocos minutos
    if (conFoto) { decir('Abriendo la cámara…'); flujo = await abrirCamara(); }
    const r1 = await api({ accion: 'reto', tipo });
    // Por si la foto se activó con esta pantalla ya abierta: primero el aviso
    if (r1.foto && !(await avisar())) return cancelado();
    if (r1.foto && !flujo) { decir('Abriendo la cámara…'); flujo = await abrirCamara(); }
    // La ubicación se va buscando mientras te tomas la foto
    let buscando = exige.ubicacion ? pedirUbicacion(est.precisionMax) : null;
    if (buscando) buscando.catch(() => {});
    // En "basta con uno" un GPS que falla no corta la foto ni la checada: el servidor decide si otro candado pasa
    const buscandoSuave = buscando && alguno ? buscando.then(u => u, e => { errGps = e; return null; }) : null;
    let foto = '', camara = '';
    if (r1.foto) {
      decir('Toma tu foto…');
      const pista = flujo.getVideoTracks()[0];
      camara = String((pista && pista.label) || '').slice(0, 60);
      foto = await tomarFoto(flujo, r1.gesto, tipo, r1.vence, buscandoSuave || buscando);
      if (!foto) return cancelado();
    }
    parar(flujo);
    let ubicacion = null;
    if (buscando && alguno) {
      // Con tarjeta leída no se espera el GPS: se manda si ya llegó (o llega en unos segundos)
      const conTarjeta = !!tarjetaActual();
      decir(conTarjeta ? 'Registrando…' : 'Revisando tu ubicación…');
      let u = await (conTarjeta ? conTope(buscandoSuave, 3000) : buscandoSuave);
      if (u && Date.now() - u.tomada > 40000) u = conTarjeta ? null : await conTope(pedirUbicacion(est.precisionMax), 25000);
      if (u) ubicacion = { lat: u.lat, lng: u.lng, precision: u.precision, edad: Math.max(0, Date.now() - u.tomada) };
    } else if (buscando) {
      decir('Revisando tu ubicación…');
      let u = await buscando;
      // Si te tardaste con la foto, se pide una ubicación fresca
      if (Date.now() - u.tomada > 40000) u = await pedirUbicacion(est.precisionMax);
      ubicacion = { lat: u.lat, lng: u.lng, precision: u.precision, edad: Math.max(0, Date.now() - u.tomada) };
    }
    if (quien !== sesionUid()) return;
    decir('Registrando…');
    const d = { accion: 'checar', tipo, reto: r1.reto, codigo: cod, ubicacion, equipo: nombreAparato() };
    const nfc = tarjetaActual();
    if (nfc) d.nfc = nfc;
    if (foto) Object.assign(d, { foto, camara, aviso: 1 });
    if (llave) d.aparato = await firmar(llave, d.reto, d.tipo, ubicacion, d.codigo, foto ? await huellaDe(foto) : '');
    const r = await api(d);
    if (quien !== sesionUid()) return;
    codigo = '';
    if (campo) campo.value = '';
    const actual = $('#chk-codigo', mod);
    if (actual) actual.value = '';
    const x = r.registro;
    const rc = !r.repetido && r.recibo;
    mensaje = { tipo: 'bien', texto: (r.repetido ? 'Ya estaba registrada: ' : 'Listo: ') + NOMBRE[x.tipo].toLowerCase() + ' a las ' + x.hora + '.' + (rc && rc.nivelTexto ? ' ' + rc.nivelTexto + '.' : '') + (rc && rc.folio ? ' Folio ' + rc.folio + '.' : '') };
    if (foto) est.avisoFoto = true;
    aviso(mensaje.texto, 'success');
    if (navigator.vibrate) navigator.vibrate(80);
    // Se muestra de una vez; luego se confirma con el servidor
    est.registros = (est.registros || []).filter(y => y.tipo !== x.tipo).concat(x);
    est.historial = (est.historial || []).filter(y => y.id !== x.id).concat(x);
    hoy = null;
    pintar();
    // Un respiro antes de ofrecer el siguiente botón: un segundo toque no debe checar otra cosa
    $$('[data-checar]', mod).forEach(b => { b.disabled = true; });
    await new Promise(ok => setTimeout(ok, 2500));
    trabajando = false;
    await cargarEstado(true);
  } catch (e) {
    trabajando = false;
    mensaje = { tipo: 'mal', texto: e.message, ayuda: ayudaPara(e.motivo, e.message) };
    if (e.motivo === 'presencia' && errGps && errGps.message) { mensaje.texto = e.message + ' Sobre la ubicación: ' + errGps.message; if (!mensaje.ayuda) mensaje.ayuda = ayudaPara(errGps.motivo, errGps.message); }
    // Sin permiso de ubicación o cámara no se llegó al servidor: se le avisa para que Dirección sepa quién no pudo
    if (!e.status && ['permiso_ubicacion', 'sin_ubicacion', 'permiso_camara', 'sin_camara'].includes(e.motivo)) api({ accion: 'falla', tipo, motivo: e.motivo, equipo: nombreAparato() }).catch(() => {});
    // Una tarjeta que ya no vale (la cambiaron) se olvida para que pida leerla de nuevo
    if (e.motivo === 'nfc' && /no es válida/.test(e.message)) olvidarNfc();
    if (['config', 'orden', 'excluido', 'sin_foto', 'aviso', 'nfc', 'sin_nfc', 'presencia'].includes(e.motivo)) await cargarEstado(true);
  } finally {
    parar(flujo); // la cámara nunca se queda prendida
    trabajando = false;
    pintar();
  }
}

// ── Probar mi conexión: revisa cada candado sin tomar foto y sin checar ──
const CANDADOS = { ubicacion: 'Ubicación', wifi: 'Wifi del trabajo', telefono: 'Teléfono', camara: 'Cámara', nfc: 'Tarjeta NFC' };
const htmlCandado = x => `<li class="${x.ok === true ? 'bien' : x.ok === false ? 'mal' : ''}" data-candado="${esc(x.id)}"><i aria-hidden="true">${x.ok === true ? '✓' : x.ok === false ? '✗' : '–'}</i>
  <span><b>${esc(CANDADOS[x.id] || x.id)}: ${x.ok === true ? 'bien' : x.ok === false ? 'falla' : x.opcional ? 'no cumple, pero no hace falta' : 'no se pide'}</b><span>${esc(x.texto)}</span>${x.hacer ? `<em>Qué hacer: ${esc(x.hacer)}</em>` : ''}</span></li>`;
function probarConexion() {
  if (!est || $('#chk-m-probar')) return;
  const v = ventana('chk-m-probar', 'Probar mi conexión', '<div class="chk-prueba" aria-live="polite"></div>',
    '<button type="button" class="btn btn-secondary" data-cerrar>Cerrar</button><button type="button" class="btn btn-primary" data-otra style="width:auto">Volver a probar</button>');
  const caja = $('.chk-prueba', v), otra = $('[data-otra]', v), quien = sesionUid();
  let abierta = true, corriendo = false;
  async function correr() {
    if (corriendo) return;
    corriendo = true; otra.disabled = true;
    const exige = est.requiere || {};
    caja.innerHTML = '<p class="chk-suave">Revisando… no se toma foto ni se registra nada.</p>';
    try {
      let camara = null;
      if (est.foto) {
        try { parar(await abrirCamara()); camara = { id: 'camara', ok: true, texto: 'Se puede usar. No se tomó ninguna foto.', hacer: '' }; }
        catch (e) { camara = { id: 'camara', ok: false, texto: e.message.replace(A_MANO, ''), hacer: 'Da permiso a la cámara. Si no funciona, pide a Dirección que registre tu hora a mano.' }; }
      }
      if (!abierta) return;
      let u = null, falloUbic = '';
      if (exige.ubicacion) { try { u = await pedirUbicacion(est.precisionMax); } catch (e) { falloUbic = e.message; } }
      if (!abierta || quien !== sesionUid()) return;
      const d = { accion: 'probar', ubicacion: paraMandar(u) };
      const nfc = tarjetaActual();
      if (nfc) d.nfc = nfc;
      try { d.aparato = await firmar(await llaveDelTelefono(), 'probar', 'probar', d.ubicacion); } catch (e) { /* el servidor lo marca en rojo */ }
      const r = await api(d);
      if (!abierta) return;
      if (falloUbic) r.candados.filter(x => x.id === 'ubicacion' && x.ok === false).forEach(x => { x.hacer = falloUbic; });
      // "Basta con uno": un candado de presencia en rojo no estorba si otro ya cumple
      const res = r.resumen && r.resumen.modo === 'alguno' ? r.resumen : null;
      const esPresencia = x => x.id === 'ubicacion' || x.id === 'wifi' || x.id === 'nfc';
      if (res && res.puedes) r.candados.forEach(x => { if (esPresencia(x) && x.ok === false) Object.assign(x, { ok: null, opcional: true, hacer: '' }); });
      const todos = r.candados.concat(camara || { id: 'camara', ok: null, texto: 'No se pide foto.', hacer: '' });
      const mal = todos.filter(x => x.ok === false && !(res && !res.puedes && esPresencia(x)));
      const sinPresencia = !!res && !res.puedes;
      const wifi = r.candados.find(x => x.id === 'wifi');
      const titulo = res ? (sinPresencia || mal.length ? (sinPresencia ? 'Todavía no puedes checar: no cumples ninguno de los candados de presencia.' : res.resultado + ' Pero revisa lo que está en rojo.') : res.resultado + ' Teléfono y cámara también están bien.') : (mal.length ? 'Todavía no puedes checar: revisa lo que está en rojo.' : 'Todo en verde: ya puedes checar.');
      caja.innerHTML = `<p class="chk-mensaje ${mal.length || sinPresencia ? 'mal' : 'bien'}">${esc(titulo)}</p>
        ${res ? `<p class="chk-suave">${esc(res.texto)}</p>` : ''}
        ${r.excluido ? '<p class="chk-suave">Dirección marcó que tú no necesitas checar.</p>' : ''}
        <ul class="chk-candados">${todos.map(htmlCandado).join('')}</ul>
        ${htmlPasos(r.oculto && !(res && res.puedes) ? (ES_IPHONE ? 'iphone' : 'vpn') : wifi && wifi.ok === false && ES_IPHONE ? 'iphone' : '')}`;
    } catch (e) {
      if (abierta) caja.innerHTML = `<p class="chk-alerta" role="alert">${esc(e.message)}</p>`;
    } finally { corriendo = false; otra.disabled = false; }
  }
  const dejar = alCerrar(v, () => { abierta = false; v.remove(); });
  v.addEventListener('click', e => {
    if (e.target.closest('.modal-close, [data-cerrar]')) { abierta = false; dejar(); return v.remove(); }
    if (e.target.closest('[data-otra]')) correr();
  });
  correr();
}

// ── Computadora fija de una oficina: mientras tenga el gestor abierto, mantiene al día el wifi de su oficina ──
const CLAVE_PC = 'maya.checador.pc', PC_CADA = 20 * 60000;
function marcaPc() { try { return JSON.parse(localStorage.getItem(CLAVE_PC)) || {}; } catch (e) { return {}; } }
function guardarPc(m) { try { if (m) localStorage.setItem(CLAVE_PC, JSON.stringify(m)); else localStorage.removeItem(CLAVE_PC); } catch (e) { /* sin almacenamiento */ } }
let latiendo = false;
async function latidoPc(pronto) {
  const m = marcaPc(), quien = sesionUid();
  if (latiendo || !m.id || !quien || m.uid !== quien) return;
  if (Date.now() - (m.ultimo || 0) < (pronto ? 60000 : PC_CADA)) return;
  latiendo = true;
  guardarPc(Object.assign(m, { ultimo: Date.now() })); // así dos pestañas no preguntan a la vez
  try {
    const llave = await llaveDelTelefono('pc');
    const r1 = await api({ accion: 'admin_pc_reto' });
    let u = null;
    try { u = await pedirUbicacion(200); } catch (e) { /* el servidor lo anota y avisa */ }
    const ubicacion = paraMandar(u);
    const r = await api({ accion: 'admin_pc_latido', id: m.id, reto: r1.reto, ubicacion, aparato: await firmar(llave, r1.reto, 'pc:' + m.id, ubicacion) });
    if (quien !== sesionUid() || marcaPc().id !== m.id) return;
    if (r.estado === 'no_marcada') return guardarPc(null);
    if (r.estado === 'cambiado') { hoy = null; aviso('Esta computadora actualizó el wifi de ' + r.oficina, 'success'); }
    if (r.estado === 'rechazado' && m.avisado !== r.motivo) aviso('Computadora fija de ' + r.oficina + ': no cambió el wifi. ' + r.texto, 'error');
    guardarPc(Object.assign(marcaPc(), { avisado: r.estado === 'rechazado' ? r.motivo : '', seguidos: 0 }));
  } catch (e) {
    // Sin internet o cambió justo en ese momento: se reintenta en un minuto, pocas veces (si el internet brinca a cada
    // rato, insistir cada minuto solo gastaría lecturas)
    if ((e.motivo === 'reto' || e.motivo === 'red_caida') && marcaPc().id === m.id) {
      const seguidos = (marcaPc().seguidos || 0) + 1;
      if (seguidos <= 3) guardarPc(Object.assign(marcaPc(), { ultimo: Date.now() - PC_CADA + 60000, seguidos }));
      else {
        if (seguidos === 4 && e.motivo === 'reto') aviso('La computadora fija no logra revisar: su internet cambia a cada momento o su reloj falla. Seguirá intentando más espaciado.', 'error');
        guardarPc(Object.assign(marcaPc(), { seguidos }));
      }
    }
    // Perdió su llave o ya no tiene permiso: se dice una vez en esta computadora
    if (['pc_llave', 'permiso', 'config'].includes(e.motivo) && marcaPc().id === m.id && marcaPc().avisado !== e.motivo) {
      aviso('La computadora fija ya no está actualizando el wifi. ' + e.message, 'error');
      guardarPc(Object.assign(marcaPc(), { avisado: e.motivo }));
    }
    console.warn('checador: la computadora fija no pudo revisar', e && e.message);
  } finally { latiendo = false; }
}
let recienAbierto = true;
setInterval(() => { if (!sesionUid()) return; latidoPc(recienAbierto); recienAbierto = false; }, 15000);
window.addEventListener('online', () => latidoPc(true));

// ── Dirección ──
async function pedirDir(que) {
  if (pidiendo.has(que)) return;
  pidiendo.add(que); errorDir = ''; pintar();
  const quien = sesionUid();
  try {
    // Sin fechas = hoy según el servidor (aunque esta pantalla lleve abierta desde ayer)
    if (que === 'hoy') hoy = Object.assign(await api({ accion: 'admin_reporte' }), { en: Date.now() });
    else if (que === 'rango') rango = Object.assign(await api({ accion: 'admin_reporte', desde: rangoPedido.desde, hasta: rangoPedido.hasta }), { en: Date.now() });
    else ajustes = await api({ accion: 'admin_config' });
    if (quien !== sesionUid()) olvidar();
  } catch (e) { errorDir = e.message; }
  pidiendo.delete(que);
  pintar();
}
let rangoPedido = null;
const rangoInicial = () => rangoPedido || { desde: est.hoy.slice(0, 8) + '01', hasta: est.hoy };

function irA(p) {
  pestana = p; errorDir = ''; mensaje = null; enlaceVisible = null;
  pintar();
  if (p === 'hoy' && (!hoy || Date.now() - hoy.en > 60000)) pedirDir('hoy');
  if (p === 'ajustes') { ajustes = null; pintar(); pedirDir('ajustes'); }
}

const htmlAlertas = r => (r.alertas.length ? `<div class="chk-alerta" role="alert"><b>${icono('triangle-alert', 16)} Posible manipulación</b><ul>${r.alertas.slice(0, 40).map(a => `<li>${esc(a)}</li>`).join('')}</ul></div>` : '');
// Lo que se hizo alguien a sí mismo, y los ajustes que aflojan y le aplican a quien los hizo: que salte a la vista
const MARCA = { yo: 'Se lo hizo a sí mismo', ojo: 'Afloja y también le aplica', rev: 'Quién administra' };
function htmlMarcas(l) {
  if (!(l || []).length) return '';
  return `<div class="chk-alerta chk-marcas" role="alert"><b>${icono('triangle-alert', 16)} Para revisar: quien administra cambió algo que también le toca</b><ul>${l.map(m => `<li><em class="chk-etq ${m.tipo === 'yo' ? 'mal' : 'ojo'}">${MARCA[m.tipo] || 'Revisar'}</em> ${esc(fechaCorta(m.fecha))} ${esc(m.hora)} · <b>${esc(m.por)}</b>: ${esc(m.que)}</li>`).join('')}</ul></div>`;
}
function htmlDetalle(f, varias) {
  const lineas = f.registros.map(r => r.alterado
    ? `<li class="mal">${esc(NOMBRE[r.tipo] || 'Registro')} ${esc(r.hora)}: alterado o falso, no cuenta.</li>`
    : `<li><b>${esc(r.hora)}</b> ${esc(NOMBRE[r.tipo])}${r.sinWifi ? ' <em class="chk-etq ojo">sin wifi</em>' : ''}${r.manual ? ` <em class="chk-etq">manual</em> por ${esc(r.porNombre)}: ${esc(r.motivo)}${r.propio ? ' <em class="chk-etq mal">se lo hizo a sí mismo</em>' : ''}` : (r.dist != null ? ` · a ${r.dist} m` : '') + (varias && r.oficina ? (r.dist != null ? ' de ' : ' · en ') + esc(r.oficina) : '') + (r.precision != null ? ` (GPS ±${Math.round(r.precision)} m)` : '') + (r.equipo ? ' · ' + esc(r.equipo) : '')}
      ${r.gesto ? `<span class="chk-foto-linea">Gesto pedido: <b>${esc(r.gesto)}</b> ${r.foto === 'vencida' ? '<em class="chk-etq">foto ya borrada por antigüedad</em>' : `<button type="button" class="btn btn-sm btn-secondary" data-foto="${esc(r.id)}" data-fecha="${esc(r.fecha)}">${icono('camera', 14)} Ver foto</button>`}</span>` : ''}
      ${(r.presencia || []).length ? `<small>Comprobó que estaba en la oficina con: ${esc(r.presencia.map(c => NOMBRE_PRESENCIA[c] || c).join(' y '))}</small>` : ''}
      ${r.sosp.map(s => `<small class="chk-sosp">${esc(s)}</small>`).join('')}</li>`);
  return lineas.length ? `<ul class="chk-detalle">${lineas.join('')}</ul>` : '';
}
function htmlFila(f, fecha, varias) {
  const [txt, clase] = SITUACION[f.situacion] || [f.situacion, ''];
  const etq = [
    (f.nivel && NIVEL[f.nivel] ? `<em class="chk-etq ${NIVEL[f.nivel][1]}">${NIVEL[f.nivel][0]}${f.nivel === 'retardo' || f.nivel === 'grave' ? ' ' + minutos(f.retardo) : ''}</em>` : `<em class="chk-etq ${clase}">${txt}${f.situacion === 'retardo' ? ' ' + minutos(f.retardo) : ''}</em>`),
    f.sinSalida ? '<em class="chk-etq mal">sin salida</em>' : '', f.manual ? '<em class="chk-etq">manual</em>' : '',
    f.sinWifi ? '<em class="chk-etq ojo">sin wifi</em>' : '', f.propio ? '<em class="chk-etq mal">se lo hizo a sí mismo</em>' : '',
    f.sospechas.length ? '<em class="chk-etq ojo">revisar</em>' : '', f.alterado ? '<em class="chk-etq mal">alterado</em>' : ''
  ].join('');
  const en = o => (varias && o ? ' en ' + o : '');
  const horas = [f.entrada ? 'Entró ' + f.entrada + en(f.oficina) : '', f.comidaSale ? 'Comida ' + f.comidaSale + (f.comidaRegresa ? ' a ' + f.comidaRegresa : '') : '', f.salida ? 'Salió ' + f.salida + (f.oficinaSalida === f.oficina ? '' : en(f.oficinaSalida)) : '', f.justificante].filter(Boolean).join(' · ');
  return `<li class="chk-persona"><div><b>${esc(f.nombre)}</b> ${etq}<small>${esc(horas || 'Sin registros')}</small></div>
    <button type="button" class="btn btn-sm btn-secondary" data-corregir="${esc(f.uid)}" data-fecha="${esc(fecha)}">Corregir</button>
    ${f.registros.length ? `<details data-clave="${esc(fecha + '|' + f.uid)}"${f.sospechas.length || f.alterado ? ' data-ojo' : ''}><summary>Detalle${f.sospechas.length ? ' y señales' : ''}</summary>${htmlDetalle(f, varias)}</details>` : ''}</li>`;
}
function htmlRechazos(r) {
  if (!r.rechazos.length) return '';
  return `<details class="chk-rechazos"><summary>Intentos que no se dejaron pasar (${r.rechazos.length})</summary><ul>${r.rechazos.map(x => `<li><b>${esc(x.nombre)}</b> ${esc(fechaCorta(x.fecha))} ${esc(x.hora)}: ${esc(MOTIVOS[x.motivo] || x.motivo)}${x.motivo === 'lejos' && x.dist != null ? ' (a ' + (x.dist >= 1000 ? (x.dist / 1000).toFixed(1) + ' km' : x.dist + ' m') + (x.ofi ? ' de ' + esc(x.ofi) : '') + ')' : x.ofi ? ' (' + esc(x.ofi) + ')' : ''}${x.con ? ' (ligado a ' + esc(x.con) + ')' : ''}${x.motivo === 'presencia' && x.det ? ' [' + esc(detallePresencia(x.det)) + ']' : ''}</li>`).join('')}</ul></details>`;
}
// Quién intentó y no pudo, con palabras claras y qué decirle
const QUE_HACER = { relay: 'Que apague "Limitar rastreo de dirección IP" en la red del trabajo, el Relay privado o su VPN.', red: 'Que se conecte al wifi del trabajo (sin datos).', lejos: 'Solo se puede checar dentro de su oficina.', precision: 'Que active la "ubicación precisa" y se acerque a una ventana.', permiso_ubicacion: 'Que dé permiso de ubicación a su navegador.', sin_ubicacion: 'Que prenda la ubicación (GPS).', permiso_camara: 'Que dé permiso de cámara a su navegador.', sin_camara: 'Si su cámara no sirve, registra su hora con "Corregir".', otro_telefono: 'Si cambió de teléfono, libéralo en Ajustes.', sin_red: 'Registra el wifi de su oficina en Ajustes.', sin_oficina: 'Registra la ubicación de su oficina en Ajustes.', sin_telefono: 'Que no use modo incógnito.', nfc: 'Que acerque su celular a la tarjeta NFC de la oficina.', sin_nfc: 'Crea la tarjeta NFC de su oficina en Ajustes.', presencia: 'Prueba cualquiera: estar en la oficina, en su wifi o acercar el celular a la tarjeta NFC.' };
function htmlIntentos(r) {
  if (!r.rechazos.length) return '';
  const dia = r.dias[r.dias.length - 1], por = new Map();
  r.rechazos.forEach(x => { if (!por.has(x.uid)) por.set(x.uid, []); por.get(x.uid).push(x); }); // vienen del más nuevo al más viejo
  const filas = [...por.values()].map(l => {
    const x = l[0], f = dia.filas.find(y => y.uid === x.uid);
    // Ya se resolvió si después sí checó, o si Dirección capturó esa hora a mano (la hora capturada puede ser anterior)
    const suyo = f && f.registros.find(g => !g.alterado && g.tipo === x.tipo && (g.manual || g.t > x.t));
    const despues = !!suyo;
    const iphone = x.motivo === 'red' && /iPhone|iPad/.test(x.ap || '');
    const que = iphone ? 'Si estaba en el wifi: que apague "Limitar rastreo de dirección IP" en esa red de su iPhone.' : QUE_HACER[x.motivo];
    return { despues, html: `<li class="chk-persona"><div><b>${esc(x.nombre)}</b> <em class="chk-etq ${despues ? 'bien' : 'mal'}">${!despues ? 'no ha podido' : suyo.manual ? 'ya quedó capturado' : 'después sí checó'}</em>
      <small>${esc(x.hora)} quiso checar ${esc((NOMBRE[x.tipo] || 'registro').toLowerCase())}: <b>${esc(MOTIVOS[x.motivo] || x.motivo)}</b>${x.motivo === 'lejos' && x.dist != null ? ' (a ' + (x.dist >= 1000 ? (x.dist / 1000).toFixed(1) + ' km' : x.dist + ' m') + ')' : ''}${x.ofi ? ' · ' + esc(x.ofi) : ''}${l.length > 1 ? ' · ' + l.length + ' intentos' : ''}</small>
      ${x.motivo === 'presencia' && x.det ? `<small>Qué falló: ${esc(detallePresencia(x.det))}</small>` : ''}
      ${!despues && que ? `<small>Qué hacer: ${esc(que)}</small>` : ''}</div></li>` };
  }).sort((a, b) => a.despues - b.despues);
  return `<div class="chk-intentos"><h3>Quién intentó y no pudo</h3><ul class="chk-lista">${filas.map(f => f.html).join('')}</ul></div>`;
}
function htmlAvisosWifi(r) {
  const malos = (r.wifiMalo || []).length ? `<p class="chk-alerta" role="alert">El wifi guardado de <b>${esc(r.wifiMalo.join(', '))}</b> es de Relay privado o VPN y no sirve. En Ajustes, quítalo y regístralo de nuevo.</p>` : '';
  const pc = (r.computadora || []).length ? `<div class="chk-aviso chk-pc-avisos"><b>Computadora de la oficina (últimos 3 días)</b><ul>${r.computadora.map(h => `<li>${esc(fechaCorta(h.fecha))} ${esc(h.hora)}${h.oficina ? ' · ' + esc(h.oficina) : ''}: ${esc(h.texto)}</li>`).join('')}</ul></div>` : '';
  return malos + pc;
}
function htmlHoy() {
  if (!hoy) return `<section class="table-card chk-caja">${pidiendo.has('hoy') ? (window.mayaCarga ? window.mayaCarga.html('lista', 4) : '<p class="chk-suave">Cargando…</p>') : ''}${errorDir ? `<p class="chk-alerta" role="alert">${esc(errorDir)}</p>` : ''}<button type="button" class="btn btn-secondary" data-chk="hoy">Actualizar</button></section>`;
  const d = hoy.dias[hoy.dias.length - 1];
  const n = s => d.filas.filter(f => s.includes(f.situacion)).length;
  // Por nivel (Maya Check); un reporte de antes sin nivel cuenta "a tiempo" como puntual y "retardo" como retardo
  const nv = k => d.filas.filter(f => f.entrada && (f.nivel || (f.situacion === 'retardo' ? 'retardo' : 'puntual')) === k).length;
  const orden = { falta: 0, retardo: 1, sin_entrada: 2, por_llegar: 3, a_tiempo: 4, justificado: 5, descanso: 6 };
  return `<section class="table-card chk-caja">
      <div class="chk-cab"><h3>${esc(fechaLarga(d.fecha))}</h3><button type="button" class="btn btn-sm btn-secondary" data-chk="hoy"${pidiendo.has('hoy') ? ' disabled' : ''}>${icono('refresh-cw', 15)} Actualizar</button></div>
      <p class="chk-suave">Actualizado a las ${esc(horaDe(hoy.ahora))} · entrada ${esc(hoy.horaEntrada)} (tolerancia ${hoy.tolerancia} min${hoy.limiteGrave > hoy.tolerancia ? ', grave después de ' + hoy.limiteGrave + ' min' : ''})${d.laboral ? '' : ' · hoy es día de descanso'}</p>
      ${errorDir ? `<p class="chk-alerta" role="alert">${esc(errorDir)}</p>` : ''}
      <div class="chk-cuentas"><span class="bien"><b>${nv('puntual')}</b>puntuales</span><span class="bien"><b>${nv('tolerancia')}</b>en tolerancia</span><span class="ojo"><b>${nv('retardo')}</b>retardos</span><span class="mal"><b>${nv('grave')}</b>graves</span><span class="mal"><b>${n(['falta'])}</b>sin registro</span><span><b>${n(['por_llegar'])}</b>por llegar</span></div>
      ${htmlAlertas(hoy)}
      ${htmlMarcas(hoy.marcas)}
      ${htmlAvisosWifi(hoy)}
      ${htmlIntentos(hoy)}
      ${fotosDe(d).length ? `<button type="button" class="btn btn-primary chk-revisar" data-chk="fotos">${icono('camera', 16)} Revisar las fotos de hoy (${fotosDe(d).length})</button>` : ''}
      <ul class="chk-lista">${d.filas.slice().sort((a, b) => orden[a.situacion] - orden[b.situacion] || (a.entrada || '').localeCompare(b.entrada || '')).map(f => htmlFila(f, d.fecha, hoy.varias)).join('') || '<li class="chk-suave">Nadie tiene que checar hoy.</li>'}</ul>
      ${htmlRechazos(hoy)}
      <div class="chk-otros"><button type="button" class="btn btn-secondary" data-corregir="">Corrección manual</button>${(est.requiere || {}).qr ? '<button type="button" class="btn btn-secondary" data-chk="pantalla">Pantalla de la oficina</button>' : ''}</div>
    </section>`;
}

// Los registros de un día que tienen foto, en orden de hora
function fotosDe(d) {
  return d.filas.reduce((a, f) => a.concat(f.registros.filter(g => g.foto === 'si').map(g => Object.assign({ nombre: f.nombre }, g))), []).sort((a, b) => a.t - b.t);
}
// Visor de Dirección: cada foto se pide hasta que se va a ver
function verFotos(lista, desde) {
  const v = ventana('chk-m-ver', 'Foto del registro', '<div class="chk-ver" aria-live="polite"></div>',
    (lista.length > 1 ? '<button type="button" class="btn btn-secondary" data-paso="-1">Anterior</button><button type="button" class="btn btn-secondary" data-paso="1">Siguiente</button>' : '') + '<button type="button" class="btn btn-primary" data-cerrar style="width:auto">Cerrar</button>');
  let i = desde;
  const quien = sesionUid();
  async function mostrar() {
    const mio = i, x = lista[i], clave = x.fecha + '|' + x.id, caja = $('.chk-ver', v);
    $$('[data-paso]', v).forEach(b => { b.disabled = Number(b.dataset.paso) < 0 ? i === 0 : i === lista.length - 1; });
    let r = vistas.get(clave);
    if (!r) {
      caja.innerHTML = window.mayaCarga ? window.mayaCarga.html('texto') : '<p class="chk-suave">Cargando foto…</p>';
      try {
        r = await api({ accion: 'admin_foto', fecha: x.fecha, id: x.id });
        if (quien !== sesionUid()) return v.remove();
        vistas.set(clave, r);
        if (vistas.size > 60) vistas.delete(vistas.keys().next().value);
      } catch (e) { if (mio === i) caja.innerHTML = `<p class="chk-alerta" role="alert">${esc(e.message)}</p>`; return; }
    }
    if (mio !== i) return;
    const sin = { vencida: 'La foto ya se borró por antigüedad. El registro sigue siendo válido.', falta: 'La foto no está: ya se borró por antigüedad o alguien la quitó por fuera. El registro sigue firmado.', alterada: 'ATENCIÓN: la foto guardada no es la que se tomó al checar (la cambiaron por fuera).' }[r.estado];
    caja.innerHTML = `<p><b>${esc(r.nombre)}</b> · ${esc(NOMBRE[r.tipo])} ${esc(r.hora)} · ${esc(fechaCorta(r.fecha))}${lista.length > 1 ? ` <em class="chk-etq">${i + 1} de ${lista.length}</em>` : ''}</p>
      <p class="chk-gesto"><small>Gesto que se le pidió:</small><b>${esc(r.gesto)}</b></p>
      ${r.estado === 'ok' ? `<img class="chk-foto" src="${esc(r.imagen)}" alt="Foto de ${esc(r.nombre)}"><p class="chk-suave">La foto no está en espejo: la izquierda de la persona queda a tu derecha. Revisa que sea quien dice, que haga ese gesto y que no sea una foto de una pantalla o de un papel.</p>` : `<p class="${r.estado === 'vencida' ? 'chk-aviso' : 'chk-alerta'}">${sin}</p>`}
      ${r.sosp.map(s => `<small class="chk-sosp">${esc(s)}</small>`).join('')}`;
    // Un envío fabricado puede pasar por JPEG y no ser una imagen: que no se quede como un cuadro vacío
    const img = $('.chk-foto', caja);
    if (img) img.addEventListener('error', () => { img.outerHTML = '<p class="chk-alerta" role="alert">ATENCIÓN: lo que se mandó no se puede ver como foto. No parece salido de la cámara: revísalo con la persona.</p>'; });
  }
  const dejar = alCerrar(v, () => v.remove());
  v.addEventListener('click', e => {
    if (e.target.closest('.modal-close, [data-cerrar]')) { dejar(); return v.remove(); }
    const b = e.target.closest('[data-paso]');
    if (b && !b.disabled) { i += Number(b.dataset.paso); mostrar(); }
  });
  mostrar();
}

export function resumirRango(r) {
  // Lo calcula el servidor (Maya Check): programados, niveles, % de puntualidad y si cumple el bono (solo sugerencia)
  if (Array.isArray(r.resumen)) {
    return r.resumen.map(x => {
      const revisar = r.dias.reduce((n, d) => n + d.filas.filter(f => f.uid === x.uid && (f.sospechas.length || f.alterado)).length, 0);
      return Object.assign({}, x, { retardos: x.retardo + x.grave, minutos: x.minutosRetardo, revisar });
    });
  }
  return r.personas.map(p => {
    const x = { uid: p.uid, nombre: p.nombre, asistencias: 0, retardos: 0, minutos: 0, faltas: 0, justificados: 0, sinSalida: 0, revisar: 0 };
    r.dias.forEach(d => d.filas.filter(f => f.uid === p.uid).forEach(f => {
      if (f.entrada) x.asistencias++;
      if (f.situacion === 'retardo') { x.retardos++; x.minutos += f.retardo; }
      if (f.situacion === 'falta') x.faltas++;
      if (f.situacion === 'justificado') x.justificados++;
      if (f.sinSalida) x.sinSalida++;
      if (f.sospechas.length || f.alterado) x.revisar++;
    }));
    return Object.assign(x, { checa: p.checa });
  }).filter(x => x.checa || x.asistencias || x.revisar || x.justificados);
}
function htmlReporte() {
  const q = rangoInicial();
  let cuerpo = '';
  if (rango) {
    cuerpo = `${htmlAlertas(rango)}${htmlMarcas(rango.marcas)}
      <div class="chk-tabla"><table><thead><tr><th>Persona</th><th>Programados</th><th>Asistencias</th><th>Puntual</th><th>Tolerancia</th><th>Retardos</th><th>Graves</th><th>Min. tarde</th><th>Faltas</th><th>Justif.</th><th>Sin salida</th><th>% puntualidad</th><th>Bono</th><th>Por revisar</th></tr></thead>
      <tbody>${resumirRango(rango).map(x => `<tr><td>${esc(x.nombre)}</td><td>${x.programados ?? ''}</td><td>${x.asistencias}</td><td>${x.puntual ?? ''}</td><td>${x.tolerancia ?? ''}</td><td>${x.retardo ?? x.retardos}</td><td>${x.grave ?? ''}</td><td>${x.minutos}</td><td>${x.faltas}</td><td>${x.justificados}</td><td>${x.sinSalida}</td><td>${x.puntualidad == null ? '—' : x.puntualidad + ' %'}</td><td>${x.cumpleBono === undefined ? '' : x.cumpleBono ? '<em class="chk-etq bien">cumple</em>' : '<em class="chk-etq">no</em>'}</td><td>${x.revisar}</td></tr>`).join('') || '<tr><td colspan="14">Sin datos en estas fechas.</td></tr>'}</tbody></table></div>
      <p class="chk-suave">Bono (sugerencia): cumple quien llegó puntual o en tolerancia todas sus jornadas, sin retardos ni faltas sin justificar. No se aplica solo: Dirección lo autoriza antes de la nómina.</p>
      ${rango.dias.slice().reverse().filter(d => d.filas.length).map(d => `<details class="chk-dia"><summary>${esc(fechaLarga(d.fecha))} · ${d.filas.filter(f => f.entrada).length} llegaron${d.filas.some(f => f.situacion === 'falta') ? ' · ' + d.filas.filter(f => f.situacion === 'falta').length + ' faltas' : ''}</summary><ul class="chk-lista">${d.filas.map(f => htmlFila(f, d.fecha, rango.varias)).join('')}</ul></details>`).join('')}
      ${htmlRechazos(rango)}
      ${rango.inicio && rango.desde < rango.inicio ? `<p class="chk-suave">Las faltas se cuentan desde que se configuró el checador (${esc(fechaCorta(rango.inicio))}).</p>` : ''}`;
  }
  return `<section class="table-card chk-caja">
      <div class="chk-rango chk-rapidos"><button type="button" class="btn btn-sm btn-secondary" data-rango="semana">Esta semana</button><button type="button" class="btn btn-sm btn-secondary" data-rango="semana-pasada">Semana pasada</button><button type="button" class="btn btn-sm btn-secondary" data-rango="mes">Este mes</button><button type="button" class="btn btn-sm btn-secondary" data-rango="mes-pasado">Mes pasado</button></div>
      <div class="chk-rango"><label>Desde<input type="date" id="chk-desde" value="${esc(q.desde)}" max="${esc(est.hoy)}"></label><label>Hasta<input type="date" id="chk-hasta" value="${esc(q.hasta)}" max="${esc(est.hoy)}"></label>
        <button type="button" class="btn btn-primary" data-chk="ver"${pidiendo.has('rango') ? ' disabled aria-busy="true"' : ''}>${pidiendo.has('rango') ? 'Cargando…' : 'Ver'}</button>
        ${rango ? `<button type="button" class="btn btn-secondary" data-chk="excel">${icono('file-spreadsheet', 16)} Exportar Excel</button>` : ''}
        <button type="button" class="btn btn-secondary" data-corregir="">Corrección manual</button></div>
      ${errorDir ? `<p class="chk-alerta" role="alert">${esc(errorDir)}</p>` : ''}${cuerpo}
    </section>`;
}

// Atajos del reporte: semana (de lunes a hoy), semana pasada (lunes a domingo), mes y mes pasado
const masDias = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
function rangoRapido(que) {
  const hoyF = est.hoy, dia = new Date(hoyF + 'T12:00:00Z').getUTCDay(), lunes = masDias(hoyF, -((dia + 6) % 7));
  const inicioMes = hoyF.slice(0, 8) + '01', finPasado = masDias(inicioMes, -1);
  const r = { semana: [lunes, hoyF], 'semana-pasada': [masDias(lunes, -7), masDias(lunes, -1)], mes: [inicioMes, hoyF], 'mes-pasado': [finPasado.slice(0, 8) + '01', finPasado] }[que];
  if (!r) return;
  rangoPedido = { desde: r[0], hasta: r[1] }; rango = null; pedirDir('rango');
}

export function hojasExcel(r) {
  const resumen = { nombre: 'Resumen', columnas: [['Persona', 30], ['Programados', 12], ['Asistencias', 12], ['Puntual', 9], ['Tolerancia', 11], ['Retardos', 10], ['Retardos graves', 15], ['Minutos tarde', 14], ['Faltas', 8], ['Justificados', 12], ['Sin salida', 11], ['% puntualidad', 14], ['Cumple bono (sugerencia)', 24], ['Días por revisar', 16]],
    filas: resumirRango(r).map(x => [x.nombre, x.programados ?? '', x.asistencias, x.puntual ?? '', x.tolerancia ?? '', x.retardo ?? x.retardos, x.grave ?? '', x.minutos, x.faltas, x.justificados, x.sinSalida, x.puntualidad == null ? '' : x.puntualidad + ' %', x.cumpleBono === undefined ? '' : x.cumpleBono ? 'Sí' : 'No', x.revisar]) };
  const dias = { nombre: 'Por día', columnas: [['Fecha', 12], ['Persona', 30], ['Oficina', 24], ['Situación', 15], ['Entrada', 9], ['Sale a comer', 13], ['Regresa', 9], ['Salida', 9], ['Min. tarde', 11], ['Nivel', 14], ['Folio', 18], ['Sin salida', 10], ['Manual', 8], ['Justificante', 30], ['Señales para revisar', 60], ['Sin wifi', 9], ['Se lo hizo a sí mismo', 22]], filas: [] };
  const detalle = { nombre: 'Registros', columnas: [['Fecha', 12], ['Persona', 30], ['Oficina', 24], ['Tipo', 18], ['Hora', 8], ['Manual', 8], ['Capturó', 22], ['Motivo', 35], ['Distancia (m)', 13], ['GPS ± (m)', 10], ['Aparato', 22], ['Señales', 60], ['Válido', 8], ['Gesto de la foto', 45], ['Sin wifi', 9], ['Se lo hizo a sí mismo', 22]], filas: [] };
  r.dias.forEach(d => d.filas.forEach(f => {
    dias.filas.push([d.fecha, f.nombre, [...new Set([f.oficina, f.oficinaSalida].filter(Boolean))].join(' / '), (SITUACION[f.situacion] || [f.situacion])[0], f.entrada, f.comidaSale, f.comidaRegresa, f.salida, f.retardo || '', f.nivel ? ({ puntual: 'Puntual', tolerancia: 'En tolerancia', retardo: 'Retardo', grave: 'Retardo grave' })[f.nivel] : '', f.folio || '', f.sinSalida ? 'Sí' : '', f.manual ? 'Sí' : '', f.justificante, f.sospechas.concat(f.alterado ? ['Hay registros alterados'] : []).join(' | '), f.sinWifi ? 'Sí' : '', f.propio ? 'Sí' : '']);
    f.registros.forEach(g => detalle.filas.push([d.fecha, f.nombre, g.oficina || '', NOMBRE[g.tipo] || String(g.tipo), g.hora, g.manual ? 'Sí' : '', g.porNombre || '', g.motivo || '', g.dist == null ? '' : g.dist, g.precision == null ? '' : Math.round(g.precision), g.equipo || '', (g.sosp || []).join(' | '), g.alterado ? 'NO' : 'Sí', g.gesto || '', g.sinWifi ? 'Sí' : '', g.propio ? 'Sí' : '']));
  }));
  const avisos = { nombre: 'Avisos', columnas: [['Aviso', 100]], filas: r.alertas.map(a => [a]).concat((r.marcas || []).map(m => [m.fecha + ' ' + m.hora + ' ' + (MARCA[m.tipo] || 'Revisar') + ' · ' + m.por + ': ' + m.que])).concat(r.rechazos.map(x => [x.fecha + ' ' + x.hora + ' ' + x.nombre + ': ' + (MOTIVOS[x.motivo] || x.motivo) + (x.dist != null && x.motivo === 'lejos' ? ' (' + x.dist + ' m' + (x.ofi ? ' de ' + x.ofi : '') + ')' : x.ofi ? ' (' + x.ofi + ')' : '') + (x.con ? ' (ligado a ' + x.con + ')' : '')])) };
  return [resumen, dias, detalle, avisos];
}
async function exportar() {
  const hojas = hojasExcel(rango);
  const tipo = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let blob;
  try {
    const ExcelJS = await window.cargarExcelJS();
    const wb = new ExcelJS.Workbook();
    hojas.forEach(h => {
      const ws = wb.addWorksheet(h.nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = h.columnas.map(([header, width]) => ({ header, width }));
      h.filas.forEach(f => ws.addRow(f));
      ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D2A4A' } }; });
    });
    blob = new Blob([await wb.xlsx.writeBuffer()], { type: tipo });
  } catch (e) {
    const X = window.XLSX;
    if (!X) return aviso('No se pudo generar el Excel. Revisa tu internet.', 'error');
    const wb = X.utils.book_new();
    hojas.forEach(h => { const ws = X.utils.aoa_to_sheet([h.columnas.map(c => c[0])].concat(h.filas)); ws['!cols'] = h.columnas.map(c => ({ wch: c[1] })); X.utils.book_append_sheet(wb, ws, h.nombre); });
    blob = new Blob([X.write(wb, { type: 'array', bookType: 'xlsx' })], { type: tipo });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'checador_Maya_' + rango.desde + '_a_' + rango.hasta + '.xlsx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ── Corrección manual ──
function ventanaCorregir(persona, fecha) {
  const gente = (hoy || rango || {}).personas || [];
  if (!gente.length) return;
  const v = document.createElement('div');
  v.className = 'modal-overlay open';
  v.id = 'chk-m-corregir';
  v.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="chk-corr-t" style="max-width:520px">
    <div class="modal-head"><h3 id="chk-corr-t">Corrección manual</h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>
    <div class="modal-body chk-form">
      <p class="chk-suave">No borra nada: agrega un registro marcado como manual, con tu nombre y el motivo. Úsalo también cuando a alguien no le funcione la cámara (no lleva foto).</p>
      <label>Persona<select id="chk-c-uid"><option value="">Elige…</option>${gente.filter(p => !p.baja).map(p => `<option value="${esc(p.uid)}"${p.uid === persona ? ' selected' : ''}>${esc(p.nombre)}</option>`).join('')}</select></label>
      <label>Qué corriges<select id="chk-c-tipo">${['entrada', 'salida', 'comida_sale', 'comida_regresa', 'justificante'].map(t => `<option value="${t}">${t === 'justificante' ? 'Justificar la falta (permiso, vacaciones, festivo)' : NOMBRE[t]}</option>`).join('')}</select></label>
      <label>Fecha<input type="date" id="chk-c-fecha" value="${esc(fecha || est.hoy)}" max="${esc(est.hoy)}"></label>
      <label class="chk-c-hora">Hora<input type="time" id="chk-c-hora"></label>
      <label>Motivo<textarea id="chk-c-motivo" rows="2" maxlength="300" placeholder="Ej. se le olvidó checar la salida"></textarea></label>
      <p class="chk-aviso chk-c-mio" hidden>Vas a corregir algo tuyo. Solo se puede si nadie más administra el checador, y queda marcado como «se lo hizo a sí mismo». Si hay alguien más, pídeselo.</p>
      <p class="chk-mensaje mal" role="alert"></p>
    </div>
    <div class="modal-footer"><button type="button" class="btn btn-secondary" data-cerrar>Cancelar</button><button type="button" class="btn btn-primary" data-guardar style="width:auto">Guardar corrección</button></div></div>`;
  document.body.appendChild(v);
  $('#chk-c-tipo', v).addEventListener('change', e => { $('.chk-c-hora', v).hidden = e.target.value === 'justificante'; });
  const mio = () => { $('.chk-c-mio', v).hidden = $('#chk-c-uid', v).value !== est.uid; };
  $('#chk-c-uid', v).addEventListener('change', mio); mio();
  v.addEventListener('click', async e => {
    if (e.target.closest('.modal-close, [data-cerrar]')) return v.remove();
    const b = e.target.closest('[data-guardar]');
    if (!b) return;
    const d = { accion: 'admin_corregir', uid: $('#chk-c-uid', v).value, tipo: $('#chk-c-tipo', v).value, fecha: $('#chk-c-fecha', v).value, hora: $('#chk-c-hora', v).value, motivo: $('#chk-c-motivo', v).value };
    b.disabled = true;
    try {
      await api(d);
      v.remove();
      aviso('Corrección guardada', 'success');
      hoy = null; cargadoEn = 0;
      if (pestana === 'reporte' && rangoPedido) pedirDir('rango'); else pedirDir('hoy');
    } catch (x) { b.disabled = false; $('.chk-mensaje', v).textContent = x.message; }
  });
}

// ── Ajustes ──
const opcion = (nombre, valor, marcado, titulo, ayuda) => `<label class="chk-casilla"><input type="radio" name="${nombre}" value="${esc(valor)}"${marcado ? ' checked' : ''}><span><b>${esc(titulo)}</b>${ayuda ? `<small>${esc(ayuda)}</small>` : ''}</span></label>`;
const casilla = (nombre, marcado, titulo, ayuda, valor) => `<label class="chk-casilla"><input type="checkbox" name="${nombre}"${valor != null ? ` value="${esc(valor)}"` : ''}${marcado ? ' checked' : ''}><span><b>${esc(titulo)}</b>${ayuda ? `<small>${esc(ayuda)}</small>` : ''}</span></label>`;
// En cuáles oficinas puede checar (igual que lo decide el servidor)
function oficinasDeQuien(c, uid) {
  const a = (c.asignadas || {})[uid];
  const l = a === '*' ? c.oficinas : c.oficinas.filter(o => Array.isArray(a) && a.includes(o.id));
  return l.length ? l : c.oficinas.slice(0, 1);
}
const checanEn = (c, gente, id) => gente.filter(u => !c.excluidos.includes(u.uid) && oficinasDeQuien(c, u.uid).some(o => o.id === id));
const conWifi = o => o.redes.some(r => r.sirve);
// El wifi se enseña con nombre; los números solo en el detalle plegado
function htmlWifi(o) {
  if (!o.redes.length) return '<p>Wifi: <b>todavía no está registrado.</b></p>';
  const n = o.redes.length, titulo = i => 'Wifi de ' + o.nombre + (n > 1 ? ' (' + (i + 1) + ' de ' + n + ')' : '');
  return `<ul class="chk-chicas chk-wifis">${o.redes.map((r, i) => `<li><span><b>${esc(titulo(i))}</b>
      <small>registrado el ${esc(fechaCorta(fechaDe(r.desde)))}${r.pc ? ' · lo mantiene al día la computadora fija' : ''}</small>
      ${!r.sirve ? '<em class="chk-etq mal">✗ no sirve: es de Relay privado o VPN. Quítalo.</em>' : r.coincide ? '<em class="chk-etq bien">✓ coincide con donde estás</em>' : '<em class="chk-etq">no coincide con donde estás</em>'}</span>
      <button type="button" class="btn btn-sm btn-secondary" data-quitar-red="${esc(r.ip)}" data-of="${esc(o.id)}">Quitar</button></li>`).join('')}</ul>
    <details class="chk-tecnico" data-clave="tec|${esc(o.id)}"><summary>Detalle técnico</summary><ul class="chk-detalle">${o.redes.map((r, i) => `<li>${esc(titulo(i))}: <code>${esc(r.ip)}</code></li>`).join('')}<li>Este aparato ahorita: <code>${esc(ajustes.ip || 'no se ve')}</code></li></ul></details>`;
}
function htmlPc(c, o) {
  const pc = (c.computadoras || []).find(p => p.oficina === o.id);
  if (!pc) return ES_MOVIL ? '' : `<button type="button" class="btn btn-secondary chk-ancho" data-marcar-pc="${esc(o.id)}">Esta es la computadora fija de esta oficina (opcional)</button>`;
  const esta = marcaPc().id === pc.id;
  return `<div class="chk-pc"><p><b>Computadora fija:</b> ${esc(pc.equipo)}${esta ? ' <em class="chk-etq bien">es esta</em>' : ''}</p>
    <p class="chk-suave">La marcó ${esc(pc.por)} el ${esc(fechaCorta(fechaDe(pc.desde)))}. Mantiene el wifi al día solo mientras tenga el gestor abierto con la sesión de ${esc(pc.por)}.</p>
    <button type="button" class="btn btn-secondary chk-ancho" data-quitar-pc="${esc(pc.id)}">Dejar de usarla</button></div>`;
}
function htmlComputadora(c) {
  const h = c.pcHist || [];
  return `<details class="table-card chk-caja chk-sobre-pc" data-clave="sobre-pc"><summary>Computadora fija (opcional): qué hace y su historial</summary>
    <p class="chk-suave">Si el internet de una oficina cambia seguido, una computadora que <b>siempre se queda ahí</b> puede actualizar el wifi sola. Se marca desde esa computadora, conectada al wifi, con el botón de su oficina.</p>
    <ul class="chk-puntos"><li>Solo reemplaza el wifi que ella misma puso: no toca los registrados a mano ni los de otras oficinas.</li>
    <li>Cambia algo solo si su ubicación sigue en la oficina. Nunca acepta Relay privado, VPN conocidas ni el internet de otra oficina, y máximo 4 cambios al día.</li>
    <li>Si algo no cuadra, no cambia nada y lo ves en "Hoy".</li></ul>
    <p class="chk-aviso"><b>Riesgo que queda:</b> la ubicación de una computadora se puede falsear con conocimientos, y alguien que use esa computadora con tu sesión abierta (o que se la lleve a un lugar muy cercano a la oficina) podría cambiar el wifi. Una VPN que no esté en la lista tampoco se reconoce, y si la computadora se conecta a los datos de un celular dentro de la oficina, tomaría ese internet. No la uses en una laptop que se va a casa. Sin ella todo funciona igual: se registra a mano.</p>
    <ul class="chk-detalle">${h.map(x => `<li><b>${esc(fechaCorta(fechaDe(x.t)))} ${esc(horaDe(x.t))}</b> ${esc(x.nombreOficina)} · ${esc(x.equipo)}: ${esc(x.texto)}</li>`).join('') || '<li>Todavía no hay computadoras marcadas ni cambios.</li>'}</ul>
    ${h.some(x => x.ahora) ? `<details class="chk-tecnico" data-clave="tec|pc"><summary>Detalle técnico</summary><ul class="chk-detalle">${h.filter(x => x.ahora).map(x => `<li>${esc(fechaCorta(fechaDe(x.t)))} ${esc(horaDe(x.t))}: ${x.antes ? '<code>' + esc(x.antes) + '</code> → ' : ''}<code>${esc(x.ahora)}</code></li>`).join('')}</ul></details>` : ''}
  </details>`;
}
// Tarjeta NFC de una oficina: estado y botones. El enlace con la clave solo se ve un rato, después de crear, cambiar o ver
let enlaceVisible = null; // { oficina, enlace, t }: se esconde solo a los 3 minutos
function htmlNfcOficina(o) {
  const t = o.nfc || { activo: false, desde: null };
  const ver = enlaceVisible && enlaceVisible.oficina === o.id && Date.now() - enlaceVisible.t < 180000 ? enlaceVisible.enlace : '';
  const id = esc(o.id);
  return `<div class="chk-nfc-of"><p><b>Tarjeta NFC:</b> ${t.activo ? 'creada' + (t.desde ? ' el ' + esc(fechaCorta(fechaDe(t.desde))) : '') + ' <em class="chk-etq bien">lista</em>' : '<b>todavía no la creas.</b>'}</p>
    ${t.activo ? `<div class="chk-nfc-botones">
      <button type="button" class="btn btn-secondary" data-nfc="ver" data-of="${id}">Ver enlace</button>
      <button type="button" class="btn btn-secondary" data-nfc="cambiar" data-of="${id}">Cambiar la clave</button>
      <button type="button" class="btn btn-secondary" data-nfc="quitar" data-of="${id}">Quitar</button></div>`
    : `<button type="button" class="btn btn-secondary chk-ancho" data-nfc="crear" data-of="${id}">Crear la tarjeta</button>`}
    ${ver ? `<div class="chk-nfc-enlace"><label>Enlace de la tarjeta (secreto: no lo compartas)<input type="text" readonly value="${esc(ver)}" aria-label="Enlace de la tarjeta NFC de ${esc(o.nombre)}"></label>
      <div class="chk-nfc-botones"><button type="button" class="btn btn-sm btn-secondary" data-copiar>Copiar enlace</button>
      ${hayNdef() ? `<button type="button" class="btn btn-sm btn-primary" data-nfc="escribir" data-of="${id}">Escribir en una tarjeta</button>` : ''}
      <button type="button" class="btn btn-sm btn-secondary" data-nfc="ocultar" data-of="${id}">Ocultar</button></div></div>` : ''}
    <details class="chk-tecnico" data-clave="nfc-ayuda|${id}"><summary>Cómo preparar la tarjeta</summary>
      <ol class="chk-puntos">
        <li>Compra etiquetas o tarjetas NFC que se puedan escribir: <b>NTAG213, NTAG215 o NTAG216</b>.</li>
        <li>Toca <b>"Crear la tarjeta"</b> y luego <b>"Copiar enlace"</b>.</li>
        <li><b>Android (con Chrome):</b> toca "Escribir en una tarjeta" y acerca la tarjeta a la parte de atrás del celular.</li>
        <li><b>iPhone:</b> instala la app gratis <b>NFC Tools</b>. Entra a <b>Escribir</b> &gt; <b>Agregar un registro</b> &gt; <b>URL</b>, pega el enlace, toca <b>Escribir</b> y acerca la tarjeta a la parte de arriba del iPhone.</li>
        <li>Pega la tarjeta en la oficina (si es sobre metal, usa una etiqueta especial para metal) y pruébala con tu celular.</li>
      </ol>
      <p class="chk-suave">Cualquiera que tenga el enlace puede checar sin estar en la oficina: no lo mandes por mensaje ni lo dejes a la vista. Si se filtra, toca "Cambiar la clave" y escribe de nuevo la tarjeta (las anteriores dejan de servir).</p>
    </details></div>`;
}
function htmlOficina(c, o, i) {
  const aqui = checanEn(c, ajustes.equipo, o.id).map(u => u.nombre);
  const sirven = ['ubicacion', 'red', 'nfc'].filter(k => c.requiere[k] && (k === 'ubicacion' ? o.oficina : k === 'red' ? conWifi(o) : o.nfc && o.nfc.activo));
  const alguno = c.modoPresencia === 'alguno' && ['ubicacion', 'red', 'nfc'].filter(k => c.requiere[k]).length >= 2 && sirven.length > 0;
  const falta = [c.requiere.ubicacion && !o.oficina ? 'su ubicación' : '', c.requiere.red && !conWifi(o) ? 'su wifi' : '', c.requiere.nfc && !(o.nfc && o.nfc.activo) ? 'su tarjeta NFC' : ''].filter(Boolean).join(' y ');
  return `<section class="table-card chk-caja chk-oficina" data-oficina="${esc(o.id)}">
      <label class="chk-corto">Nombre de la oficina<input type="text" name="of-nombre" maxlength="40" value="${esc(o.nombre)}"></label>
      ${falta ? (alguno ? `<p class="chk-aviso">Falta registrar ${falta}: ese candado no sirve aquí, pero se puede checar con los otros que estén prendidos.</p>` : `<p class="chk-alerta" role="alert">Falta registrar ${falta}: aquí nadie puede checar${aqui.length ? ' (' + esc(aqui.join(', ')) + ')' : ''}.</p>`) : ''}
      <p>Ubicación: ${o.oficina ? `registrada, <a href="https://www.google.com/maps?q=${Number(o.oficina.lat)},${Number(o.oficina.lng)}" target="_blank" rel="noopener">ver en el mapa</a>` : '<b>todavía no está registrada.</b>'}</p>
      <button type="button" class="btn btn-primary chk-ancho" data-ubicar="${esc(o.id)}">${icono('map-pin', 16)} Usar mi ubicación actual</button>
      <details class="chk-coord" data-clave="coord|${esc(o.id)}"><summary>${icono('map-pin', 16)} Elegir la ubicación en el mapa (para computadora)</summary>
        <p class="chk-suave">Busca la dirección, acércate y <b>toca el lugar exacto</b> de la oficina. El círculo es hasta dónde se puede checar (el radio de abajo).</p>
        <div class="chk-dos chk-busca"><label>Dirección o colonia<input type="search" autocomplete="off" data-mapa-buscar placeholder="Ej. Av. Juárez 100, Puebla"></label>
        <button type="button" class="btn btn-secondary" data-mapa-ir="${esc(o.id)}">Buscar</button></div>
        <div class="chk-mapa" data-mapa role="application" aria-label="Mapa para elegir la ubicación de la oficina"></div>
        <p class="chk-suave" data-mapa-info>Cargando el mapa…</p>
        <button type="button" class="btn btn-primary chk-ancho" data-mapa-guardar="${esc(o.id)}" disabled>Guardar el punto elegido</button>
        <p class="chk-suave">¿Prefieres pegar números? En Google Maps da clic derecho sobre la oficina y toca los dos números de arriba (por ejemplo <code>19.4326, -99.1332</code>).</p>
        <div class="chk-dos"><label>Coordenadas<input type="text" inputmode="decimal" autocomplete="off" data-coord-campo placeholder="19.4326, -99.1332"></label></div>
        <button type="button" class="btn btn-secondary chk-ancho" data-coord="${esc(o.id)}">Guardar estas coordenadas</button>
      </details>
      ${htmlWifi(o)}
      <button type="button" class="btn btn-secondary chk-ancho" data-red="${esc(o.id)}">Registrar el wifi de esta oficina</button>
      ${htmlPc(c, o)}
      ${htmlNfcOficina(o)}
      <p class="chk-mensaje" role="status"></p>
      <div class="chk-ayuda-oficina"></div>
      <div class="chk-dos"><label>Radio permitido (metros)<input type="number" name="of-radio" min="30" max="1000" value="${Number(o.radio)}"></label>
      <label>Precisión mínima del GPS (± metros)<input type="number" name="of-precision" min="20" max="500" value="${Number(o.precisionMax)}"></label></div>
      ${c.oficinas.length > 1 ? `<p class="chk-suave">Checan aquí: ${esc(aqui.join(', ') || 'nadie todavía (asígnalo en "Oficina de cada quien")')}</p>` : ''}
      ${i ? `<button type="button" class="btn btn-secondary chk-ancho" data-quitar-oficina="${esc(o.id)}">Quitar esta oficina</button>` : ''}
    </section>`;
}
function htmlOficinas(c) {
  const sinWifi = c.oficinas.filter(o => !conWifi(o) && checanEn(c, ajustes.equipo, o.id).length);
  const pendiente = !c.requiere.red && c.oficinas.some(conWifi) && c.oficinas.length > 1;
  const oculta = !!(ajustes.conexion && ajustes.conexion.oculta);
  return `<section class="table-card chk-caja"><h3>Oficinas</h3>
      <p class="chk-suave">El sistema reconoce cada wifi por el internet por el que sales cuando estás conectado a él. No tienes que ver ni escribir números. Si tu proveedor de internet cambia, se registra de nuevo.</p>
      ${oculta ? '<p class="chk-alerta" role="alert">Este aparato está escondiendo su internet (Relay privado o VPN): desde aquí no se puede registrar ningún wifi.</p>' + htmlPasos(ES_IPHONE ? 'iphone' : 'vpn') : ''}
      <button type="button" class="btn btn-secondary chk-ancho" data-chk="probar">${icono('circle-check', 16)} Probar mi conexión</button>
      <p class="chk-suave">La ubicación y el wifi de cada oficina se registran estando físicamente ahí.</p>
      
    </section>
    ${c.oficinas.map((o, i) => htmlOficina(c, o, i)).join('')}
    <button type="button" class="btn btn-secondary chk-ancho" data-chk="agregar">${icono('map-pin', 16)} Agregar oficina</button>
    ${htmlComputadora(c)}`;
}
function htmlAsignar(c, gente, mia) {
  if (c.oficinas.length < 2) return '';
  return `<section class="table-card chk-caja"><h3>Oficina de cada quien</h3>
      <p class="chk-suave">Marca dónde puede checar cada persona. Con varias, puede checar en cualquiera de las marcadas. Asigna a alguien cuando esa oficina ya tenga registrado lo que se exige. Al terminar toca "Guardar ajustes".</p>
      ${gente.map(u => {
        const todas = (c.asignadas || {})[u.uid] === '*', suyas = oficinasDeQuien(c, u.uid).map(o => o.id);
        return `<div class="chk-asignar" data-uid="${esc(u.uid)}" role="group" aria-label="Oficinas de ${esc(u.nombre)}"><b>${esc(u.nombre)}</b>
          <div class="chk-dias">${mia(u.uid, c.oficinas.map(o => casilla('ofi', suyas.includes(o.id), o.nombre, '', o.id)).join('') + casilla('ofi-todas', todas, 'Todas (también las nuevas)', ''))}</div></div>`;
      }).join('')}
    </section>`;
}
function htmlAjustes() {
  if (!ajustes) return `<section class="table-card chk-caja">${pidiendo.has('ajustes') ? (window.mayaCarga ? window.mayaCarga.html('lista', 4) : '<p class="chk-suave">Cargando…</p>') : ''}${errorDir ? `<p class="chk-alerta" role="alert">${esc(errorDir)}</p><button type="button" class="btn btn-secondary" data-chk="ajustes">Reintentar</button>` : ''}</section>`;
  const c = ajustes.config, gente = ajustes.equipo;
  const modo = c.modoPresencia === 'alguno' ? 'alguno' : 'todos';
  const roto = ajustes.estadoConfig === 'alterada' || ajustes.estadoConfig === 'borrada';
  const yo = ajustes.yo || {}, bloqueo = yo.bloqueo || '';
  const mia = (uid, html) => (bloqueo && uid === yo.uid ? html.replace(/<input /g, '<input disabled data-fijo ') : html);
  return `<form class="chk-ajustes" onsubmit="return false">
    ${roto ? '<div class="chk-alerta" role="alert">La configuración fue modificada o borrada por fuera del sistema. Revisa todo y guarda. Habrá que volver a registrar las oficinas que falten, ligar teléfonos y crear los enlaces de pantalla.</div>' : ''}
    ${ajustes.estadoConfig === 'nueva' ? '<p class="chk-aviso">Para empezar: párate en la oficina con tu teléfono y toca "Usar mi ubicación actual".</p>' : ''}
    ${htmlOficinas(c)}
    <section class="table-card chk-caja"><h3>Qué se exige para checar</h3>
      <p class="chk-suave">Con la ubicación, un teléfono por persona y la foto, cada quien checa entrada y salida solo con su teléfono. Lo demás es opcional.</p>
      <fieldset class="chk-modo"><legend>Cómo se comprueba que está en la oficina</legend>
        ${opcion('modoPresencia', 'alguno', modo === 'alguno', 'Basta con uno: ubicación, wifi o tarjeta NFC (lo que tenga prendido)', 'Puede checar si cumple cualquiera. Por ejemplo, con solo acercar el celular a la tarjeta, aunque el GPS no sea preciso.')}
        ${opcion('modoPresencia', 'todos', modo !== 'alguno', 'Todos los que estén prendidos a la vez', 'Tiene que cumplir a la vez la ubicación, el wifi y la tarjeta que tengas prendidos.')}
        <p class="chk-suave">Su cuenta, el teléfono ligado, la foto (si está activada) y el código de pantalla (si está activado) se piden siempre, sea cual sea la opción. Si solo hay un candado de presencia prendido, las dos opciones son iguales.</p>
      </fieldset>
      ${casilla('r-ubicacion', c.requiere.ubicacion, 'Ubicación (GPS)', 'Solo deja checar dentro del radio de su oficina.')}
      ${casilla('r-telefono', c.requiere.telefono, 'Un teléfono por persona', 'El primero queda ligado y no sirve para checar a nadie más; solo Dirección lo libera.')}
      ${casilla('r-red', c.requiere.red, 'Solo con el wifi de su oficina', 'Opcional. Pide estar en el wifi de su oficina, a la entrada y a la salida (junto con la ubicación, o como una forma más de checar si eliges "Basta con uno"). Si no lo marcas, con que coincida la ubicación basta. Para activarlo, primero registra el wifi de cada oficina con gente.')}
      ${casilla('r-qr', c.requiere.qr, 'Código de la pantalla de la oficina (opcional, solo al llegar)', 'Candado extra: al llegar se escribe el código que muestra una computadora o tableta de la oficina. A la salida nunca se pide.')}
      ${casilla('r-nfc', c.requiere.nfc, 'Tarjeta NFC de la oficina (opcional)', 'Candado extra: para checar hay que acercar el celular a una tarjeta NFC pegada en la oficina. Para activarlo, primero crea la tarjeta de una oficina con gente (en el bloque "Tarjeta NFC" de cada oficina).')}
      ${c.requiere.nfc && (ajustes.faltaNfc || []).length ? (modo === 'alguno' ? `<p class="chk-aviso">Falta crear la tarjeta NFC de: <b>${esc(ajustes.faltaNfc.join(', '))}</b>. Ahí se podrá checar con los otros candados que estén prendidos.</p>` : `<p class="chk-alerta" role="alert">Falta crear la tarjeta NFC de: <b>${esc(ajustes.faltaNfc.join(', '))}</b>. Ahí nadie puede checar con ese candado.</p>`) : ''}
    </section>
    <section class="table-card chk-caja"><h3>Foto al checar</h3>
      ${casilla('foto', c.foto, 'Pedir foto en vivo al checar entrada y salida', 'Se toma en ese momento con un gesto al azar. Sirve para descubrir a quien cheque por otro: revisa las fotos en "Hoy".')}
      <label class="chk-corto">Borrar las fotos después de (días)<input type="number" name="fotoDias" min="7" max="365" value="${c.fotoDias}"></label>
      <p class="chk-suave">Cada persona ve un aviso de privacidad antes de su primera foto. Las fotos solo las ve quien administra el checador. Al borrarse, el registro sigue valiendo.</p>
    </section>
    <section class="table-card chk-caja"><h3>Horario</h3>
      <div class="chk-dos"><label>Hora de entrada<input type="time" name="horaEntrada" value="${esc(c.horaEntrada)}"></label>
      <label>Tolerancia (minutos)<input type="number" name="tolerancia" min="0" max="120" value="${c.tolerancia}"></label>
      <label>Retardo grave después de (minutos)<input type="number" name="limiteGrave" min="1" max="240" value="${c.limiteGrave ?? 40}"></label></div>
      <p class="chk-suave">Con entrada 08:00, tolerancia 15 y grave 40: hasta 08:00 puntual, 08:01–08:15 en tolerancia, 08:16–08:40 retardo y después retardo grave.</p>
      ${casilla('decirNivel', c.decirNivel !== false, 'Decirle a cada quien cómo llegó', 'En su recibo (pantalla y WhatsApp) sale «Puntual», «Retardo»… Si lo apagas, solo ve su hora y su folio.')}
      <p class="chk-etiqueta">Días laborales</p><div class="chk-dias">${DIAS.map(([n, t]) => casilla('dia', c.dias.includes(n), t, '', n)).join('')}</div>
      ${casilla('comida', c.comida, 'Registrar también la comida', 'Agrega los botones "Salgo a comer" y "Regreso de comer".')}
    </section>
    <section class="table-card chk-caja"><h3>Quién checa</h3><p class="${bloqueo ? 'chk-aviso' : 'chk-suave'}">${bloqueo ? 'Lo tuyo (si checas, tu wifi, tu oficina y tu teléfono) aparece apagado. ' + esc(bloqueo) : 'Nadie más administra el checador: puedes cambiar lo tuyo, pero queda marcado como «se lo hizo a sí mismo».'}</p><div class="chk-gente">${gente.map(u => mia(u.uid, casilla('checa', !c.excluidos.includes(u.uid), u.nombre, '', u.uid))).join('')}</div>
      <h3>Sin candado de wifi</h3><p class="chk-suave">Marca solo a personas de confianza a las que no se les pueda pedir el wifi. Se les sigue pidiendo la ubicación, su teléfono y la foto. En "Hoy" y en el Reporte, lo que chequen fuera del wifi dice «sin wifi».</p>
      <div class="chk-gente">${gente.map(u => { const q = (c.sinWifiDe || {})[u.uid]; return mia(u.uid, casilla('sinwifi', (c.sinWifi || []).includes(u.uid), u.nombre, q ? 'Lo puso ' + q.por + ' el ' + fechaCorta(fechaDe(q.t)) : '', u.uid)); }).join('')}</div>
      <h3>Quién administra el checador</h3><p class="chk-suave">Solo ellos ven las asistencias y cambian estos ajustes (deben tener rol Dirección).</p>
      <div class="chk-gente">${gente.filter(u => u.rol === 'admin').map(u => casilla('admin', !c.admins.length || c.admins.includes(u.uid), u.nombre, '', u.uid)).join('')}</div>
    </section>
    ${htmlAsignar(c, gente, mia)}
    <p class="chk-mensaje chk-final ${errorDir ? 'mal' : ''}" role="alert">${esc(errorDir)}</p>
    <button type="button" class="btn btn-primary chk-guardar" data-chk="guardar">Guardar ajustes</button>
    <section class="table-card chk-caja"><h3>Teléfonos ligados</h3>
      <ul class="chk-chicas">${c.telefonos.map(t => `<li><span><b>${esc(t.nombre)}</b><small>${esc(t.equipo)} · desde ${esc(fechaCorta(fechaDe(t.desde)))}</small></span><button type="button" class="btn btn-sm btn-secondary" data-liberar="${esc(t.uid)}" data-nombre="${esc(t.nombre)}"${bloqueo && t.uid === yo.uid ? ' disabled title="Lo tiene que liberar otra persona que administre"' : ''}>Liberar</button></li>`).join('') || '<li class="chk-suave">Ninguno todavía.</li>'}</ul>
    </section>
    <details class="table-card chk-caja"${c.requiere.qr || c.kioscos.length ? ' open' : ''}><summary>Pantalla de la oficina (opcional)</summary>
      <p class="chk-suave">No hace falta para checar. Solo sirve si activas el código de pantalla: muestra un código que cambia cada 30 segundos. Ábrela aquí, o crea un enlace para una tableta: ese enlace solo muestra códigos, no entra al sistema. Quien lo tenga puede ver los códigos desde donde sea: no lo compartas. Si la pantalla se va a quedar sola, usa el enlace en un aparato donde nadie haya iniciado sesión.</p>
      <button type="button" class="btn btn-secondary chk-ancho" data-chk="pantalla">Mostrar la pantalla en este aparato</button>
      <ul class="chk-chicas">${c.kioscos.map(k => `<li><span><b>${esc(k.nombre)}</b><input type="text" readonly value="${esc(location.origin + '/#kiosco=' + k.token)}" aria-label="Enlace de ${esc(k.nombre)}"></span><button type="button" class="btn btn-sm btn-secondary" data-copiar>Copiar</button><button type="button" class="btn btn-sm btn-secondary" data-quitar-kiosco="${esc(k.id)}">Quitar</button></li>`).join('')}</ul>
      <button type="button" class="btn btn-secondary chk-ancho" data-chk="enlace">Crear enlace de pantalla</button>
    </details>
    ${htmlMarcas(c.marcas)}
    <details class="table-card chk-caja"><summary>Historial de cambios</summary><ul class="chk-detalle">${c.bitacora.map(b => `<li><b>${esc(fechaCorta(fechaDe(b.t)))} ${esc(horaDe(b.t))}</b> ${esc(b.por)}: ${esc(b.que)}</li>`).join('') || '<li>Sin cambios.</li>'}</ul></details>
  </form>`;
}
function leerFormulario() {
  const f = $('.chk-ajustes', mod);
  const v = n => $(`[name="${n}"]`, f);
  const marcados = n => $$(`[name="${n}"]`, f).filter(x => x.checked).map(x => x.value);
  return {
    oficinas: $$('.chk-oficina', f).map(b => ({ id: b.dataset.oficina, nombre: $('[name="of-nombre"]', b).value, radio: Number($('[name="of-radio"]', b).value), precisionMax: Number($('[name="of-precision"]', b).value) })),
    asignadas: Object.fromEntries($$('.chk-asignar', f).map(b => [b.dataset.uid, $('[name="ofi-todas"]', b).checked ? '*' : $$('[name="ofi"]', b).filter(x => x.checked).map(x => x.value)])),
    horaEntrada: v('horaEntrada').value, tolerancia: Number(v('tolerancia').value), limiteGrave: Number(v('limiteGrave').value), decirNivel: v('decirNivel').checked,
    dias: marcados('dia').map(Number), comida: v('comida').checked, foto: v('foto').checked, fotoDias: Number(v('fotoDias').value),
    modoPresencia: (($$('[name="modoPresencia"]', f).find(x => x.checked) || {}).value) === 'alguno' ? 'alguno' : 'todos',
    requiere: { ubicacion: v('r-ubicacion').checked, qr: v('r-qr').checked, telefono: v('r-telefono').checked, red: v('r-red').checked, nfc: v('r-nfc').checked },
    excluidos: $$('[name="checa"]', f).filter(x => !x.checked).map(x => x.value), sinWifi: marcados('sinwifi'), admins: marcados('admin')
  };
}
// Lo que Dirección cambió en el formulario y aún no guarda: viaja junto con los botones de las oficinas para que no
// se pierda (y solo eso, para no encimar lo demás)
let inicial = null;
function pendientes() {
  const f = leerFormulario(), x = {};
  const distinto = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  Object.keys(f).forEach(k => {
    if (k === 'oficinas') {
      const l = f.oficinas.filter(o => distinto(o, inicial.oficinas.find(i => i.id === o.id)));
      if (l.length) x.oficinas = l;
    } else if (k === 'asignadas') {
      const l = Object.keys(f.asignadas).filter(u => distinto(f.asignadas[u], inicial.asignadas[u]));
      if (l.length) x.asignadas = Object.fromEntries(l.map(u => [u, f.asignadas[u]]));
    } else if (distinto(f[k], inicial[k])) x[k] = f[k];
  });
  return x;
}
// Guarda y vuelve a pintar con lo que quedó en el servidor. Si falla, lo capturado se queda en pantalla
async function cambiarAjustes(datos, listo, oficina) {
  if (pidiendo.has('guardar')) return false;
  pidiendo.add('guardar');
  if (datos.accion !== 'admin_nfc') enlaceVisible = null;
  const botones = $$('.chk-ajustes button', mod).filter(b => !b.disabled);
  botones.forEach(b => { b.disabled = true; });
  try {
    ajustes = await api(datos);
    errorDir = ''; cargadoEn = 0; hoy = rango = null;
    pidiendo.delete('guardar');
    aviso(typeof listo === 'function' ? listo(ajustes) : listo, 'success');
    await cargarEstado(true);
    pintar(true);
    return true;
  } catch (e) {
    pidiendo.delete('guardar');
    errorDir = e.message;
    botones.forEach(b => { b.disabled = false; });
    mensajeAjustes(oficina, e.message, 'mal');
    aviso(e.message, 'error');
    return false;
  }
}
// El mensaje sale junto a la oficina que se estaba tocando; si no, arriba de "Guardar ajustes"
function mensajeAjustes(oficina, texto, tipo) {
  const caja = oficina && $$('.chk-oficina', mod).find(b => b.dataset.oficina === oficina);
  const m = caja ? $('.chk-mensaje', caja) : $('.chk-ajustes .chk-final', mod);
  if (m) {
    m.textContent = texto; m.className = 'chk-mensaje ' + (caja ? '' : 'chk-final ') + (tipo || '');
    if (texto) { try { m.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (x) { /* navegador viejo */ } }
  }
}
const oficinaGuardada = id => ajustes.config.oficinas.find(o => o.id === id);
let buscandoOficina = false, buscandoDesde = 0;
// Una sola cosa a la vez por pantalla. Si ya hay otra en curso, lo dice (antes no hacía nada y parecía descompuesto)
function ocupada(id) {
  if (buscandoOficina && Date.now() - buscandoDesde < 45000) { mensajeAjustes(id, 'Espera un momento: todavía estoy terminando lo anterior.', 'mal'); return true; }
  buscandoOficina = true; buscandoDesde = Date.now();
  return false;
}
async function usarAqui(id) {
  const o = oficinaGuardada(id);
  if (!o || ocupada(id)) return;
  const forma = $('.chk-ajustes', mod);
  mensajeAjustes(id, 'Buscando tu ubicación…');
  try {
    const u = await pedirUbicacion(30);
    if (!forma.isConnected) return;
    mensajeAjustes(id, '');
    if (u.precision > 100) throw new Error('El GPS está muy impreciso aquí (±' + Math.round(u.precision) + ' m). ' + (ES_MOVIL ? 'Activa "Ubicación precisa" para tu navegador (Ajustes > Privacidad y seguridad > Localización), sal a un lugar abierto o ' : 'Hazlo con un teléfono, cerca de una ventana o de la puerta, o ') + 'elige el punto en el mapa de abajo.');
    const cerca = ajustes.config.oficinas.find(x => x.id !== id && x.oficina && metrosEntre(x.oficina, u) <= x.radio);
    if (!await confirmar('¿Estás AHORA dentro de "' + o.nombre + '"?\n\nSe registrará el lugar donde estás como su ubicación' + (o.oficina ? ' (reemplaza la anterior)' : '') + '.\nPrecisión del GPS: ±' + Math.round(u.precision) + ' m.' + (cerca ? '\n\nOJO: este lugar queda dentro de "' + cerca.nombre + '". Si no estás en "' + o.nombre + '", cancela.' : ''))) { mensajeAjustes(id, 'Cancelado: no se guardó nada.'); return; }
    await cambiarAjustes({ accion: 'admin_oficina', oficina: id, punto: { lat: u.lat, lng: u.lng }, cambios: pendientes() }, 'Ubicación de "' + o.nombre + '" registrada', id);
  } catch (e) { mensajeAjustes(id, e.message, 'mal'); }
  finally { buscandoOficina = false; }
}
async function ponerCoordenadas(id) {
  const caja = $$('.chk-oficina', mod).find(b => b.dataset.oficina === id);
  const campo = caja && $('[data-coord-campo]', caja);
  const n = String((campo && campo.value) || '').replace(/[°º]/g, ' ').match(/-?\d+(?:[.,]\d+)?/g) || [];
  const lat = Number((n[0] || '').replace(',', '.')), lng = Number((n[1] || '').replace(',', '.'));
  if (n.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return mensajeAjustes(id, 'No se entendieron las coordenadas. Deben ser dos números, por ejemplo 19.4326, -99.1332 (en México, el segundo lleva signo menos).', 'mal');
  return guardarPunto(id, lat, lng);
}
async function guardarPunto(id, lat, lng) {
  const o = oficinaGuardada(id);
  if (!o || ocupada(id)) return;
  try {
    if (lat < 14 || lat > 33 || lng < -119 || lng > -86) throw new Error('Esas coordenadas no caen en México. Revisa que copiaste los dos números completos (el segundo lleva signo menos, por ejemplo -99.1332).');
    const cerca = ajustes.config.oficinas.find(x => x.id !== id && x.oficina && metrosEntre(x.oficina, { lat, lng }) <= x.radio);
    if (cerca) throw new Error('Ese lugar queda dentro de "' + cerca.nombre + '". Revisa que las coordenadas sean de "' + o.nombre + '".');
    const guardado = await cambiarAjustes({ accion: 'admin_oficina', oficina: id, punto: { lat, lng }, cambios: pendientes() }, 'Ubicación de "' + o.nombre + '" registrada. Abre "ver en el mapa" para confirmar que es el lugar correcto.', id);
    if (guardado) delete puntoElegido[id];
  } catch (e) { mensajeAjustes(id, e.message, 'mal'); }
  finally { buscandoOficina = false; }
}
// ── Mapa para elegir la ubicación (computadora) ──
// Leaflet y OpenStreetMap: gratis y sin llaves. Se descargan solo cuando se abre el mapa. Lo que se escribe en "Buscar"
// se manda a Nominatim (el buscador de OpenStreetMap) y nada más.
const puntoElegido = {}, mapas = new Map();
let cargandoMapa = null;
function cargarMapa() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (cargandoMapa) return cargandoMapa;
  cargandoMapa = new Promise((si, no) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    const reloj = setTimeout(() => { cargandoMapa = null; s.remove(); no(new Error('tardó')); }, 12000);
    s.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';
    s.onload = () => { clearTimeout(reloj); window.L ? si(window.L) : (cargandoMapa = null, no(new Error('vacío'))); };
    s.onerror = () => { clearTimeout(reloj); cargandoMapa = null; s.remove(); no(new Error('sin conexión')); };
    document.head.appendChild(s);
  });
  return cargandoMapa;
}
async function iniciarMapa(caja) {
  const id = caja.dataset.oficina, o = oficinaGuardada(id), div = $('[data-mapa]', caja), info = $('[data-mapa-info]', caja);
  if (!o || !div) return;
  if (div.dataset.listo) { const m = mapas.get(id); if (m) setTimeout(() => { try { m.invalidateSize(); } catch (e) { /* ya no existe */ } }, 100); return; }
  div.dataset.listo = '1';
  let L;
  try { L = await cargarMapa(); } catch (e) {
    delete div.dataset.listo;
    if (info) info.textContent = 'No se pudo cargar el mapa (revisa tu internet). Puedes pegar las coordenadas con el campo de abajo.';
    return;
  }
  if (!div.isConnected) return;
  try { const viejo = mapas.get(id); if (viejo) viejo.remove(); } catch (e) { /* ya no existía */ }
  const centro = o.oficina ? [o.oficina.lat, o.oficina.lng] : [23.6, -102.5];
  const mapa = L.map(div, { center: centro, zoom: o.oficina ? 17 : 5, scrollWheelZoom: true });
  mapas.set(id, mapa);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa);
  let marca = null, aro = null;
  const poner = (lat, lng, nuevo) => {
    if (marca) { marca.setLatLng([lat, lng]); aro.setLatLng([lat, lng]); aro.setRadius(Number($('[name="of-radio"]', caja).value) || o.radio); return; }
    aro = L.circle([lat, lng], { radius: Number($('[name="of-radio"]', caja).value) || o.radio, color: '#0e7490', weight: 2, fillOpacity: 0.12 }).addTo(mapa);
    marca = L.circleMarker([lat, lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#0e7490', fillOpacity: 1 }).addTo(mapa);
  };
  if (o.oficina) { poner(o.oficina.lat, o.oficina.lng); if (info) info.textContent = 'Este es el lugar registrado. Para cambiarlo, toca otro punto del mapa.'; }
  else if (info) info.textContent = 'Busca la dirección o acércate con los botones + y −, y toca el lugar exacto de la oficina.';
  mapa.on('click', ev => {
    const lat = Math.round(ev.latlng.lat * 1e6) / 1e6, lng = Math.round(ev.latlng.lng * 1e6) / 1e6;
    poner(lat, lng, true);
    puntoElegido[id] = { lat, lng };
    const g = $('[data-mapa-guardar]', caja);
    if (g) g.disabled = false;
    if (info) info.textContent = 'Punto elegido. Si es el lugar correcto, toca "Guardar el punto elegido".';
  });
  // El mapa se pintó dentro de un bloque que se acababa de abrir: se le avisa para que acomode sus piezas
  setTimeout(() => { try { mapa.invalidateSize(); } catch (e) { /* ya se cerró */ } }, 150);
}
async function buscarEnMapa(id) {
  const caja = $$('.chk-oficina', mod).find(b => b.dataset.oficina === id);
  const mapa = mapas.get(id), campo = caja && $('[data-mapa-buscar]', caja), info = caja && $('[data-mapa-info]', caja);
  const q = String((campo && campo.value) || '').trim();
  if (!caja || !info) return;
  if (!mapa) { info.textContent = 'El mapa todavía no carga. Espera un momento.'; return; }
  if (q.length < 3) { info.textContent = 'Escribe la dirección o la colonia que quieres buscar.'; return; }
  info.textContent = 'Buscando…';
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=mx&accept-language=es&q=' + encodeURIComponent(q));
    const l = r.ok ? await r.json() : [];
    if (!l.length) { info.textContent = 'No encontré ese lugar. Prueba con la colonia y la ciudad, o acércate a mano en el mapa.'; return; }
    mapa.setView([Number(l[0].lat), Number(l[0].lon)], 17);
    info.textContent = 'Listo. Ahora toca en el mapa el lugar exacto de la oficina.';
  } catch (e) { info.textContent = 'No pude buscar (revisa tu internet). Acércate a mano en el mapa.'; }
}
// Al abrir el bloque se arma el mapa (el evento "toggle" no sube, por eso se escucha desde arriba)
mod.addEventListener('toggle', e => {
  const d = e.target;
  if (d && d.classList && d.classList.contains('chk-coord') && d.open) iniciarMapa(d.closest('.chk-oficina'));
}, true);
mod.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.matches) return;
  const campo = e.target.matches('[data-mapa-buscar]') ? 'mapa' : e.target.matches('[data-coord-campo]') ? 'coord' : '';
  if (!campo) return;
  e.preventDefault();
  const id = e.target.closest('.chk-oficina').dataset.oficina;
  if (campo === 'mapa') buscarEnMapa(id); else ponerCoordenadas(id);
});
function metrosEntre(a, b) {
  const r = x => x * Math.PI / 180;
  const s = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(s)));
}
async function registrarWifi(id) {
  const o = oficinaGuardada(id);
  if (!o || ocupada(id)) return;
  const forma = $('.chk-ajustes', mod);
  mensajeAjustes(id, 'Revisando desde qué internet estás conectado…');
  try {
    // Se pregunta en este momento: la pantalla pudo abrirse antes de llegar a esa oficina
    const ahorita = await api({ accion: 'admin_config' });
    if (!forma.isConnected) return;
    mensajeAjustes(id, '');
    const caja = $$('.chk-oficina', mod).find(b => b.dataset.oficina === id), ayuda = caja && $('.chk-ayuda-oficina', caja);
    if (ayuda) ayuda.innerHTML = '';
    if (ahorita.conexion.oculta) {
      if (ayuda) ayuda.innerHTML = htmlPasos(ES_IPHONE ? 'iphone' : 'vpn').replace('Probar mi conexión', 'Registrar el wifi de esta oficina');
      throw new Error('No se guardó: este aparato está escondiendo su internet (Relay privado o VPN). Sigue los pasos de abajo y vuelve a intentar.');
    }
    const otras = ajustes.config.oficinas.length > 1;
    if (!await confirmar('¿Estás AHORA en "' + o.nombre + '", conectado a SU WIFI (no con los datos del celular)?\n\n'
      + (ES_IPHONE ? 'En iPhone, antes apaga "Limitar rastreo de dirección IP" en esa red.\n\n' : '')
      + (ajustes.config.requiere.red ? 'Quien checa aquí solo podrá hacerlo conectado a ese wifi.' : 'El wifi no se va a exigir: con que coincida la ubicación se puede checar.'))) { mensajeAjustes(id, 'Cancelado: no se guardó nada.'); return; }
    await cambiarAjustes({ accion: 'admin_red', oficina: id, cambios: pendientes() }, r => 'Wifi de "' + o.nombre + '" registrado. ' + (r.config.requiere.red ? 'Ya se exige para checar.' : 'No se exige: con que coincida la ubicación se puede checar. Si quieres exigirlo, actívalo abajo en "Qué se exige para checar".'), id);
  } catch (e) { mensajeAjustes(id, e.message, 'mal'); }
  finally { buscandoOficina = false; }
}
async function quitarWifi(id, ip) {
  const o = oficinaGuardada(id), c = ajustes.config;
  const r = o && o.redes.find(x => x.ip === ip);
  if (!r) return;
  const otros = c.oficinas.some(x => x.id !== id && x.redes.length);
  const avisos = [];
  if (r.pc) avisos.push('Este wifi lo mantiene la computadora fija: al quitarlo, también deja de usarse esa computadora.');
  if (c.requiere.red && o.redes.length === 1) avisos.push(otros ? 'Es el único wifi de "' + o.nombre + '". Mientras no registres otro, ahí nadie podrá checar.' : 'Es el único wifi registrado: el wifi dejará de exigirse hasta que registres otro.');
  else if (c.requiere.red && r.sirve && o.redes.filter(x => x.sirve).length === 1) avisos.push('Es el único wifi que sirve en "' + o.nombre + '". Mientras no registres otro, ahí nadie podrá checar.');
  if (avisos.length && !await confirmar(avisos.join('\n\n') + '\n\n¿Quitarlo?')) return;
  cambiarAjustes({ accion: 'admin_red', oficina: id, quitar: ip, cambios: pendientes() }, 'Wifi quitado', id);
}
async function marcarPc(id) {
  const o = oficinaGuardada(id);
  if (!o || ocupada(id)) return;
  const forma = $('.chk-ajustes', mod);
  try {
    if (!await confirmar('¿Esta computadora SIEMPRE se queda en "' + o.nombre + '" y está conectada ahorita a su wifi o cable?\n\nMientras tenga el gestor abierto con tu sesión, actualizará sola el wifi de esa oficina. Quien checa ahí tendrá que estar en ese mismo internet (si el wifi todavía no se exige, empieza a exigirse cuando todas las oficinas con gente tengan el suyo). No la uses si es una laptop que se va a casa.')) return;
    mensajeAjustes(id, 'Revisando la computadora y su ubicación…');
    const llave = await llaveDelTelefono('pc');
    const u = await pedirUbicacion(200);
    const r1 = await api({ accion: 'admin_pc_reto' });
    if (!forma.isConnected) return;
    const ubicacion = paraMandar(u);
    mensajeAjustes(id, '');
    await cambiarAjustes({ accion: 'admin_pc', oficina: id, reto: r1.reto, ubicacion, equipo: nombreAparato(), aparato: await firmar(llave, r1.reto, 'pc:' + id, ubicacion), cambios: pendientes() },
      r => { guardarPc({ id: r.marcada, uid: sesionUid(), ultimo: Date.now() }); return 'Lista: esta computadora mantiene el wifi de "' + o.nombre + '"'; }, id);
  } catch (e) { mensajeAjustes(id, e.message, 'mal'); }
  finally { buscandoOficina = false; }
}
async function quitarPc(id) {
  const pc = (ajustes.config.computadoras || []).find(p => p.id === id);
  if (!pc || !await confirmar('¿Dejar de usar esta computadora fija? Ya no actualizará nada. El wifi que tenía puesto se queda guardado (puedes quitarlo aparte).')) return;
  cambiarAjustes({ accion: 'admin_pc', quitar: id, cambios: pendientes() }, () => { if (marcaPc().id === id) guardarPc(null); return 'Ya no se usa como computadora fija'; }, pc.oficina);
}
// Tarjeta NFC: crear, cambiar la clave, quitar, ver o escribir el enlace. El servidor no recibe aquí lo capturado sin
// guardar, y al volver a pintar se perdería: por eso primero se pide guardar.
async function accionNfc(id, hacer) {
  const o = oficinaGuardada(id), c = ajustes && ajustes.config;
  if (!o || !c) return;
  if (hacer === 'ocultar') { enlaceVisible = null; const caja = $$('.chk-oficina', mod).find(b => b.dataset.oficina === id), x = caja && $('.chk-nfc-enlace', caja); if (x) x.remove(); return; }
  if (hacer === 'escribir') return escribirTarjeta(id);
  if (Object.keys(pendientes()).length) return mensajeAjustes(id, 'Tienes cambios sin guardar. Toca "Guardar ajustes" primero y luego vuelve a tocar este botón.', 'mal');
  const otraTarjeta = c.oficinas.some(x => x.id !== id && x.nfc && x.nfc.activo);
  if (hacer === 'cambiar' && !await confirmar('¿Cambiar la clave de la tarjeta NFC de "' + o.nombre + '"?\n\nLas tarjetas que ya escribiste dejan de servir de inmediato: nadie podrá checar con ellas. Tendrás que escribir de nuevo cada tarjeta con el enlace nuevo.', 'Sí, cambiar la clave')) return mensajeAjustes(id, 'Cancelado: no se cambió nada.');
  if (hacer === 'quitar' && !await confirmar('¿Quitar la tarjeta NFC de "' + o.nombre + '"?\n\nLa tarjeta pegada en la oficina ya no servirá.' + (c.requiere.nfc && !otraTarjeta ? '\n\nEs la única tarjeta: el candado de tarjeta NFC se va a apagar.' : (c.requiere.nfc ? '\n\nQuien checa solo aquí no podrá checar hasta que crees otra tarjeta.' : '')), 'Sí, quitar')) return mensajeAjustes(id, 'Cancelado: no se quitó nada.');
  const textos = { crear: 'Tarjeta NFC de "' + o.nombre + '" creada. Ahora escribe el enlace en una tarjeta (abajo).', cambiar: 'Clave cambiada. Las tarjetas anteriores ya no sirven: escribe de nuevo la tarjeta con el enlace nuevo.', quitar: 'Tarjeta NFC quitada', ver: 'Este es el enlace de la tarjeta de "' + o.nombre + '".' };
  const estaba = c.requiere.nfc === true;
  await cambiarAjustes({ accion: 'admin_nfc', oficina: id, hacer }, r => {
    enlaceVisible = r.enlaceNfc ? { oficina: id, enlace: r.enlaceNfc, t: Date.now() } : null;
    delete r.enlaceNfc;
    return textos[hacer] + (estaba && r.config.requiere.nfc === false ? ' El candado de tarjeta NFC se apagó porque ya no queda ninguna tarjeta.' : '');
  }, id);
}
// Android/Chrome: escribe el enlace directo en una tarjeta NFC. Se llama sin esperas antes, para que cuente como toque
let escribiendoNfc = false;
async function escribirTarjeta(id) {
  if (!enlaceVisible || enlaceVisible.oficina !== id) return;
  if (!hayNdef()) return mensajeAjustes(id, 'Este navegador no puede escribir tarjetas. Usa Chrome en Android, o la app NFC Tools en iPhone.', 'mal');
  if (escribiendoNfc) return;
  escribiendoNfc = true;
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), 30000);
  mensajeAjustes(id, 'Acerca la tarjeta a la parte de atrás de tu celular y no la muevas. Se escribe encima de lo que tenga…');
  try {
    await new NDEFReader().write({ records: [{ recordType: 'url', data: enlaceVisible.enlace }] }, { signal: corte.signal });
    mensajeAjustes(id, 'Tarjeta escrita. Pruébala: acerca tu celular y debe abrirse el sistema.', 'bien');
    aviso('Tarjeta escrita', 'success');
  } catch (e) {
    const n = (e && e.name) || '';
    mensajeAjustes(id, /NotAllowed|Security/.test(n) ? 'No diste permiso para usar el NFC. Toca el candado junto a la dirección > Permisos > NFC > Permitir.'
      : /NotSupported/.test(n) ? 'Este celular no tiene NFC o lo tiene apagado. Préndelo en los ajustes del celular.'
      : n === 'AbortError' ? 'No se escribió: no se acercó ninguna tarjeta a tiempo. Vuelve a intentar.' : 'No se pudo escribir la tarjeta. Acércala bien y vuelve a intentar.', 'mal');
  } finally { clearTimeout(reloj); escribiendoNfc = false; }
}
async function agregarOficina() {
  const n = await pedirTexto('Nombre de la nueva oficina (ej. Bodega norte)', '');
  if (n === null || !n.trim()) return;
  cambiarAjustes({ accion: 'admin_oficina', agregar: n, cambios: pendientes() }, 'Oficina agregada. Estando allá, registra su ubicación y su wifi.');
}
async function quitarOficina(id) {
  const o = oficinaGuardada(id), c = ajustes.config;
  if (!o) return;
  const soloAhi = ajustes.equipo.filter(u => { const a = c.asignadas[u.uid]; return Array.isArray(a) && a.length === 1 && a[0] === id; }).map(u => u.nombre);
  if (!await confirmar('¿Quitar la oficina "' + o.nombre + '"? Se borran su ubicación y su wifi; los registros ya hechos no cambian.' + (soloAhi.length ? '\n\n' + soloAhi.join(', ') + ': quedará en "' + c.oficinas[0].nombre + '".' : ''))) return;
  cambiarAjustes({ accion: 'admin_oficina', quitar: id, cambios: pendientes() }, 'Oficina quitada');
}
// "Todas" marca las demás y las deja fijas
function revisarTodas(b) {
  const todas = $('[name="ofi-todas"]', b).checked;
  $$('[name="ofi"]', b).forEach(x => { if (todas) x.checked = true; x.disabled = todas || x.hasAttribute('data-fijo'); });
}

// ── Pintar ──
function pintar(forzar) {
  if (!activo()) return;
  // No borrar lo que se está capturando en Ajustes
  if (!forzar && pestana === 'ajustes' && ajustes && mod.dataset.pestana === 'ajustes') return;
  if (pestana !== 'mio' && !(est && est.direccion)) pestana = 'mio';
  const campo = $('#chk-codigo', mod);
  if (campo) codigo = campo.value;
  const clave = s => s.parentElement.dataset.clave || s.textContent;
  const abiertos = $$('details[open] > summary', mod).map(clave);
  const pestanas = est && est.direccion ? `<div class="chk-pestanas" role="tablist">${[['mio', 'Checar'], ['hoy', 'Hoy'], ['reporte', 'Reporte'], ['ajustes', 'Ajustes']].map(([id, t]) => `<button type="button" role="tab" aria-selected="${pestana === id}" class="${pestana === id ? 'activa' : ''}" data-pestana="${id}">${t}</button>`).join('')}</div>` : '';
  const nota = est && est.adminSinPermiso ? '<p class="chk-aviso">No estás en la lista de quién administra el checador. Pide a quien lo configuró que te agregue en Ajustes.</p>' : '';
  mod.innerHTML = `<div class="chk">${pestanas}${nota}${pestana === 'hoy' ? htmlHoy() : pestana === 'reporte' ? htmlReporte() : pestana === 'ajustes' ? htmlAjustes() : htmlMio()}</div>`;
  mod.dataset.pestana = pestana === 'ajustes' && !ajustes ? '' : pestana;
  if (pestana === 'ajustes' && ajustes) { $$('.chk-asignar', mod).forEach(revisarTodas); inicial = leerFormulario(); }
  $$('details > summary', mod).forEach(s => { if (abiertos.includes(clave(s))) s.parentElement.open = true; });
}

mod.addEventListener('change', e => { if (e.target.name === 'ofi-todas') revisarTodas(e.target.closest('.chk-asignar')); });
mod.addEventListener('input', e => {
  if (e.target.id !== 'chk-codigo') return;
  codigo = e.target.value.replace(/\D/g, '').slice(0, 6);
  e.target.value = codigo.length > 3 ? codigo.slice(0, 3) + ' ' + codigo.slice(3) : codigo;
});
// Enter en el código toca el botón que sí lo usa (nunca la salida)
mod.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'chk-codigo') { const b = $('[data-checar]:not([data-checar="salida"])', mod); if (b) b.click(); } });
mod.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || !mod.contains(b) || b.disabled) return;
  const d = b.dataset;
  if (d.pestana) return irA(d.pestana);
  if (d.checar) return checar(d.checar);
  if (d.foto) {
    const r = pestana === 'reporte' ? rango : hoy;
    const dia = r && r.dias.find(x => x.fecha === d.fecha);
    const lista = dia ? fotosDe(dia) : [];
    const n = lista.findIndex(x => x.id === d.foto);
    if (n >= 0) verFotos(lista, n);
    return;
  }
  if (d.corregir !== undefined) return ventanaCorregir(d.corregir, d.fecha);
  if (d.rango) return rangoRapido(d.rango);
  if (d.liberar) { if (await confirmar('¿Liberar el teléfono de ' + d.nombre + '? El siguiente con el que cheque quedará ligado.')) cambiarAjustes({ accion: 'admin_liberar', uid: d.liberar }, 'Teléfono liberado'); return; }
  if (d.ubicar) return usarAqui(d.ubicar);
  if (d.coord) return ponerCoordenadas(d.coord);
  if (d.mapaIr) return buscarEnMapa(d.mapaIr);
  if (d.mapaGuardar) { const p = puntoElegido[d.mapaGuardar]; return p ? guardarPunto(d.mapaGuardar, p.lat, p.lng) : mensajeAjustes(d.mapaGuardar, 'Toca primero el lugar exacto en el mapa.', 'mal'); }
  if (d.nfc) return accionNfc(d.of, d.nfc);
  if (d.red) return registrarWifi(d.red);
  if (d.quitarRed) return quitarWifi(d.of, d.quitarRed);
  if (d.marcarPc) return marcarPc(d.marcarPc);
  if (d.quitarPc) return quitarPc(d.quitarPc);
  if (d.quitarOficina) return quitarOficina(d.quitarOficina);
  if (d.quitarKiosco) { if (await confirmar('¿Quitar este enlace? La pantalla que lo use dejará de funcionar.')) cambiarAjustes({ accion: 'admin_kiosco', quitar: d.quitarKiosco }, 'Enlace quitado'); return; }
  if (d.copiar !== undefined) {
    const i = $('input', b.closest('.chk-nfc-enlace') || b.parentElement);
    if (!i) return;
    try { await navigator.clipboard.writeText(i.value); aviso('Enlace copiado', 'success'); } catch (x) { try { i.select(); } catch (y) { /* sin selección */ } aviso('Selecciona el enlace y cópialo', 'info'); }
    return;
  }
  switch (d.chk) {
    case 'recargar': errorEstado = ''; pintar(); cargarEstado(true); break;
    case 'hoy': pedirDir('hoy'); break;
    case 'fotos': { const l = hoy ? fotosDe(hoy.dias[hoy.dias.length - 1]) : []; if (l.length) verFotos(l, 0); break; }
    case 'aviso': {
      const v = ventana('chk-m-aviso', 'Aviso de privacidad de la foto', textoAviso(est.fotoDias), '<button type="button" class="btn btn-primary" data-cerrar style="width:auto">Cerrar</button>');
      v.addEventListener('click', x => { if (x.target.closest('.modal-close, [data-cerrar]')) v.remove(); });
      break;
    }
    case 'ajustes': pedirDir('ajustes'); break;
    case 'ver': rangoPedido = { desde: $('#chk-desde', mod).value, hasta: $('#chk-hasta', mod).value }; rango = null; pedirDir('rango'); break;
    case 'excel': exportar().catch(x => { console.error(x); aviso('No se pudo generar el Excel', 'error'); }); break;
    case 'pantalla': abrirPantalla(''); break;
    case 'probar': probarConexion(); break;
    case 'agregar': agregarOficina(); break;
    // Solo lo que se cambió aquí: una pantalla abierta desde antes no deshace lo que se hizo en otro aparato
    case 'guardar': cambiarAjustes({ accion: 'admin_guardar', cambios: ajustes.estadoConfig === 'ok' ? pendientes() : leerFormulario() }, r => 'Ajustes guardados' + ((r.faltaNfc || []).length ? '. Ojo: falta crear la tarjeta NFC de ' + r.faltaNfc.join(', ') + (r.config && r.config.modoPresencia === 'alguno' ? '; ahí solo se podrá checar con los otros candados que sirvan.' : '; ahí nadie podrá checar.') : '')); break;
    case 'leernfc': leerTarjeta(); break;
    case 'enlace': { const n = await pedirTexto('Nombre de la pantalla (ej. Tableta del mostrador)', 'Pantalla de la oficina'); if (n !== null) cambiarAjustes({ accion: 'admin_kiosco', nombre: n }, 'Enlace creado'); break; }
    default: break;
  }
});

let estabaActivo = false;
new MutationObserver(() => {
  const a = activo();
  if (a && !estabaActivo) { mod.dataset.pestana = ''; alAbrir(); if (pestana !== 'mio' && est) irA(pestana); }
  estabaActivo = a;
}).observe(mod, { attributes: true, attributeFilter: ['class'] });
if (activo()) { estabaActivo = true; alAbrir(); }
// Si se cierra la sesión (o entra otra persona) no se queda en la página nada de lo que veía la anterior
setInterval(() => {
  if (!uid || sesionUid() === uid) return;
  olvidar(); olvidarNfc(); uid = null; mod.innerHTML = ''; mod.dataset.pestana = '';
  $$('#chk-m-ver, #chk-m-corregir, #chk-m-aviso, #chk-m-foto, #chk-m-probar').forEach(x => x.remove());
  if (sesionUid() && activo()) alAbrir();
}, 1000);
// Reloj, y al volver al teléfono se revisa de nuevo (puede haber cambiado el día)
let diaRevisado = '';
setInterval(() => {
  const r = $('.chk-reloj', mod);
  if (r && activo()) r.textContent = horaDe(ahora());
  // La tarjeta leída caduca a los 15 minutos: se avisa en pantalla
  if (est && est.configurado && est.checa && est.requiere && est.requiere.nfc && activo() && pestana === 'mio' && !trabajando && nfcPintado !== !!tarjetaActual()) pintar();
  // Pasó la medianoche con la pantalla abierta: se pide el día nuevo (una sola vez)
  const dia = fechaDe(ahora());
  if (est && activo() && !document.hidden && !trabajando && dia !== est.hoy && dia !== diaRevisado) { diaRevisado = dia; hoy = null; mensaje = null; cargarEstado(true); }
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && activo() && !trabajando && Date.now() - cargadoEn > 120000) cargarEstado(true); });

// Quien llegó escaneando el QR de la pantalla va directo al checador (después de iniciar sesión, si hace falta)
if (codigoDelQr || irPorNfc || irDirecto) {
  const esperar = setInterval(() => {
    const app = $('#app');
    if (!window.currentRole || !sesionUid() || !app || getComputedStyle(app).display === 'none' || typeof window.showModule !== 'function') return;
    clearInterval(esperar);
    setTimeout(() => { if (activo()) alAbrir(); else window.showModule('checador'); }, 800);
  }, 400);
}
