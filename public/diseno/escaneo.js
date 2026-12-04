// Escanear etiquetas: con la cámara (lector del teléfono o, si no tiene, una librería que solo se baja al usarla),
// escribiendo el SKU, o con un lector USB (escribe el código y manda Enter).
// Sirve para confirmar la etiqueta pegada, abrir la ficha y confirmar la salida. Busca en las piezas ya cargadas.
import { icono } from './iconos.js';
import { bloqueoSalida } from './oficina-inventario-flujo.js';

// Respaldo para iPhone y navegadores sin BarcodeDetector (versión fija)
const URL_LECTOR = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';

// ── Lógica sin pantalla ──
// Del código leído o escrito saca el SKU: la liga del QR, "MAY-00000487", "may487", "487"…
// Un lector USB con el teclado en otro idioma puede cambiar el guion por ' ? / o quitarlo.
export function leerCodigo(valor) {
  let s = String(valor == null ? '' : valor).trim();
  if (!s) return null;
  const liga = /[?&_¿]pieza[=¿0)]([^&\s]+)/i.exec(s);
  if (liga) {
    try { s = decodeURIComponent(liga[1]); } catch (e) { s = liga[1]; }
    const solo = /^[a-z]{3}[^a-z0-9]?\d{1,8}/i.exec(s); // con el teclado cambiado, lo que sigue llega revuelto
    if (solo) s = solo[0];
  } else if (/^https?:|^www\./i.test(s)) return null;
  s = s.toUpperCase();
  const m = /^([A-Z]{3})[\s\-'’?_\/.]*(\d{1,8})$/.exec(s);
  if (m) return { prefijo: m[1], numero: Number(m[2]), cifras: m[2] };
  if (/^#?\s*\d{1,8}$/.test(s)) return { prefijo: '', numero: Number(s.replace(/\D/g, '')), cifras: '' };
  return { texto: s };
}
const compacto = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
export function buscarPieza(productos, valor) {
  const c = leerCodigo(valor);
  if (!c) return null;
  const conSku = (productos || []).filter(p => p && p.sku);
  if (c.texto) return conSku.find(p => compacto(p.sku) === compacto(c.texto)) || null;
  if (!c.numero) return null;
  if (c.prefijo) {
    return conSku.find(p => compacto(p.sku) === compacto(c.prefijo + c.cifras)) ||
      conSku.find(p => p.sku.startsWith(c.prefijo + '-') && Number(p.sku.slice(4)) === c.numero) || null;
  }
  return conSku.find(p => Number(p.numeroSku) === c.numero) || null;
}

// ── Pantalla ──
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const productos = () => (window.data && window.data.productos) || [];
const avisar = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);
const MODOS = {
  ver: ['Abrir ficha', 'Escanea una etiqueta para ver su pieza.'],
  etiqueta: ['Etiqueta pegada', 'Pega la etiqueta y escanéala: queda confirmada.'],
  salida: ['Salida', 'Escanea la pieza que va saliendo y confirma.']
};

let v = null, modo = 'ver', camara = null, turnoCamara = 0, pendiente = '', ultimo = { texto: '', t: 0 }, pasos = null;
const $ = s => v.querySelector(s);
const abierta = () => v && v.classList.contains('open') && !v.classList.contains('m-cerrando');
// Se carga al usarlo: así este archivo se puede probar con node sin la pantalla
const traerPasos = () => pasos || (pasos = import('./oficina-inventario-pasos.js').catch(e => { pasos = null; throw e; }));

