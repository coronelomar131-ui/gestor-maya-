// "Recibir pieza": foto → qué pieza es → lado → carro → color → estado A/B/C → Guardar → SKU y etiqueta.
// Pensada para el teléfono de almacén (también funciona en PC). Cada pieza es un documento de "productos" con un SKU
// que se aparta en la colección "skus" (nunca se repite ni se reutiliza). Lo capturado se queda en el teléfono hasta
// que se guarda, aunque se cierre la app o falle el internet. No toca la conexión con Mercado Libre: allá el SKU se
// copia a mano.
import { icono } from './iconos.js';
import { textoAplicaciones, aplicacionesDe, comprimirFoto, MAX_FOTOS } from './inventario.js';
import { abrirImpresion } from './etiquetas.js';
import { compacto, esPieza, OTROS_NOMBRES, MARCAS, MODELOS, nuevoBorrador, empezado, pasoPendiente, modeloCon, descripcionBorrador, armarProducto, mayorEn, registrarPieza, motivoError } from './recibir-datos.js';
import { registrarImpresion } from './oficina-inventario-pasos.js';
import { cargarCatalogo, catalogoEnMemoria, abrirCatalogo, sugerencias, rangoDe } from './catalogo.js';
import { abrirEscaneo } from './escaneo.js';

const URL_FIRESTORE = 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const texto = s => String(s == null ? '' : s).trim();
const avisar = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);

// ── Enlace del QR: /?pieza=SKU&k=ID abre la ficha (también si primero hay que iniciar sesión) ──
// Sin sesión, antes se ve la ficha pública (ficha-publica.js)
// Se lee al cargar, antes de que otra parte de la app limpie la dirección
const piezaPedida = (() => { try { return new URLSearchParams(location.search).get('pieza') || ''; } catch (e) { return ''; } })();

