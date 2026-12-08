// Oficina de inventario: entradas del día, pendientes de cada paso, alertas y buscador de piezas.
// Se pinta con lo que la app ya tiene cargado (window.data.productos); no abre escuchas ni lee colecciones.
import { icono } from './iconos.js';
import { piezasDe, totales, entradas, CUBOS, alertas, filtrar, dia, textoDia } from './oficina-inventario-datos.js';
import { abrirEscaneo } from './escaneo.js';
import { abrirCatalogo } from './catalogo.js';

const POR_PAGINA = 30;
const MODULO = 'oficina-inventario';
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const rol = () => window.currentRole || 'vendedor';
const puede = () => (window.mayaRoles ? window.mayaRoles.puedeModulo(rol(), MODULO) || window.mayaRoles.puedeModulo(rol(), 'recibir') : ['admin', 'almacen', 'facturacion'].includes(rol()));
const productos = () => (window.data && window.data.productos) || [];

const filtro = { desde: '', hasta: '', sku: '', modelo: '', estado: '' };
let elDia = '', limite = POR_PAGINA, limiteDia = POR_PAGINA, P = null, mod = null, caja = null;
const $ = s => caja.querySelector(s);
const hoy = () => textoDia(Date.now());
const diaVisto = () => elDia || hoy();

