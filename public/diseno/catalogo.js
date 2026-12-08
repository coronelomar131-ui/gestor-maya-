// Catálogo de vehículos en pantalla: ver, buscar, proponer, y (solo Dirección) editar y validar, con historial.
// Se lee UNA sola vez por sesión (cuota gratis de Firebase); el botón "Actualizar" lo vuelve a pedir.
import { icono } from './iconos.js';
import { COLECCION, EJEMPLOS, norm, nombreVehiculo, rangoDe, leerFormulario, repetido, entradaNueva, cambioEntrada, esDireccion, sugerencias } from './catalogo-datos.js';

export { nombreVehiculo, rangoDe, sugerencias };

const URL_FIRESTORE = 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const avisar = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);
const uid = () => (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || '';
function quien() {
  const u = ((window.data && window.data.usuarios) || []).find(x => x.uid === uid());
  const rol = window.currentRole || 'vendedor';
  const R = window.mayaRoles;
  return {
    rol, nombre: (u && u.nombre) || (window.miPerfil && window.miPerfil.nombre) || (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '',
    edita: R ? R.puedeModulo(rol, 'inventario') || R.puedeModulo(rol, 'recibir') : ['admin', 'almacen', 'facturacion'].includes(rol)
  };
}
function mensajeDe(e) {
  const todo = String((e && e.code) || '') + ' ' + String((e && e.message) || e);
  if (e && e.esNegocio) return e.message;
  if (/permission|insufficient/i.test(todo)) return 'Firebase no dio permiso para el catálogo. Avisa a Dirección (docs/PERMISOS_FIREBASE.md).';
  if (/unavailable|offline|network|failed to fetch|deadline/i.test(todo)) return 'No hay conexión. Revisa el internet.';
  if (/resource-exhausted|quota/i.test(todo)) return 'La base de datos llegó a su límite de uso. Intenta más tarde.';
  return 'No se pudo: ' + ((e && e.message) || e);
}

// ── Datos ──
let memoria = null, pidiendo = null, de = '';
export const catalogoEnMemoria = () => (de === uid() ? memoria : null);
export function cargarCatalogo(otraVez) {
  if (de !== uid()) { memoria = null; pidiendo = null; de = uid(); }
  if (memoria && !otraVez) return Promise.resolve(memoria);
  if (pidiendo) return pidiendo;
  const mio = de;
  pidiendo = window.getDocs(window.collection(window.db, COLECCION)).then(s => {
    const lista = s.docs.map(d => Object.assign({}, d.data(), { id: d.id }));
    if (mio === de) { memoria = lista; pidiendo = null; }
    return lista;
  }, e => { if (mio === de) pidiendo = null; throw e; });
  return pidiendo;
}
const ref = id => window.doc(window.db, COLECCION, id);
const nuevoId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
function recordar(v) {
  if (!memoria) return;
  const i = memoria.findIndex(x => x.id === v.id);
  if (i < 0) memoria.push(v); else memoria[i] = v;
}
async function transaccion(fn) {
  if (navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'unavailable' });
  const fs = await import(URL_FIRESTORE);
  return fs.runTransaction(window.db, fn);
}
async function crear(id, datos) {
  const r = await transaccion(async t => {
    const ya = await t.get(ref(id));
    if (ya.exists()) return Object.assign({}, ya.data(), { id });
    t.set(ref(id), datos);
    return Object.assign({}, datos, { id });
  });
  recordar(r);
  return r;
}
async function cambiar(id, accion, datos) {
  const u = quien();
  const r = await transaccion(async t => {
    const s = await t.get(ref(id));
    if (!s.exists()) throw Object.assign(new Error('Esa entrada ya no existe'), { esNegocio: true });
    const actual = s.data();
    const c = cambioEntrada(actual, accion, datos, u, Date.now());
    t.update(ref(id), c);
    return Object.assign({}, actual, c, { id });
  });
  recordar(r);
  return r;
}

// ── Pantalla ──
let v = null, vista = { tipo: 'lista' }, q = '', turno = 0, fallo = '', ocupado = false;
const $ = s => v.querySelector(s);
function crearVentana() {
  v = document.createElement('div');
  v.className = 'modal-overlay cat-ventana';
  v.id = 'cat-m';
  v.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="cat-t" style="max-width:640px">' +
    '<div class="modal-head"><h3 id="cat-t">Catálogo de vehículos</h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>' +
    '<div class="modal-body"></div><div class="modal-footer"></div></div>';
  document.body.appendChild(v);
  v.addEventListener('click', alTocar);
  v.addEventListener('input', e => { if (e.target.id === 'cat-q') { q = e.target.value; pintarLista(); } });
  v.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.cat-forma input')) { e.preventDefault(); const b = $('[data-cat="guardar"]'); if (b) b.click(); } });
}
const etiqueta = x => (x.activo === false ? '<span class="cat-marca off">Desactivado</span>' : x.validado ? '<span class="cat-marca ok">Validado</span>' : x.evidencia ? '<span class="cat-marca duda">Aprendida · sin validar</span>' : '<span class="cat-marca duda">Sin validar</span>');

// Lo que se ve con la búsqueda de ahora
function visibles() {
  const palabras = norm(q).split(' ').filter(Boolean);
  return (memoria || []).filter(x => { const t = norm([nombreVehiculo(x), (x.alias || []).join(' '), rangoDe(x)].join(' ')); return palabras.every(p => t.includes(p)); });
}
// Dirección: validar de una vez las que se ven (solo las que tienen años y no están validadas ni desactivadas)
const porValidarVisibles = () => visibles().filter(x => x.validado !== true && x.activo !== false && x.anioDesde && x.anioHasta);
const aprendidasPorValidar = () => (memoria || []).filter(x => x.evidencia && x.validado !== true && x.activo !== false).length;
function pintarMasivo() {
  const caja = $('.cat-masivo');
  if (!caja) return;
  const n = esDireccion(quien()) ? porValidarVisibles().length : 0;
  caja.innerHTML = n ? '<button type="button" class="btn btn-secondary btn-sm" data-cat="validarTodas">Validar todas las que veo (' + n + ')</button>' : '';
}
// ── "Cómo va la IA" (solo Dirección, solo informativo) ──
let panelIA = null, panelFallo = '';
function pintarPanelIA() {
  const caja = $('.cat-ia');
  if (!caja) return;
  if (!esDireccion(quien())) { caja.innerHTML = ''; return; }
  if (!panelIA) { caja.innerHTML = '<p class="oi-espera">' + (panelFallo ? esc(panelFallo) : 'Viendo cómo va la IA…') + '</p>'; return; }
  const p = panelIA, por = aprendidasPorValidar();
  caja.innerHTML = '<h4>Cómo va la IA <small>(últimos ' + p.dias + ' días)</small></h4>' +
    '<p>Conoce <b>' + p.modelos + '</b> ' + (p.modelos === 1 ? 'modelo' : 'modelos') + '. Propuestas por validar: <b>' + por + '</b>.</p>' +
    '<ul>' + p.campos.map(c => '<li>' + esc(c.nombre.charAt(0).toUpperCase() + c.nombre.slice(1)) + ': ' + (c.sugeridas ? '<b>' + c.porcentaje + '%</b> aceptado (' + c.aceptadas + ' de ' + c.sugeridas + ')' : 'sin casos todavía') + '</li>').join('') + '</ul>' +
    '<p class="oi-espera">' + esc(p.frase) + '</p>';
}
function cargarPanelIA() {
  const u = window.auth && window.auth.currentUser;
  if (!u || !esDireccion(quien())) return;
  panelFallo = '';
  u.getIdToken().then(t => fetch('/api/pepito', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ accion: 'ia_resumen' }) }))
    .then(r => r.json().then(j => ({ ok: r.ok, j }))).then(({ ok, j }) => { if (ok && j && j.campos) panelIA = j; else panelFallo = 'No pude ver cómo va la IA ahora.'; pintarPanelIA(); })
    .catch(() => { panelFallo = 'No pude ver cómo va la IA ahora.'; pintarPanelIA(); });
}