const rol = () => window.currentRole || 'vendedor';
const puede = () => (window.mayaRoles ? window.mayaRoles.puedeModulo(rol(), 'recibir') : ['admin', 'almacen', 'facturacion'].includes(rol()));
const uid = () => (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || '';
const productos = () => (window.data && window.data.productos) || [];
const porId = id => productos().find(p => p.id === id);
const miNombre = () => {
  const u = ((window.data && window.data.usuarios) || []).find(x => x.uid === uid());
  return (u && u.nombre) || (window.miPerfil && window.miPerfil.nombre) || (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '';
};
const ref = (col, id) => window.doc(window.db, col, id);
const nuevoId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
const conRed = () => navigator.onLine !== false;

// ── Lo capturado se guarda en este teléfono (IndexedDB: las fotos no caben en localStorage) ──
let base = null;
function abrirBase() {
  if (!base) {
    base = new Promise((si, no) => {
      const r = indexedDB.open('maya-recibir', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('borradores');
      r.onsuccess = () => si(r.result);
      r.onerror = () => no(r.error);
    }).catch(e => { base = null; throw e; });
  }
  return base;
}
async function enBase(modo, accion) {
  const db = await abrirBase();
  return new Promise((si, no) => {
    const t = db.transaction('borradores', modo);
    const r = accion(t.objectStore('borradores'));
    t.oncomplete = () => si(r.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
let avisoMemoria = false;
const noSeGuardo = e => {
  console.warn('Recibir: no se pudo guardar en el teléfono', e);
  if (!avisoMemoria) { avisoMemoria = true; avisar('Este teléfono no deja guardar el avance: no cierres la app hasta guardar la pieza.', 'info'); }
};
// Hay teléfonos donde la base local a veces no contesta: no se espera para siempre
const conTope = (promesa, ms) => Promise.race([promesa, new Promise(ok => setTimeout(() => ok(null), ms))]);
const leerBorrador = u => enBase('readonly', s => s.get(u)).catch(() => null);
const escribirBorrador = (u, b) => enBase('readwrite', s => s.put(b, u)).catch(noSeGuardo);
const quitarBorrador = u => enBase('readwrite', s => s.delete(u)).catch(() => {});
const claveCarro = () => 'maya.recibir.carro.' + uid();
function ultimoCarro() { try { const c = JSON.parse(localStorage.getItem(claveCarro())); return c && (c.marca || c.modelo) ? c : null; } catch (e) { return null; } }
function recordarCarro(c) { try { localStorage.setItem(claveCarro(), JSON.stringify({ marca: c.marca, modelo: c.modelo, anio: c.anio, anioIA: !!c.anioIA, generacion: c.generacion, catalogoId: c.catalogoId })); } catch (e) { /* modo privado */ } }
const nombreCarro = c => [c.marca, modeloCon(c.modelo, c.generacion), String(c.anio || '').replace('-', ' al ')].filter(Boolean).join(' ');

// ══ Estado ══
let P = null;
let b = null;            // pieza a medias
let dueno = '';          // de quién es
let pila = [];           // pasos anteriores (para Atrás)
let listo = null;        // pieza recién guardada
let guardando = false, lento = false, fallo = null;
let preparando = 0, erroresFoto = [];
const marcadas = new Set(); // etiquetas elegidas
let mod = null, v = null;

let porGuardar = 0;
function guardarAvance() {
  clearTimeout(porGuardar);
  porGuardar = 0;
  if (b && empezado(b)) escribirBorrador(dueno, b); else if (dueno) quitarBorrador(dueno);
}
// Al escribir no se reescriben las fotos en cada letra
function guardarPronto() { clearTimeout(porGuardar); porGuardar = setTimeout(guardarAvance, 400); }
const guardarLoPendiente = () => { if (porGuardar) guardarAvance(); };

// Los selectores de fotos se crean una sola vez, fuera de lo que se repinta: si llegan datos mientras la cámara está
// abierta, la foto no se pierde
function selectorFotos(caja, id, clave, camara) {
  const i = document.createElement('input');
  i.type = 'file';
  i.id = id;
  i.hidden = true;
  i.dataset.entrada = clave;
  i.accept = camara ? 'image/*' : 'image/*,.heic,.heif';
  if (camara) i.setAttribute('capture', 'environment'); else i.multiple = true;
  caja.appendChild(i);
}
// Enter o espacio sobre un botón de foto (es una etiqueta) abre su selector
function abrirSelector(e) {
  if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.matches('label[for]')) return false;
  e.preventDefault();
  document.getElementById(e.target.htmlFor).click();
  return true;
}

// ══ Pantalla del módulo ══
function htmlFila(p, casilla) {
  const e = p.estadoPieza || '';
  const dentro = '<span class="rec-estado e-' + esc(e) + '">' + esc(e || '?') + '</span><span class="rec-fila-texto"><b>' + esc(p.sku) + '</b><span>' + esc(p.descripcion) + '</span>' +
    '<small>' + esc([p.recibidoEn ? new Date(p.recibidoEn).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '', p.recibidoPor, porWhatsApp(p) ? 'por Nenuquito' : ''].filter(Boolean).join(' · ')) + '</small></span>';
  return casilla
    ? '<li><label class="rec-fila"><input type="checkbox" data-marcar="' + esc(p.id) + '"' + (marcadas.has(p.id) ? ' checked' : '') + '>' + dentro + '</label></li>'
    : '<li><button type="button" class="rec-fila" data-rec="ficha" data-id="' + esc(p.id) + '">' + dentro + '</button></li>';
}
const porWhatsApp = p => p.origen === 'pepito' || p.origen === 'nenuquito';
const delTiempo = (a, c) => (Number(c.recibidoEn) || 0) - (Number(a.recibidoEn) || 0);
const piezas = () => productos().filter(p => esPieza(p) && !p.archivado).sort(delTiempo);
const pendientes = () => piezas().filter(p => p.etiquetaPendiente === true);

function pintarModulo() {
  if (!mod || !P) return;
  const caja = $('.rec', mod);
  if (!puede()) { caja.innerHTML = ''; return; }
  // La app se pudo cerrar justo después de guardar: esa pieza ya no está "a medias"
  if (b && !guardando && !abierta() && porId(b.id)) { quitarBorrador(dueno); b = null; }
  const aMedias = b && empezado(b);
  const pend = pendientes();
  Array.from(marcadas).forEach(id => { if (!pend.some(p => p.id === id)) marcadas.delete(id); });
  const todas = piezas();
  caja.innerHTML = (aMedias
    ? '<section class="rec-medias"><div>' + (b.fotos[0] ? '<img src="' + b.fotos[0].foto + '" alt="">' : icono('package', 34)) +
      '<p><b>' + (guardando ? 'Guardando la pieza…' : 'Tienes una pieza a medias') + '</b><span>' + esc(b.tipo ? descripcionBorrador(b, P) : (b.fotos.length + (b.fotos.length === 1 ? ' foto' : ' fotos'))) + '</span></p></div>' +
      '<button type="button" class="rec-grande" data-rec="seguir">' + icono('arrow-right', 30) + '<span><b>' + (guardando ? 'Ver' : 'Continuar') + '</b><small>' + (guardando ? 'Todavía no termina' : 'Donde te quedaste') + '</small></span></button>' +
      // Mientras se guarda no se puede descartar: la pieza saldría de todos modos y se capturaría dos veces
      (guardando ? '' : '<button type="button" class="rec-liga" data-rec="descartar">Descartarla y empezar otra</button>') + '</section>'
    : '<label class="rec-grande" tabindex="0" for="rec-in-inicio">' + icono('camera', 34) + '<span><b>Recibir pieza</b><small>Toca para tomar la foto</small></span></label>' +
      '<button type="button" class="rec-liga" data-rec="empezar">Empezar sin cámara (elegir fotos o sin foto)</button>') +
    '<div class="rec-atajos"><button type="button" class="btn btn-secondary" data-rec="escanear">' + icono('search', 18) + '<span>Escanear etiqueta</span></button>' +
    (document.getElementById('mod-oficina-inventario') ? '<button type="button" class="btn btn-secondary" data-rec="oficina">' + icono('list-checks', 18) + '<span>Oficina de inventario</span></button>' : '') + '</div>' +
    '<section class="rec-seccion rec-pendientes"><h3>Etiquetas pendientes <b>' + pend.length + '</b></h3>' +
    (pend.length
      ? '<div class="rec-acciones"><button type="button" class="btn btn-primary" data-rec="imprimir">' + icono('printer', 18) + '<span>' + (marcadas.size ? 'Imprimir las elegidas (' + marcadas.size + ')' : 'Imprimir todas (' + pend.length + ')') + '</span></button>' +
        (marcadas.size ? '<button type="button" class="btn btn-secondary" data-rec="ninguna">Quitar selección</button>' : '') + '</div><ul class="rec-lista">' + pend.map(p => htmlFila(p, true)).join('') + '</ul>'
      : '<p class="rec-suave">Todo está etiquetado.</p>') + '</section>' +
    (todas.length
      ? '<section class="rec-seccion"><h3>Avance de las piezas</h3><div class="rec-avance">' + P.ETAPAS.concat(P.APARTE).map(e => '<button type="button" data-rec="etapa" data-etapa="' + e.clave + '"><b>' + todas.filter(p => P.etapaDe(p) === e.clave && (Number(p.stock) > 0 || ['salida', 'devuelta', 'incidencia'].includes(e.clave))).length + '</b><span>' + e.nombre + '</span></button>').join('') + '</div></section>' +
        '<section class="rec-seccion"><h3>Últimas recibidas</h3><ul class="rec-lista">' + todas.slice(0, 8).map(p => htmlFila(p)).join('') + '</ul></section>'
      : '');
}
let repintar = 0;
function programarModulo() {
  clearTimeout(repintar);
  repintar = setTimeout(() => { if (mod && mod.classList.contains('active')) pintarModulo(); }, 60);
}

async function marcarImpresas(ids) {
  await registrarImpresion(ids);
  ids.forEach(id => marcadas.delete(id));
  if (listo && ids.includes(listo.id)) listo.etiquetaPendiente = false;
  avisar(ids.length === 1 ? 'Etiqueta marcada como impresa' : 'Etiquetas marcadas como impresas', 'success');
  programarModulo();
}
function imprimir(lista) {
  // Solo quien puede cambiar el inventario puede marcarlas como impresas (y las reimpresiones quedan anotadas)
  abrirImpresion(lista, { alConfirmar: puede() ? marcarImpresas : null, alReimprimir: puede() ? registrarImpresion : null });
}

// ══ Captura ══
const NOMBRE_PASO = { fotos: 'Foto', tipo: '¿Qué pieza es?', lado: '¿De qué lado?', marca: '¿De qué marca es el carro?', modelo: '¿Qué modelo?', anio: '¿De qué año?', color: '¿De qué color?', estado: '¿Cómo está?', revisar: 'Revisa y guarda', listo: 'Pieza guardada' };
const ORDEN = ['fotos', 'tipo', 'lado', 'marca', 'modelo', 'anio', 'color', 'estado', 'revisar'];
const AVANCE = [['fotos'], ['tipo'], ['lado'], ['marca', 'modelo', 'anio'], ['color'], ['estado'], ['revisar']];
const COLORES_CSS = { Blanco: '#f5f6f8', Negro: '#101216', Gris: '#7b828c', Plata: 'linear-gradient(135deg,#e9edf1,#9aa3ad 55%,#dfe4ea)', Rojo: '#d92b2b', Azul: '#1d62d6', Verde: '#1f9150', Amarillo: '#f4cf1d', Naranja: '#f1790f', 'Café': '#6d4428', Beige: '#d8c39a', Vino: '#6e1230', Dorado: 'linear-gradient(135deg,#f0d98a,#a8842c 60%,#e8cf7a)', 'Sin pintar': 'repeating-linear-gradient(45deg,#555b63 0 6px,#8b929b 6px 12px)' };
const PALABRA_ESTADO = { A: 'LA MEJOR', B: 'REGULAR', C: 'LA MÁS DAÑADA' };

function crearVentana() {
  v = document.createElement('div');
  v.className = 'modal-overlay rec-ventana';
  v.id = 'rec-m-captura';
  v.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="rec-paso-t">' +
    '<div class="rec-cab"><button type="button" class="rec-atras" data-cerrar>' + icono('arrow-left', 20) + '<span>Atrás</span></button>' +
    '<div class="rec-progreso" aria-hidden="true"></div><button type="button" class="rec-salir" data-rec="salir">Salir</button></div>' +
    '<h2 id="rec-paso-t"></h2><div class="rec-cuerpo"></div><div class="rec-pie"></div></div>';
  document.body.appendChild(v);
  selectorFotos($('.modal', v), 'rec-in-camara', 'camara', true);
  selectorFotos($('.modal', v), 'rec-in-galeria', 'galeria', false);
  v.addEventListener('click', alTocarVentana);
  v.addEventListener('input', alEscribir);
  v.addEventListener('change', alElegirArchivo);
  v.addEventListener('keydown', e => {
    if (abrirSelector(e) || e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault();
    const primero = $('[data-enter]', v);
    if (primero && !primero.hidden) primero.click();
  });
}
const abierta = () => v && v.classList.contains('open') && !v.classList.contains('m-cerrando');
function abrirCaptura(paso) {
  if (!puede()) return avisar('Tu rol no puede recibir piezas', 'error');
  if (!P) return;
  dueno = uid();
  // La app se pudo cerrar justo después de guardar: la pieza ya existe
  const ya = b && porId(b.id);
  if (ya) { listo = ya; quitarBorrador(dueno); b = null; paso = 'listo'; }
  else if (!b) { b = nuevoBorrador(nuevoId()); listo = null; }
  if (b) {
    listo = null;
    b.paso = paso || b.paso || (empezado(b) ? pasoPendiente(b, P) : 'fotos');
    const hasta = ORDEN.indexOf(b.paso);
    pila = ORDEN.slice(0, hasta).filter(x => x !== 'lado' || !b.tipo || (P.tipoDe(b.tipo) || {}).lados);
    fallo = null;
  }
  window.openModal(v.id);
  consultarIA();
  pintar();
}
const pasoActual = () => (listo ? 'listo' : b ? b.paso : 'fotos');
function irA(paso, sinGuardarAtras) {
  if (!sinGuardarAtras && b.paso !== paso) pila.push(b.paso);
  b.paso = paso;
  fallo = null;
  guardarAvance();
  pintar();
}
const avanzar = () => irA(pasoPendiente(b, P));
function atras() {
  if (listo || !b || !pila.length) return window.closeModal(v.id);
  const antes = pila.pop();
  b.paso = antes;
  fallo = null;
  guardarAvance();
  pintar();
}

const opcion = (dato, valor, contenido, extra) => '<button type="button" class="rec-op' + (extra || '') + '" data-' + dato + '="' + esc(valor) + '">' + contenido + '</button>';
const elegida = si => (si ? ' elegida' : '');
function unicos(valores) {
  const m = new Map();
  valores.map(texto).filter(Boolean).forEach(x => { if (!m.has(norm(x))) m.set(norm(x), x); });
  return Array.from(m.values());
}
// Lo más usado primero
function porUso(valores) {
  const n = new Map();
  valores.map(texto).filter(Boolean).forEach(x => { const k = norm(x); const c = n.get(k) || [x, 0]; c[1]++; n.set(k, c); });
  return Array.from(n.values()).sort((a, c) => c[1] - a[1]).map(x => x[0]);
}
const apps = () => productos().flatMap(aplicacionesDe);
const marcasSugeridas = () => unicos(porUso(apps().map(a => a.marca)).concat(MARCAS));
function modelosSugeridos(marca) {
  const fija = Object.keys(MODELOS).find(k => norm(k) === norm(marca));
  const delCatalogo = (catalogoEnMemoria() || []).filter(x => x.validado && x.activo !== false && norm(x.marca) === norm(marca)).map(x => x.modelo);
  return unicos(porUso(apps().filter(a => norm(a.marca) === norm(marca)).map(a => a.modelo)).concat(delCatalogo, fija ? MODELOS[fija] : []));
}

// ── Sugerencias del catálogo de vehículos (solo lo validado; con un toque; nunca impide escribirlo a mano) ──
function htmlDelCatalogo() {
  const lista = catalogoEnMemoria();
  if (!lista || !b || !b.modelo) return '';
  const s = sugerencias(lista, b.marca, b.modelo, P);
  if (!s.validas.length) return s.porValidar ? '<p class="rec-duda">El catálogo tiene este auto <b>sin validar</b>: no se usa. Si no sabes los años, pregunta.</p>' : '';
  return (s.validas.length > 1 ? '<p class="rec-duda">Hay ' + s.validas.length + ' en el catálogo. ¿Cuál es? Si dudas, pregunta.</p>' : '') +
    s.validas.map(x => '<button type="button" class="rec-del-catalogo" data-catalogo="' + esc(x.id) + '">' + icono('circle-check', 24) + '<span><small>Según el catálogo</small><b>' + esc(modeloCon(x.modelo, x.generacion) + ' · ' + rangoDe(x)) + '</b></span></button>').join('');
}
// El catálogo se lee una vez por sesión; si llega con la pantalla abierta, solo se pinta su cuadro
function pedirCatalogo() {
  if (catalogoEnMemoria()) return;
  cargarCatalogo().then(() => {
    const caja = v && $('.rec-catalogo', v);
    if (caja && b && b.paso === 'anio') caja.innerHTML = htmlDelCatalogo() + htmlAniosIA();
  }).catch(e => console.warn('Catálogo:', e.message));
}

// ── Años "según tus piezas anteriores" (memoria de la IA): solo SUGIERE, con un toque; el catálogo validado siempre manda ──
// Los años salen de lo que el equipo ya capturó de este mismo modelo. Nunca se llenan solos y nunca de una foto.
function pedirAniosIA() {
  if (!b || !b.marca || !b.modelo || !conRed()) return;
  const clave = norm(b.marca) + '|' + norm(b.modelo) + '|' + norm(b.generacion);
  if (b.anioSugClave === clave) return;
  const mio = b;
  mio.anioSugClave = clave; mio.anioSug = null;
  const u = window.auth && window.auth.currentUser;
  if (!u) return;
  u.getIdToken().then(token => fetch('/api/pepito', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ accion: 'ia_anios', marca: mio.marca, modelo: mio.modelo, generacion: mio.generacion || '' }) }))
    .then(r => r.json()).then(j => {
      if (b !== mio || mio.anioSugClave !== clave) return;
      mio.anioSug = j && j.sugerencia && j.sugerencia.texto ? { texto: j.sugerencia.texto, frase: j.sugerencia.frase, piezas: j.sugerencia.piezas } : null;
      const caja = v && $('.rec-catalogo', v);
      if (caja && mio.paso === 'anio') caja.innerHTML = htmlDelCatalogo() + htmlAniosIA();
    }).catch(() => {});
}
function htmlAniosIA() {
  const lista = catalogoEnMemoria();
  if (!lista || !b || !b.modelo || !b.anioSug) return '';
  if (sugerencias(lista, b.marca, b.modelo, P).validas.length) return ''; // si el catálogo validado lo tiene, esa es la fuente
  if (String(b.anio) === String(b.anioSug.texto)) return '';
  b.anioMostrada = b.anioSug.texto;
  const x = b.anioSug, r = String(x.texto).split('-');
  return '<button type="button" class="rec-ia" data-anio-ia="1"><span><small>Según tus piezas anteriores de este modelo' + (x.piezas ? ' (' + x.piezas + ' piezas)' : '') + '</small><b>' + esc(r[1] ? r[0] + ' al ' + r[1] : r[0]) + '</b></span><em>Sí, igual</em></button>' +
    '<p class="rec-suave">¿No es igual? Escribe o elige el año abajo.</p>';
}
// Después de guardar, la memoria aprende de lo que quedó guardado (nunca estorba: si falla, la pieza ya está guardada)
function aprender(p, sugeridas) {
  const u = window.auth && window.auth.currentUser;
  if (!u || !p || !p.id) return;
  u.getIdToken().then(token => fetch('/api/pepito', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ accion: 'aprender', productoId: p.id, sugeridas }) })).catch(() => {});
}
// Lo que la IA sugirió y se vio en pantalla, para medir cuánto se acepta y cuánto se corrige
function sugeridasDe(mio) {
  const antes = b; b = mio;
  const r = {};
  try {
    ['tipo', 'lado', 'color', 'marca', 'modelo'].forEach(k => { const s = sugerido(k); if (s) r[k] = s.valor; });
    if (mio.anioMostrada) r.anios = mio.anioMostrada;
  } finally { b = antes; }
  return r;
}

// ── "Sugerir con IA": de la foto, la IA SUGIERE pieza, lado, color y (si se ve claro) marca y modelo. Nada se llena solo:
// cada sugerencia sale como un botón marcado "Sugerido por IA" y se confirma con un toque; el estado y los años nunca vienen de la IA.
let iaActiva = null, iaCargando = false, iaMensaje = '';
function consultarIA() {
  if (iaActiva !== null) return;
  iaActiva = false;
  fetch('/api/pepito').then(r => r.json()).then(j => { iaActiva = !!(j && j.activo); if (b && pasoActual() === 'fotos') pintar(); }).catch(() => {});
}
// La foto va a la IA chica (~800 px, JPEG) para que sea rápida y barata
function fotoParaIA(url) {
  return new Promise((ok, mal) => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, 800 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      ok(c.toDataURL('image/jpeg', 0.7));
    };
    im.onerror = () => mal(new Error('foto'));
    im.src = url;
  });
}
async function sugerirIA() {
  const mio = b;
  if (!mio || !mio.fotos.length || mio.ia || iaCargando) return;
  iaCargando = true; iaMensaje = '';
  pintar();
  try {
    const u = window.auth && window.auth.currentUser;
    if (!u) throw new Error('sesion');
    const [foto, token] = await Promise.all([fotoParaIA(mio.fotos[0].foto), u.getIdToken()]);
    const ya = { tipo: mio.tipo, lado: mio.lado || '', color: mio.color, marca: mio.marca, modelo: mio.modelo };
    const r = await fetch('/api/pepito', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ accion: 'sugerir_foto', foto, ya }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) iaMensaje = d.error || 'La IA no pudo ahora. Sigue a mano.';
    else if (!d.disponible) iaMensaje = d.motivo || 'La IA no está disponible. Sigue a mano.';
    else if (d.omitida) iaMensaje = 'Ya llenaste todo lo que la IA sabe sugerir.';
    else if (d.es_pieza === false) iaMensaje = 'La foto no parece una pieza. Sigue a mano.';
    else if (!Object.keys(d.sugerencia || {}).length) iaMensaje = 'La IA no vio nada con seguridad. Sigue a mano.';
    else mio.ia = { sug: d.sugerencia };
  } catch (e) { iaMensaje = 'La IA no pudo ahora. Sigue a mano.'; }
  iaCargando = false;
  if (b === mio) { guardarAvance(); pintar(); }
}
// Lo que sugirió la IA para este campo (solo si todavía no se ha elegido otra cosa y encaja con lo ya elegido)
function sugerido(campo) {
  const s = b && b.ia && b.ia.sug && b.ia.sug[campo];
  if (!s || !s.valor) return null;
  if (campo === 'lado' && (!b.tipo || !b.ia.sug.tipo || b.ia.sug.tipo.valor !== b.tipo)) return null;
  if (campo === 'modelo' && (!b.ia.sug.marca || norm(b.ia.sug.marca.valor) !== norm(b.marca))) return null;
  return s;
}
const fueIA = (campo, valor) => { const s = b && b.ia && b.ia.sug && b.ia.sug[campo]; return !!s && norm(s.valor) === norm(valor) && sugerido(campo) !== null; };
const etiquetaIA = ' <i class="rec-ia-tag">IA</i>';
// Botón de un toque; usa los mismos data-* que las opciones normales, así confirmar es igual que elegir
function bannerIA(campo, nombre) {
  const s = sugerido(campo);
  if (!s || (campo === 'tipo' && b.tipo) || (campo === 'color' && b.color) || (campo === 'marca' && b.marca) || (campo === 'modelo' && b.modelo) || (campo === 'lado' && b.lado)) return '';
  return '<button type="button" class="rec-ia" data-' + campo + '="' + esc(s.valor) + '"><span><small>Sugerido por IA' + (s.seguridad === 'media' ? ' (no muy seguro)' : '') + '</small><b>' + esc(nombre || s.valor) + '</b></span><em>Sí, es esa</em></button>' +
    '<p class="rec-suave">¿No es? Elige otra abajo.</p>';
}