function crear() {
  v = document.createElement('div');
  v.className = 'modal-overlay esc-ventana';
  v.id = 'esc-m';
  v.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="esc-t" style="max-width:560px">' +
    '<div class="modal-head"><h3 id="esc-t">Escanear</h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>' +
    '<div class="modal-body"><div class="esc-modos" role="group" aria-label="¿Para qué escaneas?">' +
    Object.entries(MODOS).map(([k, m]) => '<button type="button" data-modo="' + k + '">' + m[0] + '</button>').join('') + '</div>' +
    '<p class="esc-ayuda"></p>' +
    '<form class="esc-forma" novalidate><input type="search" id="esc-codigo" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="search" placeholder="Escribe el SKU o usa el lector" aria-label="SKU de la pieza"><button type="submit" class="btn btn-primary">Buscar</button></form>' +
    '<button type="button" class="btn btn-secondary esc-camara"></button>' +
    '<div class="esc-visor" hidden></div><p class="esc-estado" role="status"></p>' +
    '<div class="esc-resultado" aria-live="assertive"></div><ul class="esc-hechas"></ul></div></div>';
  document.body.appendChild(v);
  v.addEventListener('click', alTocar);
  $('.esc-forma').addEventListener('submit', e => {
    e.preventDefault();
    const i = $('#esc-codigo');
    const valor = i.value;
    i.value = '';
    if (valor.trim()) leido(valor, 'teclado');
  });
  // Al cerrarla (con la X, el botón Atrás o al cambiar de módulo) la cámara se apaga
  new MutationObserver(() => { if (!v.classList.contains('open')) apagar(); }).observe(v, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) apagar(); });
  // Lector USB: si se perdió el cursor, lo que "escriba" se va al campo
  document.addEventListener('keydown', e => {
    if (!abierta() || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    const arriba = Array.from(document.querySelectorAll('.modal-overlay.open')).pop();
    if (arriba !== v || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '')) return;
    $('#esc-codigo').focus();
  }, true);
}

function ponerModo(m) {
  modo = MODOS[m] ? m : 'ver';
  v.querySelectorAll('[data-modo]').forEach(b => b.setAttribute('aria-pressed', b.dataset.modo === modo));
  $('.esc-ayuda').textContent = MODOS[modo][1];
  pendiente = ''; ultimo = { texto: '', t: 0 };
  $('.esc-resultado').innerHTML = '';
  $('.esc-hechas').innerHTML = '';
}
function pintarBoton() {
  const b = $('.esc-camara');
  b.innerHTML = icono('camera', 18) + '<span>' + (camara ? 'Apagar la cámara' : 'Usar la cámara') + '</span>';
}
const estado = t => { $('.esc-estado').textContent = t || ''; };
const enfocar = () => { if (window.matchMedia('(pointer: fine)').matches) setTimeout(() => abierta() && $('#esc-codigo').focus(), 90); };

export function abrirEscaneo(m) {
  if (!v) crear();
  ponerModo(m || 'ver');
  estado('');
  pintarBoton();
  window.openModal(v.id);
  enfocar();
}

function alTocar(e) {
  if (e.target === v || e.target.closest('.modal-close')) return window.closeModal(v.id);
  const m = e.target.closest('[data-modo]');
  if (m) { ponerModo(m.dataset.modo); return enfocar(); }
  if (e.target.closest('.esc-camara')) return camara ? apagar() : encender();
  const b = e.target.closest('[data-esc]');
  if (!b) return;
  const id = b.dataset.id;
  if (b.dataset.esc === 'ficha') return verFicha(id);
  if (b.dataset.esc === 'otra') { pendiente = ''; $('.esc-resultado').innerHTML = ''; return enfocar(); }
  if (b.dataset.esc === 'salida') return darSalida(id, b);
}

function verFicha(id) {
  window.closeModal(v.id);
  setTimeout(() => window.mayaInventario && window.mayaInventario.abrir(id), 260);
}

const tarjeta = (p, extra) => '<div class="esc-pieza"><strong>' + esc(p.sku) + '</strong><span>' + esc(p.descripcion || '') + '</span><small>' +
  esc([window.mayaPiezas.nombreEtapa(window.mayaPiezas.etapaDe(p)), p.ubicacion].filter(Boolean).join(' · ')) + '</small></div>' + extra;
const botonFicha = p => '<button type="button" class="btn btn-secondary" data-esc="ficha" data-id="' + esc(p.id) + '">Ver ficha</button>';
const mensaje = (clase, t) => '<p class="esc-' + clase + '">' + icono(clase === 'ok' ? 'circle-check' : 'triangle-alert', 20) + '<span>' + esc(t) + '</span></p>';
function vibrar(ok) { try { if (navigator.vibrate) navigator.vibrate(ok ? 60 : [60, 60, 60]); } catch (e) { /* sin vibración */ } }