const fechaCorta = ms => (ms ? new Date(ms).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const fila = p => {
  const e = P.etapaDe(p);
  return '<li><button type="button" class="oi-fila" data-oi="ficha" data-id="' + esc(p.id) + '"><span class="rec-estado e-' + esc(p.estadoPieza || '') + '">' + esc(p.estadoPieza || '?') + '</span>' +
    '<span class="oi-fila-texto"><b>' + esc(p.sku) + '</b><span>' + esc(p.descripcion || '') + '</span><small><i class="oi-chip c-' + e + '">' + esc(P.nombreEtapa(e)) + '</i>' +
    (p.etiquetaPendiente && !p.archivado ? '<i class="oi-chip">Etiqueta sin imprimir</i>' : '') + esc([fechaCorta(p.recibidoEn), p.ubicacion].filter(Boolean).join(' · ')) + '</small></span></button></li>';
};
const lista = (piezas, tope, que) => '<ul class="oi-lista">' + piezas.slice(0, tope).map(fila).join('') + '</ul>' +
  (piezas.length > tope ? '<button type="button" class="btn btn-secondary" data-oi="' + que + '">Mostrar más (' + (piezas.length - tope) + ')</button>' : '');

function armar() {
  caja.innerHTML = '<div class="oi-botones">' +
    '<button type="button" class="btn btn-primary" data-oi="escanear">' + icono('search', 18) + '<span>Escanear</span></button>' +
    '<button type="button" class="btn btn-secondary" data-oi="recibir">' + icono('camera', 18) + '<span>Recibir pieza</span></button>' +
    '<button type="button" class="btn btn-secondary" data-oi="catalogo">' + icono('list-checks', 18) + '<span>Catálogo de vehículos</span></button></div>' +
    '<section class="oi-totales" aria-label="Entradas"></section>' +
    '<section class="oi-seccion oi-dia"><div class="oi-cab"><h3>Entradas del día</h3><input type="date" id="oi-dia" aria-label="Día de las entradas"></div><div class="oi-dia-cuerpo"></div></section>' +
    '<section class="oi-seccion"><h3>En qué va cada pieza</h3><div class="oi-cubos"></div></section>' +
    '<section class="oi-seccion oi-alertas"><h3>Alertas</h3><div class="oi-alertas-cuerpo"></div></section>' +
    '<section class="oi-seccion oi-buscar"><h3>Buscar piezas</h3><div class="oi-filtros">' +
    '<label>SKU<input type="search" data-filtro="sku" placeholder="MAY-00000487 o 487" autocomplete="off"></label>' +
    '<label>Modelo<input type="search" data-filtro="modelo" placeholder="Versa, Aveo…" autocomplete="off"></label>' +
    '<label>Recibida desde<input type="date" data-filtro="desde"></label><label>hasta<input type="date" data-filtro="hasta"></label>' +
    '<label class="oi-ancho">Estado<select data-filtro="estado"><option value="">Todos</option><optgroup label="Etapa">' +
    P.ETAPAS.concat(P.APARTE).map(e => '<option value="' + e.clave + '">' + esc(e.nombre) + '</option>').join('') + '</optgroup><optgroup label="Grupos">' +
    CUBOS.map(c => '<option value="cubo:' + c.id + '">' + esc(c.nombre) + '</option>').join('') + '</optgroup><optgroup label="Alertas" class="oi-op-alertas"></optgroup></select></label>' +
    '<button type="button" class="btn btn-secondary btn-sm" data-oi="limpiar">Quitar filtros</button></div><div class="oi-resultados" aria-live="polite"></div></section>';
}

function pintar() {
  if (!caja || !P) return;
  if (!puede()) { caja.innerHTML = ''; return; }
  if (!caja.firstChild) armar();
  if (window.mayaCarga && window.mayaCarga.pendiente('productos')) {
    // Todavía no llega el inventario: esqueletos, no ceros ni "no hay entradas" que serían falsos
    const C = window.mayaCarga;
    const tot = $('.oi-totales'); if (tot && !tot.querySelector('.mk-sk')) tot.innerHTML = '<span class="mk-sk mk-caja" aria-hidden="true"></span>'.repeat(3) + '<span class="mk-sr">Cargando…</span>';
    [['.oi-dia-cuerpo', 'lista', 3], ['.oi-cubos', 'lista', 2], ['.oi-alertas-cuerpo', 'texto', 1], ['.oi-resultados', 'lista', 2]].forEach(([q, t, n]) => { const el = $(q); if (el && !el.querySelector('.mk-sk')) C.poner(el, t, n); });
    return;
  }
  const ahora = Date.now();
  const todas = piezasDe(productos());
  const t = totales(todas, ahora);
  const dato = (n, texto, que) => '<button type="button" class="oi-total" data-oi="total" data-que="' + que + '"><b>' + n + '</b><span>' + texto + '</span></button>';
  $('.oi-totales').innerHTML = dato(t.dia, 'Entradas hoy', 'dia') + dato(t.semana, 'Esta semana', 'semana') + dato(t.mes, 'Este mes', 'mes');

  // Entradas del día
  const campo = $('#oi-dia');
  if (document.activeElement !== campo) campo.value = diaVisto();
  const delDia = entradas(todas, dia(diaVisto()), dia(diaVisto(), 1));
  const pendDia = delDia.filter(p => p.etiquetaPendiente === true);
  const pendTodas = todas.filter(p => !p.archivado && p.etiquetaPendiente === true && Number(p.stock) > 0);
  const esHoy = diaVisto() === hoy();
  $('.oi-dia-cuerpo').innerHTML = '<p class="oi-cuenta">' + delDia.length + (delDia.length === 1 ? ' pieza recibida' : ' piezas recibidas') + (esHoy ? ' hoy' : ' ese día') + '</p><div class="oi-botones">' +
    (pendDia.length ? '<button type="button" class="btn btn-primary" data-oi="imprimir-dia">' + icono('printer', 18) + '<span>Imprimir las ' + pendDia.length + ' etiquetas pendientes ' + (esHoy ? 'de hoy' : 'del día') + '</span></button>' : '') +
    (pendTodas.length > pendDia.length ? '<button type="button" class="btn btn-secondary" data-oi="imprimir-todas">' + icono('printer', 18) + '<span>Imprimir todas las pendientes (' + pendTodas.length + ')</span></button>' : '') +
    '</div>' + (delDia.length ? (!pendDia.length ? '<p class="oi-espera">Las de este día ya tienen su etiqueta impresa.</p>' : '') + lista(delDia, limiteDia, 'mas-dia') : '<p class="oi-espera">No hay entradas ' + (esHoy ? 'hoy todavía.' : 'ese día.') + '</p>');

  // Grupos
  $('.oi-cubos').innerHTML = CUBOS.map(c => {
    const n = todas.filter(p => c.pasa(p, P.etapaDe(p))).length;
    return '<button type="button" class="oi-cubo' + (c.pendiente && n ? ' pendiente' : '') + (c.id === 'incidencias' && n ? ' mal' : '') + '" data-oi="cubo" data-cubo="' + c.id + '" aria-pressed="' + (filtro.estado === 'cubo:' + c.id) + '"><b>' + n + '</b><span>' + c.nombre + '</span></button>';
  }).join('');

  const avisos = alertas(todas, P, ahora);
  $('.oi-alertas-cuerpo').innerHTML = avisos.length
    ? avisos.map(a => '<button type="button" class="oi-alerta" data-oi="alerta" data-alerta="' + a.id + '">' + icono('triangle-alert', 18) + '<span>' + a.nombre + '</span><b>' + a.piezas.length + '</b></button>').join('')
    : '<p class="oi-espera">Sin alertas.</p>';
  const grupo = $('.oi-op-alertas'), sel = $('[data-filtro="estado"]');
  const opciones = avisos.map(a => '<option value="alerta:' + a.id + '">' + esc(a.nombre) + '</option>').join('');
  if (grupo.dataset.html !== opciones) { grupo.innerHTML = opciones; grupo.dataset.html = opciones; }
  sel.value = filtro.estado;
  if (sel.value !== filtro.estado) { filtro.estado = ''; sel.value = ''; } // esa alerta ya se resolvió
  pintarResultados(todas);
}

function pintarResultados(todas) {
  const hay = Object.values(filtro).some(Boolean);
  const caj = $('.oi-resultados');
  if (!hay) { caj.innerHTML = '<p class="oi-espera">Toca un grupo o una alerta, o escribe arriba.</p>'; return; }
  const r = filtrar(todas || piezasDe(productos()), filtro, P, Date.now());
  caj.innerHTML = '<p class="oi-cuenta">' + r.length + (r.length === 1 ? ' pieza' : ' piezas') + '</p>' + lista(r, limite, 'mas');
}

function ponerFiltro(cambios, bajar) {
  Object.assign(filtro, { desde: '', hasta: '', sku: '', modelo: '', estado: '' }, cambios);
  limite = POR_PAGINA;
  caja.querySelectorAll('.oi-filtros [data-filtro]').forEach(i => { i.value = filtro[i.dataset.filtro]; });
  pintar();
  if (bajar) $('.oi-buscar').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function imprimir(soloDia) {
  const todas = piezasDe(productos()).filter(p => !p.archivado && p.etiquetaPendiente === true);
  const cuales = soloDia ? entradas(todas, dia(diaVisto()), dia(diaVisto(), 1)) : todas.filter(p => Number(p.stock) > 0);
  if (!window.mayaRecibir) return window.toast('Todavía no carga la impresión de etiquetas. Intenta otra vez.', 'info');
  window.mayaRecibir.imprimir(cuales.slice().reverse().map(p => p.id)); // en el orden en que llegaron
}

function alTocar(e) {
  const b = e.target.closest('[data-oi]');
  if (!b) return;
  const d = b.dataset;
  switch (d.oi) {
    case 'escanear': return abrirEscaneo('ver');
    case 'recibir': return window.showModule('recibir');
    case 'catalogo': return abrirCatalogo();
    case 'ficha': return window.mayaInventario && window.mayaInventario.abrir(d.id);
    case 'imprimir-dia': return imprimir(true);
    case 'imprimir-todas': return imprimir(false);
    case 'mas': limite += POR_PAGINA; return pintarResultados();
    case 'mas-dia': limiteDia += POR_PAGINA; return pintar();
    case 'limpiar': return ponerFiltro({});
    case 'cubo': return ponerFiltro(filtro.estado === 'cubo:' + d.cubo ? {} : { estado: 'cubo:' + d.cubo }, filtro.estado !== 'cubo:' + d.cubo);
    case 'alerta': return ponerFiltro({ estado: 'alerta:' + d.alerta }, true);
    case 'total': {
      const ahora = new Date();
      const desde = new Date(ahora);
      if (d.que === 'semana') desde.setDate(desde.getDate() - ((desde.getDay() + 6) % 7));
      if (d.que === 'mes') desde.setDate(1);
      return ponerFiltro({ desde: textoDia(desde.getTime()), hasta: textoDia(ahora.getTime()) }, true);
    }
  }
}

let pendiente = 0;
document.addEventListener('maya:carga', () => setTimeout(() => { if (mod && mod.classList.contains('active')) pintar(); }, 80));
function programar() {
  clearTimeout(pendiente);
  pendiente = setTimeout(() => { if (mod.classList.contains('active')) pintar(); }, 80);
}

async function iniciar() {
  const listo = () => window.mayaPiezas && window.data && window.showModule && document.getElementById('mod-' + MODULO);
  for (let i = 0; i < 200 && !listo(); i++) await new Promise(r => setTimeout(r, 50));
  if (!listo()) return console.warn('Oficina de inventario: falta su lugar en la página (mod-' + MODULO + ')');
  P = window.mayaPiezas;
  mod = document.getElementById('mod-' + MODULO);
  caja = document.createElement('div');
  caja.className = 'oi';
  mod.appendChild(caja);
  caja.addEventListener('click', alTocar);
  caja.addEventListener('input', e => {
    if (e.target.id === 'oi-dia') { elDia = e.target.value === hoy() ? '' : e.target.value; limiteDia = POR_PAGINA; return pintar(); }
    const k = e.target.dataset.filtro;
    if (!k) return;
    filtro[k] = e.target.value;
    limite = POR_PAGINA;
    if (k === 'estado') pintar(); else pintarResultados();
  });
  document.addEventListener('maya:productos', programar);
  new MutationObserver(() => { if (mod.classList.contains('active')) pintar(); }).observe(mod, { attributes: true, attributeFilter: ['class'] });
  window.mayaOficinaInventario = { abrir: () => window.showModule(MODULO), filtrar: ponerFiltro };
  if (mod.classList.contains('active')) pintar();
}

iniciar();