const PANTALLAS = {
  fotos() {
    const n = b.fotos.length;
    const lleno = n >= MAX_FOTOS;
    const cuerpo = '<div class="rec-fotos">' + b.fotos.map((f, i) => '<figure><img src="' + f.foto + '" alt="Foto ' + (i + 1) + '">' +
      (i ? '<button type="button" class="rec-portada" data-portada="' + i + '">Poner primero</button>' : '<figcaption>Portada</figcaption>') +
      '<button type="button" class="rec-quitar" data-quitar="' + i + '" aria-label="Quitar la foto ' + (i + 1) + '">' + icono('x', 22) + '</button></figure>').join('') +
      (preparando ? '<figure class="rec-cargando"><span>Preparando…</span></figure>' : '') + '</div>' +
      (erroresFoto.length ? '<div class="rec-error" role="alert">' + erroresFoto.map(x => '<p>' + esc(x) + '</p>').join('') + '</div>' : '') +
      (lleno ? '<p class="rec-suave">Ya están las ' + MAX_FOTOS + ' fotos.</p>'
        : '<label class="rec-grande' + (n ? ' chica' : '') + '" tabindex="0" for="rec-in-camara">' + icono('camera', 30) + '<span><b>' + (n ? 'Tomar otra foto' : 'Tomar foto') + '</b><small>' + n + ' de ' + MAX_FOTOS + '</small></span></label>' +
          '<label class="rec-liga" tabindex="0" for="rec-in-galeria">Elegir de la galería</label>');
    const ia = !n || preparando || !iaActiva ? '' :
      b.ia ? '<p class="rec-ia-nota">' + icono('sparkles', 18) + ' La IA ya sugirió: ' + esc(['tipo', 'lado', 'color', 'marca', 'modelo'].map(k => b.ia.sug[k] && (k === 'tipo' ? b.ia.sug.tipo.nombre : b.ia.sug[k].valor)).filter(Boolean).join(' · ')) + '. En cada paso la confirmas con un toque. El estado y el año los pones tú.</p>'
        : '<button type="button" class="rec-liga rec-ia-btn' + (iaCargando ? ' mk-ocupado' : '') + '" data-rec="sugerir-ia"' + (iaCargando ? ' disabled aria-busy="true"' : '') + '>' + icono('sparkles', 18) + ' ' + (iaCargando ? 'Mirando la foto…' : 'Sugerir con IA') + '</button>' +
          (iaMensaje ? '<p class="rec-suave" role="status">' + esc(iaMensaje) + '</p>' : '');
    const pie = ia + '<button type="button" class="btn ' + (n ? 'btn-primary' : 'btn-secondary') + ' rec-sig" data-rec="seguir-fotos"' + (preparando ? ' disabled' : '') + '>' + (n ? 'Siguiente' : 'Seguir sin foto') + '</button>';
    return [cuerpo, pie];
  },
  tipo() {
    const boton = t => '<button type="button" class="rec-op rec-tipo' + elegida(b.tipo === t.prefijo) + '" data-tipo="' + t.prefijo + '" data-buscar="' + esc(norm(t.nombre + ' ' + (OTROS_NOMBRES[t.prefijo] || ''))) + '">' + esc(t.nombre) + '</button>';
    const usados = porUso(productos().filter(esPieza).map(p => p.tipoPieza)).map(x => P.tipoDe(x)).filter(t => t && t.prefijo !== 'OTR').slice(0, 6);
    const grupos = unicos(P.TIPOS.map(t => t.grupo)).filter(g => g !== 'Otra');
    const cuerpo = bannerIA('tipo', (sugerido('tipo') || {}).nombre) + '<input type="search" class="rec-buscar" placeholder="Escribe para buscar: puerta, faro…" aria-label="Buscar tipo de pieza" autocomplete="off" enterkeyhint="search">' +
      (usados.length >= 3 ? '<section class="rec-grupo rec-usados"><h3>Las más recibidas</h3><div class="rec-rejilla">' + usados.map(boton).join('') + '</div></section>' : '') +
      grupos.map(g => '<section class="rec-grupo"><h3>' + esc(g) + '</h3><div class="rec-rejilla">' + P.TIPOS.filter(t => t.grupo === g).map(boton).join('') + '</div></section>').join('') +
      '<section class="rec-otra"><h3>¿No está en la lista?</h3><div class="rec-libre"><input type="text" id="rec-otra" maxlength="60" placeholder="Escribe qué pieza es" value="' + esc(b.otra) + '" aria-label="Nombre de otra pieza"><button type="button" class="btn btn-secondary" data-rec="otra" data-enter>Usar</button></div></section>';
    return [cuerpo, ''];
  },
  lado() {
    const t = P.tipoDe(b.tipo);
    const lados = P.LADOS[t.lados] || [];
    const cuerpo = '<p class="rec-de">' + esc(t.prefijo === 'OTR' ? b.otra : t.nombre) + '</p>' + bannerIA('lado') + '<div class="rec-rejilla dos">' +
      lados.map(l => opcion('lado', l, esc(l), ' alta' + elegida(b.lado === l))).join('') + '</div>' +
      '<button type="button" class="rec-liga" data-lado="">No lleva lado / no sé</button>';
    return [cuerpo, ''];
  },
  marca() {
    const carro = ultimoCarro();
    const cuerpo = bannerIA('marca') + (carro ? '<button type="button" class="rec-mismo" data-rec="mismo">' + icono('refresh-cw', 22) + '<span><small>Mismo carro de la anterior</small><b>' + esc(nombreCarro(carro)) + '</b></span></button>' : '') +
      '<div class="rec-libre"><input type="text" id="rec-marca" maxlength="40" placeholder="Buscar o escribir otra marca" aria-label="Marca del carro" autocomplete="off"><button type="button" class="btn btn-secondary" data-rec="otra-marca" data-enter hidden>Usar</button></div>' +
      '<div class="rec-rejilla">' + marcasSugeridas().slice(0, 40).map((m, i) => '<button type="button" class="rec-op' + elegida(norm(b.marca) === norm(m)) + '" data-marca="' + esc(m) + '" data-buscar="' + esc(norm(m)) + '"' + (i >= 18 ? ' data-extra hidden' : '') + '>' + esc(m) + '</button>').join('') + '</div>' +
      '<button type="button" class="rec-liga" data-rec="sin-carro">No sé de qué carro es</button>';
    return [cuerpo, ''];
  },
  modelo() {
    pedirCatalogo();
    const lista = modelosSugeridos(b.marca);
    const cuerpo = '<p class="rec-de">' + esc(b.marca) + '</p>' + bannerIA('modelo') +
      '<div class="rec-libre"><input type="text" id="rec-modelo" maxlength="40" placeholder="Buscar o escribir el modelo" aria-label="Modelo del carro" autocomplete="off"><button type="button" class="btn btn-secondary" data-rec="otro-modelo" data-enter hidden>Usar</button></div>' +
      '<div class="rec-rejilla">' + lista.slice(0, 40).map(m => '<button type="button" class="rec-op' + elegida(norm(b.modelo) === norm(m)) + '" data-modelo="' + esc(m) + '" data-buscar="' + esc(norm(m)) + '">' + esc(m) + '</button>').join('') + '</div>' +
      '<button type="button" class="rec-liga" data-modelo="">No sé el modelo</button>';
    return [cuerpo, ''];
  },
  anio() {
    pedirCatalogo();
    pedirAniosIA();
    const hoy = new Date().getFullYear();
    const anios = Array.from({ length: hoy + 1 - 1999 }, (x, i) => hoy + 1 - i);
    const r = String(b.anio || '').split('-');
    const caja = (id, nombre, ejemplo, valor) => '<input type="text" id="' + id + '" inputmode="numeric" maxlength="4" placeholder="' + ejemplo + '" aria-label="' + nombre + '" value="' + esc(valor || '') + '">';
    const cuerpo = '<p class="rec-de">' + esc([b.marca, b.modelo].filter(Boolean).join(' ')) + '</p>' +
      '<div class="rec-catalogo">' + htmlDelCatalogo() + htmlAniosIA() + '</div>' +
      '<p class="rec-suave">¿Son varios años? Escribe del primero al último (2011 o 11)</p>' +
      '<div class="rec-libre rec-rango"><span>Del</span>' + caja('rec-desde', 'Desde el año', '2011', r[1] ? r[0] : '') + '<span>al</span>' + caja('rec-hasta', 'Hasta el año', '2016', r[1]) + '<button type="button" class="btn btn-secondary" data-rec="otro-anio" data-enter>Usar</button></div>' +
      '<p class="rec-suave">¿Un solo año? Tócalo</p><div class="rec-rejilla anios">' +
      anios.map(a => opcion('anio', a, a, elegida(Number(b.anio) === a))).join('') + '</div>' +
      '<button type="button" class="rec-liga" data-anio="">No sé el año</button>' +
      '<button type="button" class="rec-liga" data-rec="proponer">Proponer este auto al catálogo</button>';
    return [cuerpo, ''];
  },
  color() {
    const cuerpo = bannerIA('color') + '<div class="rec-rejilla colores">' + P.COLORES.map(c => opcion('color', c, '<i style="background:' + (COLORES_CSS[c] || '#888') + '"></i><span>' + esc(c) + '</span>', ' rec-color' + elegida(b.color === c))).join('') + '</div>';
    return [cuerpo, ''];
  },
  estado() {
    const cuerpo = '<div class="rec-estados">' + P.ESTADOS.map(e => opcion('estado', e.clave, '<b>' + e.clave + '</b><span><strong>' + PALABRA_ESTADO[e.clave] + '</strong><small>' + esc(e.ayuda) + '</small></span>', ' rec-est e-' + e.clave + elegida(b.estado === e.clave))).join('') + '</div>' +
      '<p class="rec-suave">A es la mejor. C es la más dañada.</p>';
    return [cuerpo, ''];
  },
  revisar() {
    const t = P.tipoDe(b.tipo);
    const fila = (nombre, valor, paso, ia) => '<button type="button" class="rec-dato" data-cambiar="' + paso + '"><span>' + nombre + '</span><b>' + esc(valor) + (ia ? etiquetaIA : '') + '</b><em>Cambiar</em></button>';
    const lugares = unicos(productos().map(p => p.ubicacion)).slice(0, 100);
    const cuerpo = '<p class="rec-titulo-pieza">' + esc(descripcionBorrador(b, P)) + '</p><div class="rec-resumen">' +
      fila('Fotos', b.fotos.length ? b.fotos.length + (b.fotos.length === 1 ? ' foto' : ' fotos') : 'Sin foto', 'fotos') +
      fila('Pieza', t.prefijo === 'OTR' ? b.otra : t.nombre, 'tipo', fueIA('tipo', b.tipo)) +
      (t.lados ? fila('Lado', b.lado || 'Sin lado', 'lado', fueIA('lado', b.lado)) : '') +
      fila('Carro', nombreCarro(b) || 'No se sabe', 'marca', fueIA('marca', b.marca) || fueIA('modelo', b.modelo)) +
      fila('Color', b.color, 'color', fueIA('color', b.color)) +
      '<button type="button" class="rec-dato" data-cambiar="estado"><span>Estado</span><b><i class="rec-estado e-' + esc(b.estado) + '">' + esc(b.estado) + '</i> ' + PALABRA_ESTADO[b.estado] + '</b><em>Cambiar</em></button></div>' +
      '<label class="rec-campo">Ubicación en bodega (opcional)<input type="text" id="rec-ubicacion" maxlength="60" list="rec-dl-lugar" placeholder="Ej. Anaquel B-3" value="' + esc(b.ubicacion) + '"></label>' +
      '<datalist id="rec-dl-lugar">' + lugares.map(x => '<option value="' + esc(x) + '"></option>').join('') + '</datalist>' +
      '<label class="rec-campo">Daños o detalles (opcional)<textarea id="rec-detalle" maxlength="500" rows="2" placeholder="Ej. rayón en la esquina, sin vidrio">' + esc(b.detalle) + '</textarea></label>';
    const pie = (fallo ? '<div class="rec-error" role="alert"><p>' + esc(fallo) + '</p><p>Lo que capturaste no se perdió.</p></div>' : '') +
      (guardando && lento ? '<p class="rec-error" role="status">Está tardando. Revisa el internet; puedes reintentar sin miedo, no se repite la pieza.</p>' : '') +
      '<button type="button" class="btn btn-primary rec-sig' + (guardando && !lento ? ' mk-ocupado' : '') + '" data-rec="guardar"' + (guardando && !lento ? ' disabled aria-busy="true"' : '') + '>' + (guardando ? (lento ? 'Reintentar' : 'Guardando…') : 'Guardar y sacar SKU') + '</button>';
    return [cuerpo, pie];
  },
  listo() {
    const p = listo;
    const carro = (aplicacionesDe(p)[0]) || {};
    const cuerpo = '<div class="rec-listo">' + icono('circle-check', 44) + '<p>Pega la etiqueta en la pieza (o escríbele este SKU)</p><strong class="rec-sku">' + esc(p.sku) + '</strong>' +
      '<p class="rec-titulo-pieza">' + esc(p.descripcion) + '</p><span class="rec-estado grande e-' + esc(p.estadoPieza) + '">' + esc(p.estadoPieza) + '</span>' +
      '<button type="button" class="rec-liga" data-rec="copiar">Copiar SKU</button><button type="button" class="rec-liga" data-rec="ver">Ver la ficha</button></div>';
    const pie = '<button type="button" class="btn btn-primary rec-sig" data-rec="etiqueta">' + icono('printer', 20) + '<span>Imprimir etiqueta</span></button>' +
      '<div class="rec-dos"><button type="button" class="btn btn-secondary" data-rec="otra-pieza">Recibir otra</button>' +
      (carro.marca || carro.modelo ? '<button type="button" class="btn btn-secondary" data-rec="mismo-auto">Otra del mismo carro</button>' : '') + '</div>';
    return [cuerpo, pie];
  }
};