async function leido(valor, de) {
  const texto = String(valor).trim();
  // La cámara lee muchas veces el mismo código: una sola vez cada pocos segundos, y nada mientras se espera un "sí"
  if (de === 'camara') {
    if (pendiente || (texto === ultimo.texto && Date.now() - ultimo.t < 4000)) { if (texto === ultimo.texto) ultimo.t = Date.now(); return; }
  }
  ultimo = { texto, t: Date.now() };
  const caja = $('.esc-resultado');
  const p = buscarPieza(productos(), texto);
  if (!p) {
    vibrar(false);
    pendiente = '';
    caja.innerHTML = mensaje('mal', 'No encontré ninguna pieza con "' + texto.slice(0, 60) + '"');
    return;
  }
  vibrar(true);
  if (modo === 'ver') return verFicha(p.id);
  if (modo === 'etiqueta') {
    pendiente = '';
    if (p.etiquetaConfirmadaEn) { caja.innerHTML = tarjeta(p, mensaje('ok', 'Esta etiqueta ya estaba confirmada' + (p.etiquetaConfirmadaPor ? ' por ' + p.etiquetaConfirmadaPor : '')) + botonFicha(p)); return; }
    caja.innerHTML = tarjeta(p, '<p class="esc-ayuda">Confirmando…</p>');
    const mio = modo;
    try {
      const m = await traerPasos();
      const r = await m.ejecutar(p.id, 'etiquetar', { origen: 'escaneo' });
      if (mio !== modo) return;
      caja.innerHTML = tarjeta(r.pieza, mensaje('ok', 'Etiqueta confirmada') + botonFicha(r.pieza));
      const li = document.createElement('li');
      li.textContent = p.sku + ' confirmada';
      $('.esc-hechas').prepend(li);
    } catch (e) {
      console.warn('Escaneo:', e);
      const m = await traerPasos().catch(() => null);
      ultimo = { texto: '', t: 0 };
      caja.innerHTML = tarjeta(p, mensaje('mal', m ? m.mensajeDe(e) : 'No se pudo confirmar. Revisa tu internet.') + botonFicha(p));
    }
    return;
  }
  // Salida
  const bloqueo = bloqueoSalida(p, window.mayaPiezas);
  if (bloqueo) {
    vibrar(false);
    pendiente = '';
    caja.innerHTML = tarjeta(p, mensaje('mal', 'No sale: ' + bloqueo) + botonFicha(p));
    return;
  }
  pendiente = p.id;
  const reservada = window.mayaPiezas.etapaDe(p) === 'reservada';
  caja.innerHTML = tarjeta(p, (reservada
    ? mensaje('ok', 'Reservada' + (p.reserva && p.reserva.orden ? ': ' + p.reserva.orden : ''))
    : mensaje('mal', 'No está reservada. Escribe a quién o por qué sale.')) +
    (p.ml && p.ml.itemId && !(p.reserva && p.reserva.origen === 'ml') ? '<p class="esc-ayuda">Está ligada a ' + esc(p.ml.itemId) + ': revisa o pausa la publicación a mano en Mercado Libre.</p>' : '') +
    '<label class="oi-campo">' + (reservada ? 'Nota (opcional)' : '¿A quién o por qué sale?') + '<input type="text" id="esc-nota" maxlength="200" autocomplete="off"></label>' +
    '<button type="button" class="btn btn-primary esc-confirmar" data-esc="salida" data-id="' + esc(p.id) + '">Sí, confirmar la salida</button>' +
    '<button type="button" class="btn btn-secondary" data-esc="otra">No, cancelar</button>');
  caja.scrollIntoView({ block: 'nearest' });
}

async function darSalida(id, boton) {
  const p = productos().find(x => x.id === id);
  if (!p || boton.disabled) return;
  const campo = $('#esc-nota');
  const nota = campo ? campo.value.trim() : '';
  if (window.mayaPiezas.etapaDe(p) !== 'reservada' && nota.length < 3) { campo.focus(); return avisar('Escribe a quién o por qué sale', 'error'); }
  boton.disabled = true;
  boton.textContent = 'Guardando…';
  const caja = $('.esc-resultado');
  try {
    const m = await traerPasos();
    try {
      const r = await m.ejecutar(id, 'salida', { confirmo: true, nota, origen: 'escaneo' });
      pendiente = '';
      if (abierta()) window.openModal(v.id); // ya quedó guardado: cerrar no debe preguntar si se descarta (si ya la cerraron, no se reabre)
      else avisar(r.pieza.sku + ': salida confirmada', 'success');
      caja.innerHTML = tarjeta(r.pieza, mensaje('ok', 'Salida confirmada') + botonFicha(r.pieza));
      const li = document.createElement('li');
      li.textContent = r.pieza.sku + ' salió';
      $('.esc-hechas').prepend(li);
      enfocar();
    } catch (e) {
      console.warn('Salida:', e);
      pendiente = '';
      caja.innerHTML = tarjeta(p, mensaje('mal', m.mensajeDe(e)) + botonFicha(p));
    }
  } catch (e) {
    boton.disabled = false;
    boton.textContent = 'Sí, confirmar la salida';
    avisar('No se pudo guardar. Revisa tu internet.', 'error');
  }
}

