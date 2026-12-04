// El flujo de la pieza en pantalla: botón del siguiente paso, historial y las ventanitas de cada cambio.
// Cada cambio se hace en una transacción: se lee la pieza del servidor, se revisa que todavía se pueda y se escribe.
// Así dos personas (o dos órdenes) no apartan la misma pieza. Aquí nunca se escribe nada en Mercado Libre.
import { icono } from './iconos.js';
import { planear, pasosDe, destinosDe, porRevisar, leerLigaML, ligadaEn, bloqueoSalida, cuantasFotos, impresionesDe, tieneLiga, puedeValidar } from './oficina-inventario-flujo.js';
import { cargarCatalogo, sugerencias, rangoDe, nombreVehiculo } from './catalogo.js';

const URL_FIRESTORE = 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const P = () => window.mayaPiezas;
const productos = () => (window.data && window.data.productos) || [];
const porId = id => productos().find(p => p.id === id);
const avisar = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);
const ref = (col, id) => window.doc(window.db, col, id);
const nuevoId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');

export function quien() {
  const uid = (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || '';
  const u = ((window.data && window.data.usuarios) || []).find(x => x.uid === uid);
  const rol = window.currentRole || 'vendedor';
  const R = window.mayaRoles;
  return {
    uid, rol,
    nombre: (u && u.nombre) || (window.miPerfil && window.miPerfil.nombre) || (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '',
    edita: R ? R.puedeModulo(rol, 'inventario') || R.puedeModulo(rol, 'recibir') : ['admin', 'almacen', 'facturacion'].includes(rol)
  };
}

export function mensajeDe(e) {
  const todo = String((e && e.code) || '') + ' ' + String((e && e.message) || e);
  if (e && e.esNegocio) return e.message;
  if (/permission|insufficient/i.test(todo)) return 'Firebase no dio permiso para guardar. Avisa a Dirección (docs/PERMISOS_FIREBASE.md).';
  if (/unavailable|offline|network|failed to fetch|deadline/i.test(todo)) return 'No hay conexión. Revisa el internet e inténtalo otra vez.';
  if (/resource-exhausted|quota/i.test(todo)) return 'La base de datos llegó a su límite de uso. Intenta más tarde.';
  if (/aborted|failed-precondition/i.test(todo)) return 'Alguien más estaba cambiando la pieza. Inténtalo otra vez.';
  return 'No se pudo guardar: ' + ((e && e.message) || e);
}

async function enTransaccion(fn) {
  if (navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'unavailable' });
  const fs = await import(URL_FIRESTORE);
  return fs.runTransaction(window.db, fn);
}
const marca = u => ({ updatedAt: window.serverTimestamp(), updatedBy: u.uid });

// Aplica un paso a una pieza. Regresa lo que se hizo; lanza el motivo si ya no se puede.
export async function ejecutar(id, accion, datos) {
  const u = quien();
  return enTransaccion(async t => {
    const snap = await t.get(ref('productos', id));
    if (!snap.exists()) throw Object.assign(new Error('Esa pieza ya no existe'), { esNegocio: true });
    const p = Object.assign({}, snap.data(), { id });
    const r = planear(accion, p, datos, u, P(), Date.now());
    t.update(ref('productos', id), Object.assign({}, r.cambios, marca(u)));
    if (r.movimiento) t.set(ref('movimientos', nuevoId()), Object.assign({ createdAt: window.serverTimestamp() }, r.movimiento));
    return Object.assign(r, { pieza: Object.assign(p, r.cambios) });
  });
}

// Anota que se imprimieron (o reimprimieron) etiquetas: cuenta, fecha y renglón en el historial de cada pieza
export async function registrarImpresion(ids, motivo) {
  const u = quien();
  for (let i = 0; i < ids.length; i += 20) {
    const grupo = ids.slice(i, i + 20);
    await enTransaccion(async t => {
      const leidas = [];
      for (const id of grupo) leidas.push([id, await t.get(ref('productos', id))]);
      const ahora = Date.now();
      leidas.forEach(([id, snap]) => {
        if (!snap.exists()) return;
        const r = planear('impresa', Object.assign({}, snap.data(), { id }), { motivo }, u, P(), ahora);
        t.update(ref('productos', id), Object.assign({}, r.cambios, marca(u)));
      });
    });
  }
}

// ── Lo que se ve en la ficha ──
const fechaHora = ms => (ms ? new Date(ms).toLocaleString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const quienY = (por, ms) => [fechaHora(ms), por].filter(Boolean).join(' · ');

export function htmlFlujo(p, editar) {
  const R = P();
  const paso = pasosDe(p, quien().rol, R);
  const e = paso.etapa;
  const aparte = e === 'incidencia' || e === 'devuelta';
  const n = R.ETAPAS.findIndex(x => x.clave === e);
  const camino = '<ol class="oi-camino" aria-label="Avance de la pieza">' + R.ETAPAS.map((x, i) =>
    '<li class="' + (aparte ? '' : i < n ? 'hecho' : i === n ? 'aqui' : '') + '"' + (i === n && !aparte ? ' aria-current="step"' : '') + '><i></i><span>' + x.nombre + '</span></li>').join('') + '</ol>';
  const aviso = porRevisar(p, e)
    ? '<div class="oi-aviso mal">' + icono('triangle-alert', 20) + '<div><b>' + (aparte ? R.nombreEtapa(e) : 'Por revisar') + '</b><span>' + esc((p.incidencia && p.incidencia.motivo) || 'Sin motivo anotado') + '</span><small>' + esc(p.incidencia ? quienY(p.incidencia.por, p.incidencia.fecha) : '') + '</small></div></div>'
    : p.reserva && e === 'reservada'
      ? '<div class="oi-aviso">' + icono('lock', 20) + '<div><b>Reservada ' + (p.reserva.origen === 'ml' ? 'por Mercado Libre' : '') + '</b><span>' + esc(p.reserva.orden || p.reserva.ventaId || 'Sin número de orden') + '</span><small>' + esc(quienY(p.reserva.por, p.reserva.fecha)) + '</small></div></div>'
      : '';
  const dato = (nombre, valor) => (valor ? '<div><dt>' + nombre + '</dt><dd>' + valor + '</dd></div>' : '');
  const liga = tieneLiga(p) ? esc(p.ml.itemId) + (p.ml.variacionId ? ' · variación ' + esc(p.ml.variacionId) : '') +
    (/^https:\/\/([a-z0-9-]+\.)*mercadolibre\.com(\.mx)?\//i.test(p.ml.permalink || '') ? ' · <a href="' + esc(p.ml.permalink) + '" target="_blank" rel="noopener noreferrer">Abrir</a>' : '') : '';
  const datos = dato('Etiqueta', p.etiquetaConfirmadaEn ? 'Pegada y confirmada · ' + esc(quienY(p.etiquetaConfirmadaPor, p.etiquetaConfirmadaEn))
      : (p.etiquetaPendiente ? 'Pendiente de imprimir' : 'Impresa, sin confirmar que está pegada') + (impresionesDe(p) > 1 ? ' · ' + impresionesDe(p) + ' impresiones' : '')) +
    dato('Fotos finales', p.fotosFinalesEn ? esc(quienY(p.fotosFinalesPor, p.fotosFinalesEn)) + (p.evidenciaSku ? ' · se ve el SKU' : '') : '') +
    dato('Validada', p.validadaEn ? esc(quienY(p.validadaPor, p.validadaEn)) : '') +
    dato('Mercado Libre', liga) +
    dato('Salida', p.salidaEn ? esc(quienY(p.salidaPor, p.salidaEn)) : '');
  const boton = ([accion, nombre], clase) => '<button type="button" class="btn ' + clase + '" data-f="paso" data-paso="' + accion + '">' + esc(nombre) + '</button>';
  const historial = (Array.isArray(p.historial) ? p.historial : []).slice().reverse();
  return camino + aviso +
    (editar && paso.sigue ? boton(paso.sigue, 'btn-primary oi-sigue') : '') +
    (paso.espera ? '<p class="oi-espera">' + esc(paso.espera) + '</p>' : '') +
    (editar && paso.otras.length ? '<div class="oi-otras">' + paso.otras.map(o => boton(o, 'btn-secondary btn-sm')).join('') + '</div>' : '') +
    '<dl class="oi-datos">' + datos + '</dl>' +
    '<details class="oi-historial"><summary>Historial de la pieza (' + historial.length + ')</summary>' +
    (historial.length ? '<ul>' + historial.map(h => '<li><b>' + esc(R.nombreEtapa(h.etapa)) + '</b>' + (h.nota ? '<span>' + esc(h.nota) + '</span>' : '') + '<small>' + esc(quienY(h.por, h.fecha)) + (h.origen && h.origen !== 'app' ? ' · ' + esc(h.origen) : '') + '</small></li>').join('') + '</ul>'
      : '<p class="oi-espera">Todavía no tiene movimientos de avance anotados.</p>') + '</details>';
}

// ── Ventanita de cada paso ──
let vent = null, turno = 0;
function ventana() {
  if (vent) return vent;
  vent = document.createElement('div');
  vent.className = 'modal-overlay oi-paso';
  vent.id = 'oi-m-paso';
  vent.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="oi-paso-t" style="max-width:520px">' +
    '<div class="modal-head"><h3 id="oi-paso-t"></h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>' +
    '<form class="modal-body" novalidate></form><div class="modal-footer"></div></div>';
  document.body.appendChild(vent);
  vent.addEventListener('click', e => { if (e.target === vent || e.target.closest('.modal-close, [data-cerrar]')) window.closeModal(vent.id); });
  return vent;
}

const campo = (id, nombre, extra) => '<label class="oi-campo">' + nombre + '<input type="text" id="' + id + '" autocomplete="off" ' + (extra || '') + '></label>';
const area = (id, nombre, ejemplo) => '<label class="oi-campo">' + nombre + '<textarea id="' + id + '" rows="2" maxlength="300" placeholder="' + esc(ejemplo || '') + '"></textarea></label>';
const casilla = (id, nombre) => '<label class="oi-casilla"><input type="checkbox" id="' + id + '"><span>' + nombre + '</span></label>';
const ficha = p => '<p class="oi-cual"><b>' + esc(p.sku) + '</b><span>' + esc(p.descripcion || '') + '</span></p>';
const autosDe = p => (Array.isArray(p.aplicaciones) ? p.aplicaciones : []).map((a, i) => [a.marca, a.modelo, i ? '' : p.generacion, rangoDe(a)].filter(Boolean).join(' ')).filter(Boolean);
// El gestor no toca Mercado Libre: si la pieza deja de estar a la venta, la publicación se pausa a mano
const avisoML = p => (tieneLiga(p) ? '<p class="oi-espera">Está ligada a <b>' + esc(p.ml.itemId) + '</b>: revisa o pausa la publicación a mano en Mercado Libre. El gestor no la cambia.</p>' : '');

const FORMAS = {
  fotos: p => ({
    titulo: 'Fotos finales',
    cuerpo: '<p>La pieza tiene <b>' + cuantasFotos(p) + '</b> ' + (cuantasFotos(p) === 1 ? 'foto' : 'fotos') + '.</p>' +
      '<button type="button" class="btn btn-secondary" data-ir-fotos>' + icono('camera', 18) + '<span>Agregar o cambiar fotos</span></button>' +
      casilla('oi-evidencia', 'Una de las fotos muestra la <b>etiqueta con el SKU</b> en la pieza'),
    ok: 'Fotos listas',
    leer: v => ({ evidencia: v('oi-evidencia') })
  }),
  validar: p => ({
    titulo: 'Validar compatibilidad',
    cuerpo: '<p>Según la pieza, le queda a:</p>' + (autosDe(p).length ? '<ul class="oi-autos">' + autosDe(p).map(a => '<li>' + esc(a) + '</li>').join('') + '</ul>' : '<p class="oi-espera">No tiene autos anotados.</p>') +
      '<div class="oi-del-catalogo" aria-live="polite"></div>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-ir-editar>Corregir autos o años</button>' +
      casilla('oi-confirmo', 'Revisé la pieza y <b>sí le queda</b> a esos autos y años') + area('oi-nota', 'Nota (opcional)'),
    ok: 'Validar',
    leer: v => ({ confirmo: v('oi-confirmo'), nota: v('oi-nota') }),
    despues: async (cuerpo, vivo) => {
      const lista = await cargarCatalogo().catch(() => null);
      const caja = cuerpo.querySelector('.oi-del-catalogo');
      if (!vivo() || !caja || !lista) return;
      const lineas = (p.aplicaciones || []).flatMap(a => sugerencias(lista, a.marca, [a.modelo, p.generacion].filter(Boolean).join(' '), P()).validas);
      caja.innerHTML = lineas.length
        ? '<p class="oi-espera">Catálogo validado: ' + lineas.map(x => esc(nombreVehiculo(x) + ' ' + rangoDe(x))).join('; ') + '</p>'
        : '<p class="oi-espera">El catálogo todavía no tiene un dato validado para este auto. Revisa bien o pregunta.</p>';
    }
  }),
  publicar: p => formaLiga(p, 'Ligar publicación', 'Publica a mano en Mercado Libre usando el SKU ' + p.sku + ' y pega aquí la liga o el número.'),
  ligar: p => formaLiga(p, 'Ligar publicación', tieneLiga(p) ? 'Ahora está ligada a ' + p.ml.itemId + '.' : 'Pega la liga o el número de la publicación de esta pieza.'),
  reservar: p => ({
    titulo: 'Reservar pieza',
    cuerpo: '<p>Queda apartada: nadie más la puede vender. La existencia no cambia hasta que confirmes la salida.</p>' + avisoML(p) + campo('oi-orden', 'Número de orden o para quién', 'maxlength="120" placeholder="Ej. orden 2000012345 o Taller López"'),
    ok: 'Reservar',
    leer: v => ({ orden: v('oi-orden') })
  }),
  cancelar_reserva: () => ({
    titulo: 'Cancelar la reserva',
    cuerpo: '<p>La pieza <b>no regresa sola</b> a la venta: queda como incidencia hasta que Dirección la revise.</p>' + area('oi-motivo', '¿Por qué se cancela?', 'Ej. el comprador canceló'),
    ok: 'Cancelar la reserva', peligro: true,
    leer: v => ({ motivo: v('oi-motivo') })
  }),
  salida: p => ({
    titulo: 'Confirmar salida física',
    cuerpo: '<p>Confirma solo si la pieza <b>ya va saliendo</b> de la bodega. La existencia queda en 0.</p>' + (p.reserva && p.reserva.origen === 'ml' ? '' : avisoML(p)) +
      (p.reserva && p.reserva.orden ? '<p class="oi-espera">Reserva: ' + esc(p.reserva.orden) + '</p>' : '') +
      (P().etapaDe(p) === 'reservada' ? area('oi-nota', 'Nota (opcional)', 'Ej. guía o quién recogió') : '<div class="oi-aviso">' + icono('triangle-alert', 20) + '<div><b>No está reservada</b><span>Escribe a quién o por qué sale.</span></div></div>' + area('oi-nota', '¿A quién o por qué sale?')),
    ok: 'Sí, ya salió',
    leer: v => ({ confirmo: true, nota: v('oi-nota') })
  }),
  incidencia: p => ({
    titulo: 'Reportar incidencia',
    cuerpo: '<p>Mientras no la revise Dirección, la pieza no se puede vender.</p>' + avisoML(p) + area('oi-motivo', '¿Qué pasó?', 'Ej. no aparece, se golpeó, la etiqueta no coincide'),
    ok: 'Reportar', peligro: true,
    leer: v => ({ motivo: v('oi-motivo') })
  }),
  devolucion: () => ({
    titulo: 'Registrar devolución',
    cuerpo: '<p>La pieza <b>no regresa sola</b> a la venta: Dirección la revisa primero.</p>' + area('oi-motivo', '¿Por qué la devolvieron?'),
    ok: 'Registrar devolución',
    leer: v => ({ motivo: v('oi-motivo') })
  }),
  revisar: p => formaDestino(p, 'Revisar y decidir', '¿Qué revisaste?'),
  corregir: p => formaDestino(p, 'Corregir etapa', '¿Por qué se corrige?')
};
function formaLiga(p, titulo, explica) {
  return {
    titulo,
    cuerpo: '<p>' + esc(explica) + '</p>' + campo('oi-liga', 'Liga o ID de la publicación', 'inputmode="url" placeholder="MLM1234567890"') +
      '<p class="oi-leida" aria-live="polite"></p>' + campo('oi-variacion', 'Variación (solo si tiene)', 'inputmode="numeric" maxlength="20"') +
      '<p class="oi-espera">El gestor no cambia nada en Mercado Libre: solo guarda cuál publicación es.</p>',
    ok: 'Guardar liga',
    leer: v => ({ liga: v('oi-liga'), variacion: v('oi-variacion') }),
    revisar: datos => {
      const ml = leerLigaML(datos.liga);
      if (ml.error) return ml.error;
      const otra = ligadaEn(productos(), p.id, { itemId: ml.itemId, variacionId: datos.variacion || ml.variacionId });
      return otra ? 'Esa publicación ya está ligada a ' + (otra.sku || otra.codigo) + '. Cada pieza lleva la suya (o su propia variación).' : '';
    },
    despues: cuerpo => {
      const i = cuerpo.querySelector('#oi-liga'), l = cuerpo.querySelector('.oi-leida');
      i.addEventListener('input', () => { const ml = leerLigaML(i.value); l.textContent = !i.value.trim() ? '' : ml.error || 'Publicación ' + ml.itemId + (ml.variacionId ? ' · variación ' + ml.variacionId : ''); l.classList.toggle('mal', !!ml.error && !!i.value.trim()); });
    }
  };
}
function formaDestino(p, titulo, pregunta) {
  const destinos = destinosDe(p, P());
  const explica = { salida: ' (ya no está en bodega)', publicada: ' (vuelve a la venta)', reservada: ' (sigue apartada)', validada: ' (vuelve a la venta)' };
  return {
    titulo,
    cuerpo: (p.incidencia && p.incidencia.motivo ? '<div class="oi-aviso mal">' + icono('triangle-alert', 20) + '<div><b>Lo reportado</b><span>' + esc(p.incidencia.motivo) + '</span></div></div>' : '') +
      '<label class="oi-campo">¿A qué etapa pasa?<select id="oi-destino"><option value="">Elige…</option>' + destinos.map(d => '<option value="' + d + '">' + esc(P().nombreEtapa(d) + (explica[d] || '')) + '</option>').join('') + '</select></label>' +
      area('oi-motivo', pregunta),
    ok: 'Guardar',
    leer: v => ({ destino: v('oi-destino'), motivo: v('oi-motivo') })
  };
}

// Abre la ventanita del paso. alTerminar() se llama cuando ya quedó guardado.
export function abrirPaso(id, accion, { alTerminar, origen } = {}) {
  const p = porId(id);
  if (!p) return avisar('Esa pieza ya no está en la lista', 'error');
  // Un toque y listo: pegar la etiqueta no necesita ventana
  if (accion === 'etiquetar') return directo(id, accion, { origen }, alTerminar);
  if (accion === 'salida') { const b = bloqueoSalida(p, P()); if (b) return avisar(b, 'error'); }
  if (accion === 'validar' && !puedeValidar(quien().rol)) return avisar('Solo Dirección o Facturación pueden validar', 'error');
  const f = FORMAS[accion](p);
  const v = ventana(), mio = ++turno;
  const cuerpo = v.querySelector('.modal-body'), pie = v.querySelector('.modal-footer');
  v.querySelector('h3').textContent = f.titulo;
  cuerpo.innerHTML = ficha(p) + f.cuerpo + '<p class="oi-error" role="alert" hidden></p>';
  pie.innerHTML = '<button type="button" class="btn btn-secondary" data-cerrar>' + (accion === 'cancelar_reserva' ? 'No, dejarla' : 'Cancelar') + '</button><button type="button" class="btn ' + (f.peligro ? 'btn-danger' : 'btn-primary') + '" data-ok>' + esc(f.ok) + '</button>';
  const error = cuerpo.querySelector('.oi-error'), ok = pie.querySelector('[data-ok]');
  const vivo = () => mio === turno && v.classList.contains('open');
  const decir = m => { error.hidden = !m; error.textContent = m || ''; };
  const valor = x => { const el = cuerpo.querySelector('#' + x); return !el ? '' : el.type === 'checkbox' ? el.checked : el.value.trim(); };
  async function guardar() {
    if (ok.disabled) return;
    const datos = Object.assign(f.leer(valor), { origen: origen || 'app' });
    const antes = f.revisar ? f.revisar(datos) : '';
    if (antes) return decir(antes);
    // Se revisa con lo que ya hay en pantalla para contestar al instante; la transacción vuelve a revisar con lo del servidor
    try { planear(accion, porId(id) || p, datos, quien(), P(), Date.now()); } catch (e) { return decir(mensajeDe(e)); }
    ok.disabled = true;
    ok.textContent = 'Guardando…';
    decir('');
    try {
      const r = await ejecutar(id, accion, datos);
      if (vivo()) window.closeModal(v.id);
      avisar(p.sku + ': ' + (r.etapa !== r.de ? P().nombreEtapa(r.etapa) : 'guardado'), 'success');
      if (alTerminar) alTerminar(r);
    } catch (e) {
      console.warn('Paso:', e);
      if (vivo()) decir(mensajeDe(e)); else avisar(mensajeDe(e), 'error');
    } finally {
      if (mio === turno) { ok.disabled = !!ok.closest('.m-cerrando'); ok.textContent = f.ok; }
    }
  }
  ok.onclick = guardar;
  cuerpo.onsubmit = e => { e.preventDefault(); guardar(); };
  cuerpo.onkeydown = e => { if (e.key === 'Enter' && e.target.matches('input[type=text]')) { e.preventDefault(); guardar(); } };
  cuerpo.onclick = e => {
    const fotos = e.target.closest('[data-ir-fotos], [data-ir-editar]');
    if (!fotos) return;
    window.closeModal(v.id);
    window.closeModal('inv-m-ficha');
    setTimeout(() => window.mayaInventario && window.mayaInventario.editar(id), 260);
  };
  window.openModal(v.id);
  if (f.despues) f.despues(cuerpo, vivo);
}

const enCurso = new Set();
export async function directo(id, accion, datos, alTerminar) {
  if (enCurso.has(id)) return;
  enCurso.add(id);
  try {
    const r = await ejecutar(id, accion, datos || {});
    avisar(r.pieza.sku + ': ' + (accion === 'etiquetar' ? 'etiqueta confirmada' : P().nombreEtapa(r.etapa)), 'success');
    if (alTerminar) alTerminar(r);
  } catch (e) {
    console.warn('Paso:', e);
    avisar(mensajeDe(e), 'error');
  } finally { enCurso.delete(id); }
}