let pasoPintado = '';
function pintar() {
  if (!v || (!b && !listo)) return;
  const paso = pasoActual();
  const [cuerpo, pie] = PANTALLAS[paso]();
  $('#rec-paso-t', v).textContent = paso === 'fotos' ? 'Foto de la pieza' : NOMBRE_PASO[paso];
  const c = $('.rec-cuerpo', v), arriba = pasoPintado === paso ? c.scrollTop : 0;
  c.innerHTML = cuerpo;
  $('.rec-pie', v).innerHTML = pie;
  c.scrollTop = arriba;
  pasoPintado = paso;
  const n = AVANCE.findIndex(g => g.includes(paso));
  $('.rec-progreso', v).innerHTML = paso === 'listo' ? '' : AVANCE.map((g, i) => '<i class="' + (i < n ? 'hecho' : i === n ? 'aqui' : '') + '"></i>').join('');
  const atrasB = $('.rec-atras', v);
  atrasB.disabled = guardando && !lento;
  $('span', atrasB).textContent = paso === 'listo' ? 'Cerrar' : 'Atrás';
  $('.rec-salir', v).hidden = paso === 'listo';
  v.dataset.paso = paso;
}

// ── Fotos ──
async function agregarFotos(archivos) {
  const mio = b;
  if (!mio || !archivos.length) return;
  erroresFoto = [];
  preparando++;
  if (abierta()) pintar();
  let sobran = 0;
  for (const archivo of archivos) {
    if (mio.fotos.length >= MAX_FOTOS) { sobran++; continue; }
    try {
      const f = await comprimirFoto(archivo, avisar);
      if (b !== mio) break;
      if (mio.fotos.length >= MAX_FOTOS) sobran++; else mio.fotos.push(f);
      guardarAvance();
    } catch (e) {
      console.warn('Foto:', e);
      erroresFoto.push('No se agregó "' + (archivo.name || 'foto') + '": ' + e.message);
    }
  }
  if (sobran) erroresFoto.push('Solo caben ' + MAX_FOTOS + ' fotos.');
  preparando--;
  if (b === mio && abierta()) pintar();
  programarModulo();
}
function alElegirArchivo(e) {
  if (!e.target.matches('input[type=file]')) return;
  const archivos = Array.from(e.target.files || []);
  e.target.value = '';
  agregarFotos(archivos);
}