function pintarLista() {
  const caja = $('.cat-lista');
  if (!caja) return;
  if (!memoria) {
    caja.setAttribute('aria-busy', fallo ? 'false' : 'true');
    caja.innerHTML = fallo || !window.mayaCarga ? '<li class="cat-vacio">' + (fallo ? esc(fallo) : 'Cargando…') + '</li>' : '<li>' + window.mayaCarga.html('lista', 4) + '</li>';
    return;
  }
  caja.removeAttribute('aria-busy');
  const lista = visibles()
    .sort((a, b) => (a.activo === false) - (b.activo === false) || !!a.validado - !!b.validado || nombreVehiculo(a).localeCompare(nombreVehiculo(b), 'es'));
  caja.innerHTML = lista.length ? lista.map(x => '<li><button type="button" data-cat="ver" data-id="' + esc(x.id) + '"><span><b>' + esc(nombreVehiculo(x)) + '</b><small>' + esc(rangoDe(x) || 'Años sin saber') + ((x.alias || []).length ? ' · ' + esc(x.alias.join(', ')) : '') + '</small></span>' + etiqueta(x) + '</button></li>').join('')
    : '<li class="cat-vacio">' + (memoria.length ? 'No encontré ese vehículo.' : 'El catálogo todavía está vacío.') + '</li>';
  pintarMasivo();
  pintarPanelIA();
}