// ── Cámara ──
function apagar() {
  turnoCamara++;
  const c = camara;
  camara = null;
  if (c) Promise.resolve().then(c.parar).catch(() => {});
  if (v) { const visor = $('.esc-visor'); visor.hidden = true; visor.innerHTML = ''; pintarBoton(); estado(''); }
}
function cargarLector() {
  if (window.ZXing) return Promise.resolve();
  return new Promise((si, no) => {
    const s = document.createElement('script');
    const reloj = setTimeout(() => { s.remove(); no(new Error('sin-libreria')); }, 15000);
    s.src = URL_LECTOR;
    s.onload = () => { clearTimeout(reloj); if (window.ZXing) si(); else no(new Error('sin-libreria')); };
    s.onerror = () => { clearTimeout(reloj); s.remove(); no(new Error('sin-libreria')); };
    document.head.appendChild(s);
  });
}
async function detectorDelTelefono() {
  if (!window.BarcodeDetector) return null;
  try {
    const hay = await window.BarcodeDetector.getSupportedFormats();
    return hay.includes('code_128') && hay.includes('qr_code') ? new window.BarcodeDetector({ formats: ['code_128', 'qr_code'] }) : null;
  } catch (e) { return null; }
}
// Respaldo: la librería revisa cada cuadro a la resolución de la cámara (las barras son finas: reducido no se leen)
async function detectorDeRespaldo() {
  await cargarLector();
  const Z = window.ZXing;
  const lector = new Z.MultiFormatReader();
  lector.setHints(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.QR_CODE]], [Z.DecodeHintType.TRY_HARDER, true]]));
  const lienzo = document.createElement('canvas');
  const ctx = lienzo.getContext('2d', { willReadFrequently: true });
  return {
    async detect(video) {
      const w = video.videoWidth, h = video.videoHeight;
      if (!w || !h) return [];
      const k = Math.min(1, 1280 / Math.max(w, h));
      lienzo.width = Math.round(w * k); lienzo.height = Math.round(h * k);
      ctx.drawImage(video, 0, 0, lienzo.width, lienzo.height);
      try {
        const r = lector.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(lienzo))));
        return [{ rawValue: r.getText() }];
      } catch (e) { return []; } // en este cuadro no se ve ningún código
    }
  };
}
async function encender() {
  const mio = ++turnoCamara;
  const visor = $('.esc-visor');
  const vigente = () => mio === turnoCamara && abierta();
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return estado('Este navegador no deja usar la cámara. Escribe el SKU.');
  estado('Abriendo la cámara…');
  visor.hidden = false;
  visor.innerHTML = '';
  let flujo = null;
  const parar = () => { if (flujo) flujo.getTracks().forEach(t => t.stop()); };
  try {
    const detector = (await detectorDelTelefono()) || (await detectorDeRespaldo());
    if (!vigente()) return;
    flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    if (!vigente()) return parar();
    const video = document.createElement('video');
    video.muted = true;
    video.setAttribute('playsinline', '');
    video.srcObject = flujo;
    visor.appendChild(video);
    const propia = camara = { parar };
    await video.play();
    const mirar = async () => {
      if (!vigente() || camara !== propia) return;
      try { const r = await detector.detect(video); if (r.length && vigente()) leido(r[0].rawValue, 'camara'); } catch (e) { /* cuadro sin imagen todavía */ }
      setTimeout(mirar, 250);
    };
    mirar();
    pintarBoton();
    estado('Apunta al código de la etiqueta');
  } catch (e) {
    console.warn('Cámara:', e);
    parar();
    if (mio !== turnoCamara) return;
    apagar();
    const t = String((e && e.name) || '') + ' ' + String((e && e.message) || e);
    estado(/NotAllowed|Permission/i.test(t) ? 'No diste permiso para usar la cámara. Actívalo en el navegador o escribe el SKU.'
      : /sin-libreria/.test(t) ? 'No se pudo descargar el lector (revisa tu internet). Escribe el SKU.'
        : /NotFound|Requested device not found|no camera/i.test(t) ? 'No encontré una cámara. Escribe el SKU o usa el lector.'
          : 'No se pudo abrir la cámara. Escribe el SKU.');
  }
}

if (typeof window !== 'undefined') window.mayaEscaneo = { abrir: abrirEscaneo };