// ── Guardar ──
async function comoTransaccion() {
  const fs = await import(URL_FIRESTORE);
  return {
    ref,
    leer: r => window.getDoc(r),
    transaccion: fn => fs.runTransaction(window.db, fn),
    async mayorRegistrado() {
      const leer = fs.getDocsFromServer || fs.getDocs;
      const s = await leer(fs.query(fs.collection(window.db, 'skus'), fs.orderBy('numero', 'desc'), fs.limit(1)));
      return s.docs.reduce((m, d) => Math.max(m, Number(d.data().numero) || 0), 0);
    }
  };
}
async function guardar() {
  if (!b || (guardando && !lento)) return;
  const mio = b, quien = { uid: uid(), nombre: miNombre() };
  if (!puede()) return avisar('Tu rol no puede recibir piezas', 'error');
  mio.ubicacion = texto(mio.ubicacion);
  if (pasoPendiente(mio, P) !== 'revisar') return avanzar();
  if (!conRed()) { fallo = 'No hay internet. Toca Guardar cuando regrese la señal.'; guardarAvance(); return pintar(); }
  guardando = true; lento = false; fallo = null;
  pintar();
  const reloj = setTimeout(() => { if (b === mio && guardando) { lento = true; pintar(); } }, 20000);
  clearTimeout(porGuardar);
  porGuardar = 0;
  await conTope(escribirBorrador(dueno, mio), 1500);
  try {
    const io = await comoTransaccion();
    const ahora = Date.now();
    const r = await registrarPieza(io, {
      productoId: mio.id, prefijo: mio.tipo, minimo: mayorEn(productos()),
      usados: productos().flatMap(p => [p.codigo, p.sku]),
      armar: (numero, sku) => {
        const extras = mio.fotos.slice(1).map((f, i) => mio.id + '_' + (f.clave || (f.clave = nuevoId())));
        const marca = { updatedAt: window.serverTimestamp(), updatedBy: quien.uid };
        const producto = Object.assign(armarProducto(mio, { sku, numero, uid: quien.uid, nombre: quien.nombre, ahora, compatibilidadDe: textoAplicaciones }, P),
          { tieneFoto: mio.fotos.length > 0, fotoEn: mio.fotos.length ? ahora : 0, fotosExtra: extras, createdAt: window.serverTimestamp() }, marca);
        const fotos = mio.fotos.map((f, i) => [i ? extras[i - 1] : mio.id, Object.assign({ productoId: mio.id, foto: f.foto }, f.ancho ? { ancho: f.ancho } : {}, f.alto ? { alto: f.alto } : {}, marca)]);
        return { producto, fotos, sku: { sku, numero, productoId: mio.id, tipoPieza: mio.tipo, creadoEn: ahora, creadoPor: quien.nombre, creadoPorUid: quien.uid } };
      }
    }, P);
    exito(mio, r, quien);
  } catch (e) {
    console.error('Recibir pieza:', e);
    if (b !== mio) return;
    fallo = motivoError(e).texto;
    // Si salió de la captura, que no se quede sin enterarse
    if (!abierta()) avisar(fallo, 'error');
  } finally {
    clearTimeout(reloj);
    // Con un reintento en curso, el que ya terminó bien manda
    if (b === mio || !b) { guardando = false; lento = false; }
    if (abierta()) pintar();
    programarModulo();
  }
}
function exito(mio, r, quien) {
  if (b !== mio) return; // otro intento de esta misma pieza ya contestó
  const p = r.producto;
  quitarBorrador(dueno);
  if (mio.marca || mio.modelo) recordarCarro(mio);
  const sugeridas = sugeridasDe(mio);
  b = null; listo = p; pila = [];
  if (!r.repetida) aprender(p, sugeridas);
  guardando = false; lento = false;
  // Historial de existencias de la ficha; si no se puede, la pieza ya quedó guardada
  const mov = ref('movimientos', 'recepcion_' + p.id);
  window.getDoc(mov).then(s => (s.exists() ? null : window.setDoc(mov, {
    productoId: p.id, codigo: p.codigo, descripcion: p.descripcion, tipo: 'alta', cantidad: 1, stockAntes: 0, stockDespues: 1,
    motivo: 'Recepción de pieza', nota: '', por: quien.uid, porNombre: quien.nombre, createdAt: window.serverTimestamp()
  }))).catch(e => console.warn('Movimiento no guardado:', e));
  // Si cerró la captura y sigue en "Recibir", se le enseña el SKU; si ya anda en otra pantalla, solo se le avisa
  const enRecibir = mod.classList.contains('active') && !$('.modal-overlay.open:not(.rec-ventana)');
  if (r.repetida) avisar('Esta pieza ya se había guardado con el SKU ' + p.sku + '. Si cambiaste algo, corrígelo en su ficha.', 'info');
  else if (!abierta()) avisar('Pieza guardada: ' + p.sku + (enRecibir ? '' : '. Está en "Etiquetas pendientes".'), 'success');
  if (!abierta() && enRecibir) window.openModal(v.id);
  pintar();
  programarModulo();
}