const campo = (id, nombre, valor, extra) => '<label class="oi-campo">' + nombre + '<input type="text" id="cat-f-' + id + '" autocomplete="off" value="' + esc(valor == null ? '' : valor) + '" ' + (extra || '') + '></label>';
function pintar() {
  if (!v) return;
  const u = quien(), jefe = esDireccion(u);
  const cuerpo = $('.modal-body'), pie = $('.modal-footer');
  const x = vista.id && memoria ? memoria.find(y => y.id === vista.id) : null;
  if (vista.tipo === 'ficha' && x) {
    const fila = (n, valor) => '<div><dt>' + n + '</dt><dd>' + esc(valor || '—') + '</dd></div>';
    $('#cat-t').textContent = nombreVehiculo(x);
    cuerpo.innerHTML = etiqueta(x) + (x.validado ? '' : '<p class="oi-espera">Este dato todavía no se puede usar como cierto.</p>') +
      '<dl class="oi-datos">' + fila('Marca', x.marca) + fila('Modelo', x.modelo) + fila('Generación', x.generacion) + fila('Años', rangoDe(x)) + fila('Otros nombres', (x.alias || []).join(', ')) + fila('Notas', x.notas) + (x.evidencia ? fila('Respaldo', 'Confirmada por ' + ((x.evidencia && x.evidencia.piezas) || '?') + ' piezas de ' + ((x.evidencia && x.evidencia.personas) || '?') + ' personas') : '') + '</dl>' +
      '<h4>Historial</h4><ul class="cat-historial">' + (x.historial || []).slice().reverse().map(h => '<li><span>' + esc(h.cambio) + '</span><small>' + esc(new Date(h.fecha).toLocaleString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })) + ' · ' + esc(h.por) + '</small></li>').join('') + '</ul>' +
      (fallo ? '<p class="oi-error" role="alert">' + esc(fallo) + '</p>' : '');
    pie.innerHTML = '<button type="button" class="btn btn-secondary" data-cat="volver">Volver</button>' + (jefe
      ? '<button type="button" class="btn btn-secondary" data-cat="' + (x.activo === false ? 'activar' : 'desactivar') + '">' + (x.activo === false ? 'Activar' : 'Desactivar') + '</button>' +
        '<button type="button" class="btn btn-secondary" data-cat="editar">Editar</button>' +
        (x.activo === false ? '' : x.validado ? '<button type="button" class="btn btn-secondary" data-cat="quitarValidacion">Quitar validación</button>' : '<button type="button" class="btn btn-primary" data-cat="validar">Validar</button>')
      : '');
    return;
  }
  if (vista.tipo === 'forma') {
    const d = x || vista.inicial || {};
    $('#cat-t').textContent = x ? 'Editar vehículo' : jefe ? 'Agregar vehículo' : 'Proponer vehículo';
    cuerpo.innerHTML = '<div class="cat-forma">' + (jefe ? '' : '<p class="oi-espera">Queda <b>sin validar</b> hasta que Dirección lo revise. Si no sabes los años, déjalos vacíos: no se inventan.</p>') +
      campo('marca', 'Marca *', d.marca, 'maxlength="40"') + campo('modelo', 'Modelo *', d.modelo, 'maxlength="40"') + campo('generacion', 'Generación (si tiene)', d.generacion, 'maxlength="40" placeholder="Ej. NG"') +
      '<div class="cat-anios">' + campo('anioDesde', 'Desde el año', d.anioDesde || '', 'inputmode="numeric" maxlength="4"') + campo('anioHasta', 'Hasta el año', d.anioHasta || '','inputmode="numeric" maxlength="4"') + '</div>' +
      campo('alias', 'Otros nombres (separados por coma)', (d.alias || []).join(', '), 'maxlength="300" placeholder="Ej. nueva línea"') + campo('notas', 'Notas', d.notas, 'maxlength="400"') +
      (jefe && !x ? '<label class="oi-casilla"><input type="checkbox" id="cat-f-validado"><span>Ya lo revisé: queda <b>validado</b></span></label>' : '') +
      '<p class="oi-error" role="alert"' + (fallo ? '' : ' hidden') + '>' + esc(fallo) + '</p></div>';
    pie.innerHTML = '<button type="button" class="btn btn-secondary" data-cat="volver">Cancelar</button><button type="button" class="btn btn-primary" data-cat="guardar">' + (jefe ? 'Guardar' : 'Enviar propuesta') + '</button>';
    return;
  }
  $('#cat-t').textContent = 'Catálogo de vehículos';
  const faltan = memoria ? EJEMPLOS.filter(e => !memoria.some(y => y.id === e.id || (norm(nombreVehiculo(y)) === norm(nombreVehiculo(e))))) : [];
  cuerpo.innerHTML = '<input type="search" class="search-box" id="cat-q" placeholder="Buscar: versa, aveo, 2020…" aria-label="Buscar vehículo" value="' + esc(q) + '">' +
    '<div class="cat-ia"></div><p class="oi-espera">Solo lo <b>validado</b> se sugiere al recibir piezas.</p><div class="cat-masivo"></div><ul class="cat-lista"></ul>' +
    (jefe && faltan.length ? '<button type="button" class="btn btn-secondary btn-sm" data-cat="ejemplos">Cargar los ' + faltan.length + ' ejemplos iniciales (sin validar)</button>' : '');
  pie.innerHTML = '<button type="button" class="btn btn-secondary" data-cat="actualizar">' + icono('refresh-cw', 16) + '<span>Actualizar</span></button>' +
    (u.edita ? '<button type="button" class="btn btn-primary" data-cat="nuevo">' + icono('plus', 16) + '<span>' + (jefe ? 'Agregar vehículo' : 'Proponer vehículo') + '</span></button>' : '');
  pintarLista();
}