function nuevaCaptura(carro) {
  b = nuevoBorrador(nuevoId(), carro);
  listo = null; pila = []; fallo = null; erroresFoto = [];
  b.paso = 'fotos';
  pintar();
}

function alEscribir(e) {
  const i = e.target;
  if (!b) return;
  if (i.id === 'rec-ubicacion') { b.ubicacion = i.value; return guardarPronto(); }
  if (i.id === 'rec-detalle') { b.detalle = i.value; return guardarPronto(); }
  if (i.id === 'rec-otra') { b.otraEscrita = i.value; return; }
  const q = norm(i.value);
  if (i.matches('.rec-buscar')) {
    const vistos = new Set();
    $$('.rec-tipo', v).forEach(x => {
      const si = (!q || x.dataset.buscar.includes(q)) && !(q && vistos.has(x.dataset.tipo));
      if (si) vistos.add(x.dataset.tipo);
      x.hidden = !si;
    });
    $$('.rec-grupo', v).forEach(g => { g.hidden = !$$('.rec-tipo', g).some(x => !x.hidden); });
    // Si no hay ninguna, lo escrito queda listo para "Otra pieza"
    if (q && !vistos.size) { $('#rec-otra', v).value = i.value; $('.rec-otra h3', v).textContent = 'No la encontré. ¿La guardo así?'; }
    else $('.rec-otra h3', v).textContent = '¿No está en la lista?';
    return;
  }
  if (i.id === 'rec-marca' || i.id === 'rec-modelo') {
    let exacta = false;
    $$('[data-buscar]', v).forEach(x => {
      x.hidden = q ? !x.dataset.buscar.includes(q) : x.hasAttribute('data-extra');
      if (x.dataset.buscar === q) exacta = true;
    });
    $('[data-enter]', v).hidden = !q || exacta;
  }
}

// Un toque por elección. Un doble toque no brinca el paso que sigue.
let ultimoPaso = 0;
function alTocarVentana(e) {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if (t.matches('.rec-atras')) { e.preventDefault(); return atras(); }
  const d = t.dataset;
  if (d.rec === 'salir') { window.closeModal(v.id); return programarModulo(); }
  if (e.timeStamp - ultimoPaso < 350) return;
  const pasar = () => { ultimoPaso = e.timeStamp; };
  if (listo) {
    if (d.rec === 'etiqueta') return imprimir([porId(listo.id) || listo]);
    if (d.rec === 'copiar') return navigator.clipboard ? navigator.clipboard.writeText(listo.sku).then(() => avisar('SKU copiado', 'success'), () => avisar('No se pudo copiar', 'error')) : null;
    if (d.rec === 'ver') { const id = listo.id; window.closeModal(v.id); return setTimeout(() => window.mayaInventario && window.mayaInventario.abrir(id), 260); }
    if (d.rec === 'otra-pieza') { pasar(); return nuevaCaptura(); }
    if (d.rec === 'mismo-auto') { pasar(); const a = aplicacionesDe(listo)[0] || {}; return nuevaCaptura({ marca: a.marca, modelo: a.modelo, generacion: listo.generacion, catalogoId: listo.catalogoId, anio: a.anioHasta && a.anioHasta !== a.anioDesde ? a.anioDesde + '-' + a.anioHasta : a.anioDesde || '' }); }
    return;
  }
  if (!b) return;
  if (d.rec === 'guardar') return guardar();
  if (guardando && !lento) return;
  if (d.quitar !== undefined) { pasar(); if (Number(d.quitar) === 0) { b.ia = null; iaMensaje = ''; } b.fotos.splice(Number(d.quitar), 1); guardarAvance(); return pintar(); }
  if (d.portada !== undefined) { pasar(); b.ia = null; iaMensaje = ''; b.fotos.unshift(...b.fotos.splice(Number(d.portada), 1)); guardarAvance(); return pintar(); }
  if (d.cambiar) { pasar(); return irA(d.cambiar); }
  if (d.rec === 'sugerir-ia') { pasar(); return sugerirIA(); }
  if (d.rec === 'seguir-fotos') { pasar(); return avanzar(); }
  const elegirTipo = (prefijo, otra) => {
    const t2 = P.tipoDe(prefijo);
    b.tipo = prefijo; b.otra = otra || '';
    if (!t2.lados) b.lado = '';
    else if (b.lado === '' || !(P.LADOS[t2.lados] || []).includes(b.lado)) b.lado = null;
    pasar();
    // Capturando por primera vez siempre se muestra el lado (aunque haya vuelto con Atrás); corrigiendo desde el resumen, solo si falta
    if (t2.lados && !pila.includes('revisar')) irA('lado'); else avanzar();
  };
  if (d.tipo) return elegirTipo(d.tipo);
  if (d.rec === 'otra') {
    const nombre = texto($('#rec-otra', v).value);
    if (!nombre) return avisar('Escribe qué pieza es', 'error');
    // Si escribió el nombre de una pieza de la lista, se usa esa
    const conocida = P.tipoDe(nombre);
    return conocida && conocida.prefijo !== 'OTR' ? elegirTipo(conocida.prefijo) : elegirTipo('OTR', nombre.charAt(0).toUpperCase() + nombre.slice(1));
  }
  if (d.lado !== undefined) { b.lado = d.lado; pasar(); return avanzar(); }
  if (d.rec === 'mismo') { const c = ultimoCarro(); if (!c) return; Object.assign(b, { marca: c.marca || '', modelo: c.modelo || '', anio: c.anio || '', generacion: c.generacion || '', catalogoId: c.catalogoId || '', carroListo: true }); pasar(); return avanzar(); }
  if (d.rec === 'sin-carro') { Object.assign(b, { marca: '', modelo: '', anio: '', generacion: '', catalogoId: '', carroListo: true }); pasar(); return avanzar(); }
  if (d.catalogo) {
    const x = (catalogoEnMemoria() || []).find(y => y.id === d.catalogo);
    if (!x || x.validado !== true) return;
    Object.assign(b, { modelo: x.modelo, generacion: x.generacion || '', catalogoId: x.id, anio: x.anioHasta && x.anioHasta !== x.anioDesde ? x.anioDesde + '-' + x.anioHasta : x.anioDesde, carroListo: true });
    pasar(); return avanzar();
  }
  if (d.anioIa !== undefined) {
    const s = b.anioSug;
    if (!s) return;
    if (String(s.texto) !== String(b.anio)) { b.generacion = ''; b.catalogoId = ''; }
    b.anio = s.texto; b.anioIA = true; b.carroListo = true; pasar(); return avanzar();
  }
  if (d.rec === 'proponer') return abrirCatalogo({ proponer: { marca: b.marca, modelo: b.modelo } });
  const conocido = (lista, x) => lista.find(y => norm(y) === norm(x)) || x;
  if (d.marca !== undefined || d.rec === 'otra-marca') {
    const m = d.marca !== undefined ? d.marca : conocido(marcasSugeridas(), texto($('#rec-marca', v).value));
    if (!m) return;
    if (norm(m) !== norm(b.marca)) { b.modelo = ''; b.anio = ''; b.anioIA = false; b.generacion = ''; b.catalogoId = ''; b.carroListo = false; }
    b.marca = m; pasar(); return irA('modelo');
  }
  if (d.modelo !== undefined || d.rec === 'otro-modelo') {
    const modelo = d.modelo !== undefined ? d.modelo : conocido(modelosSugeridos(b.marca), texto($('#rec-modelo', v).value));
    if (norm(modelo) !== norm(b.modelo)) { b.generacion = ''; b.catalogoId = ''; }
    b.modelo = modelo;
    pasar(); return irA('anio');
  }
  if (d.anio !== undefined || d.rec === 'otro-anio') {
    let a = d.anio ? Number(d.anio) : '';
    if (d.rec === 'otro-anio') {
      const desde = texto($('#rec-desde', v).value), hasta = texto($('#rec-hasta', v).value);
      const rango = P.leerAnios(desde && hasta ? desde + ' al ' + hasta : desde || hasta);
      if (!rango) return avisar('Revisa los años: por ejemplo del 2011 al 2016, o del 11 al 16', 'error');
      a = rango.desde === rango.hasta ? rango.desde : rango.desde + '-' + rango.hasta;
    }
    // Años escritos a mano: ya no son los del catálogo
    if (String(a) !== String(b.anio)) { b.generacion = ''; b.catalogoId = ''; } b.anioIA = false;
    b.anio = a; b.carroListo = true; pasar(); return avanzar();
  }
  if (d.color) { b.color = d.color; pasar(); return avanzar(); }
  if (d.estado) { b.estado = d.estado; pasar(); return avanzar(); }
}