function cargarYPintar(otraVez) {
  const mio = turno;
  fallo = '';
  // En el formulario no se repinta al llegar los datos: se perdería lo que se va escribiendo
  const repintar = () => { if (mio === turno && vista.tipo !== 'forma') pintar(); };
  cargarCatalogo(otraVez).then(repintar, e => { console.warn('Catálogo:', e); if (mio === turno) { fallo = mensajeDe(e); if (memoria) avisar(fallo, 'error'); repintar(); } });
}

async function conCandado(boton, tarea) {
  if (ocupado) return;
  ocupado = true;
  boton.disabled = true;
  try { await tarea(); }
  catch (e) { console.warn('Catálogo:', e); fallo = mensajeDe(e); avisar(fallo, 'error'); pintarError(); }
  finally { ocupado = false; boton.disabled = false; }
}
// En el formulario no se repinta (se perdería lo escrito): solo se muestra el motivo
function pintarError() {
  const p = $('.modal-body .oi-error');
  if (p) { p.hidden = !fallo; p.textContent = fallo; } else pintar();
}

function alTocar(e) {
  if (e.target === v || e.target.closest('.modal-close')) return window.closeModal(v.id);
  const b = e.target.closest('[data-cat]');
  if (!b || b.disabled) return;
  const accion = b.dataset.cat, u = quien();
  if (accion === 'ver') { vista = { tipo: 'ficha', id: b.dataset.id }; fallo = ''; return pintar(); }
  if (accion === 'volver') { vista = vista.tipo === 'forma' && vista.id ? { tipo: 'ficha', id: vista.id } : { tipo: 'lista' }; fallo = ''; return pintar(); }
  if (accion === 'nuevo') { vista = { tipo: 'forma', inicial: {} }; fallo = ''; return pintar(); }
  if (accion === 'editar') { vista = { tipo: 'forma', id: vista.id }; fallo = ''; return pintar(); }
  if (accion === 'actualizar') { if (esDireccion(u)) cargarPanelIA(); return cargarYPintar(true); }
  if (accion === 'validarTodas') {
    const lista = porValidarVisibles();
    if (!lista.length || !esDireccion(u)) return;
    if (!window.confirm('¿Validar las ' + lista.length + ' que se ven?\n\n' + lista.slice(0, 12).map(x => '• ' + nombreVehiculo(x) + ' ' + rangoDe(x)).join('\n') + (lista.length > 12 ? '\n• …y ' + (lista.length - 12) + ' más' : '') + '\n\nSolo valida si ya revisaste que los años son correctos. Desde ahora se sugieren al recibir piezas.')) return;
    return conCandado(b, async () => {
      let hechas = 0;
      for (const x of lista) { await cambiar(x.id, 'validar', null); hechas++; }
      avisar(hechas + (hechas === 1 ? ' vehículo validado' : ' vehículos validados'), 'success');
      pintar();
    });
  }
  if (accion === 'ejemplos') {
    return conCandado(b, async () => {
      for (const ej of EJEMPLOS.filter(x => !(memoria || []).some(y => y.id === x.id || norm(nombreVehiculo(y)) === norm(nombreVehiculo(x))))) {
        const { id, ...datos } = ej;
        await crear(id, entradaNueva(datos, u, Date.now(), false));
      }
      avisar('Ejemplos cargados sin validar. Revísalos y valida los correctos.', 'success');
      pintar();
    });
  }
  if (accion === 'guardar') {
    const val = n => { const i = $('#cat-f-' + n); return i ? (i.type === 'checkbox' ? i.checked : i.value) : ''; };
    const { datos, errores } = leerFormulario({ marca: val('marca'), modelo: val('modelo'), generacion: val('generacion'), anioDesde: val('anioDesde'), anioHasta: val('anioHasta'), alias: val('alias'), notas: val('notas') });
    fallo = errores[0] || (repetido(memoria, datos, vista.id) ? 'Ese vehículo con esos años ya está en el catálogo' : '');
    if (fallo) return pintarError();
    const id = vista.id, validado = val('validado') === true;
    return conCandado(b, async () => {
      if (!memoria) await cargarCatalogo();
      const r = id ? await cambiar(id, 'editar', datos) : await crear(vista.nuevoId || (vista.nuevoId = nuevoId()), entradaNueva(datos, u, Date.now(), validado));
      avisar(id ? 'Cambios guardados' : r.validado ? 'Vehículo validado y guardado' : 'Propuesta guardada, queda sin validar', 'success');
      vista = { tipo: 'ficha', id: r.id }; fallo = '';
      // Ya quedó guardado: cerrar no debe preguntar si se descarta (si ya la cerraron, no se reabre)
      if (v.classList.contains('open') && !v.classList.contains('m-cerrando')) window.openModal(v.id);
      pintar();
    });
  }
  const x = memoria && memoria.find(y => y.id === vista.id);
  if (!x) return;
  if (accion === 'validar' && !window.confirm('¿Confirmas que ' + nombreVehiculo(x) + ' va del ' + rangoDe(x) + '?\n\nDesde ahora se sugiere al recibir piezas.')) return;
  if (accion === 'desactivar' && !window.confirm('¿Desactivar ' + nombreVehiculo(x) + '? Deja de sugerirse; no se borra.')) return;
  conCandado(b, async () => { await cambiar(x.id, accion, null); fallo = ''; pintar(); });
}

export function abrirCatalogo({ proponer } = {}) {
  if (!v) crearVentana();
  turno++;
  fallo = ''; q = '';
  vista = proponer ? { tipo: 'forma', inicial: proponer } : { tipo: 'lista' };
  pintar();
  window.openModal(v.id);
  cargarYPintar(false);
  if (esDireccion(quien())) cargarPanelIA();
}

if (typeof window !== 'undefined') window.mayaCatalogo = { abrir: abrirCatalogo, cargar: cargarCatalogo };