// ══ Enlace ?pieza=SKU ══
const esperar = (cond, ms) => new Promise(ok => {
  const inicio = Date.now();
  const t = setInterval(() => {
    let si = false;
    try { si = !!cond(); } catch (e) { si = false; }
    if (si || Date.now() - inicio > ms) { clearInterval(t); ok(si); }
  }, 250);
});
function quitarParametro() {
  try {
    const u = new URL(location.href);
    u.searchParams.delete('pieza');
    u.searchParams.delete('k');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch (e) { /* sin historial */ }
}
async function abrirPedida() {
  if (!piezaPedida) return;
  const visible = () => { const a = document.getElementById('app'); return a && getComputedStyle(a).display !== 'none'; };
  // Sin tope: quien ve la ficha pública puede tardar en iniciar sesión
  if (!(await esperar(() => visible() && window.mayaInventario, Infinity))) return;
  if (window.mayaRoles && window.mayaRoles.soloChecador(rol())) { quitarParametro(); return avisar('Tu cuenta es solo para el Checador.', 'info'); }
  const q = compacto(piezaPedida);
  const buscar = () => productos().find(p => compacto(p.sku) === q) || productos().find(p => compacto(p.codigo) === q);
  const hallada = q && await esperar(buscar, 20000);
  quitarParametro();
  if (!hallada) return avisar('No encontré la pieza ' + piezaPedida, 'error');
  // El rol que entra directo a otro módulo termina de cambiar antes (cambiar de módulo cierra las ventanas)
  await new Promise(r => setTimeout(r, 400));
  const conInventario = !window.mayaRoles || window.mayaRoles.puedeModulo(rol(), 'inventario');
  if (conInventario && window.showModule) window.showModule('inventario');
  window.mayaInventario.abrir(buscar().id);
}

// ══ Arranque ══
async function iniciar() {
  const preparado = () => window.mayaPiezas && window.data && window.db && window.doc && window.openModal && window.toast && document.getElementById('mod-recibir');
  if (!(await esperar(preparado, 10000))) return console.warn('Recibir pieza: no se pudo preparar la pantalla');
  P = window.mayaPiezas;
  mod = document.getElementById('mod-recibir');
  const caja = document.createElement('div');
  caja.className = 'rec';
  mod.appendChild(caja);
  selectorFotos(mod, 'rec-in-inicio', 'inicio', true);
  crearVentana();
  document.addEventListener('visibilitychange', guardarLoPendiente);
  window.addEventListener('pagehide', guardarLoPendiente);
  mod.addEventListener('change', e => {
    if (e.target.matches('[data-marcar]')) {
      if (e.target.checked) marcadas.add(e.target.dataset.marcar); else marcadas.delete(e.target.dataset.marcar);
      return pintarModulo();
    }
    if (!e.target.matches('input[type=file]') || !puede()) return;
    const archivos = Array.from(e.target.files || []);
    e.target.value = '';
    if (!archivos.length) return;
    abrirCaptura('fotos');
    agregarFotos(archivos);
  });
  caja.addEventListener('keydown', abrirSelector);
  caja.addEventListener('click', e => {
    const t = e.target.closest('[data-rec]');
    if (!t) return;
    switch (t.dataset.rec) {
      case 'seguir': abrirCaptura(); break;
      case 'empezar': b = null; abrirCaptura('fotos'); break;
      case 'descartar':
        if (guardando) return pintarModulo();
        if (!window.confirm('¿Descartar la pieza a medias? Se pierden sus fotos y datos.')) return;
        b = null; quitarBorrador(dueno || uid()); pintarModulo(); break;
      case 'imprimir': { const l = pendientes(); imprimir(marcadas.size ? l.filter(p => marcadas.has(p.id)) : l); break; }
      case 'ninguna': marcadas.clear(); pintarModulo(); break;
      case 'escanear': abrirEscaneo('etiqueta'); break;
      case 'oficina': window.showModule('oficina-inventario'); break;
      case 'ficha': if (window.mayaInventario) window.mayaInventario.abrir(t.dataset.id); break;
      case 'etapa':
        window.showModule('inventario');
        if (window.mayaInventario) window.mayaInventario.filtrar({ etapa: t.dataset.etapa });
        break;
    }
  });
  // Escape = Atrás, solo si la captura es la única ventana abierta
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !abierta()) return;
    const abiertas = $$('.modal-overlay.open');
    if (abiertas.length === 1 && abiertas[0] === v && !$('.rec-atras', v).disabled) atras();
  });
  document.addEventListener('maya:productos', programarModulo);
  new MutationObserver(() => { if (mod.classList.contains('active')) pintarModulo(); }).observe(mod, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(() => { if (!v.classList.contains('open')) programarModulo(); }).observe(v, { attributes: true, attributeFilter: ['class'] });
  // Cada quien ve su pieza a medias; al salir de la cuenta se cierra lo abierto
  let revisado = '';
  async function sesion() {
    const app = document.getElementById('app');
    const u = getComputedStyle(app).display === 'none' ? '' : uid();
    if (u === revisado) return;
    revisado = u;
    guardarLoPendiente(); // lo último que escribió quien salió
    b = null; listo = null; pila = []; marcadas.clear(); guardando = false; lento = false;
    if (!u) { if (v.classList.contains('open')) v.classList.remove('open'); return; }
    dueno = u;
    const guardado = await leerBorrador(u);
    if (revisado === u && !b && guardado && Array.isArray(guardado.fotos)) b = guardado;
    programarModulo();
  }
  new MutationObserver(sesion).observe(document.getElementById('app'), { attributes: true, attributeFilter: ['style'] });
  sesion();
  window.mayaRecibir = {
    puede,
    abrir: () => { window.showModule('recibir'); },
    imprimir: ids => imprimir(ids.map(porId).filter(Boolean))
  };
  pintarModulo();
}

iniciar();
abrirPedida();
