// Órdenes de Mercado Libre → piezas del almacén. De Mercado Libre solo se LEE: una orden pagada reserva la pieza que
// tenga su SKU (SKU del vendedor) o la publicación ligada. Una orden no es salida física: la salida se confirma al escanear.
// La misma orden nunca reserva dos veces; una cancelación o reembolso nunca libera sola: queda como incidencia.
const { fb } = require('./firebase');
const datos = require('./datos');
const piezas = require('../public/diseno/piezas.js');
const { conHistorial } = require('./almacen');

// Candado por orden y paso (colección cerrada al navegador). No lleva "ts": la limpieza de recepciones no lo borra
const CANDADOS = 'pepito_recepciones';
const ATORADO_MS = 90 * 1000;
const POR = 'Mercado Libre';

// Qué hay que hacer con una orden: reservar ('pagada'), revisar un reembolso, revisar una cancelación, o nada
function pasosDe(o) {
  if (!o || (o.tags || []).includes('test_order')) return [];
  const pagos = (o.payments || []).map(p => String((p && p.status) || ''));
  const devueltos = pagos.filter(s => s === 'refunded' || s === 'charged_back').length;
  if (o.status === 'cancelled' || o.status === 'invalid' || (devueltos && devueltos === pagos.length)) return ['cancelada'];
  if (o.status !== 'paid' && o.status !== 'partially_refunded') return [];
  return devueltos || o.status === 'partially_refunded' ? ['pagada', 'reembolso'] : ['pagada'];
}

// La pieza (o piezas) de un renglón de la orden. Sin SKU reconocible ni publicación ligada: ninguna.
// Por publicación no cuenta una pieza recibida después de la orden: una orden vieja no aparta la reposición
async function identificar(renglon, fechaOrden) {
  const it = (renglon && renglon.item) || {};
  const sku = String(it.seller_sku || it.seller_custom_field || '').trim().toUpperCase();
  if (piezas.SKU_VALIDO.test(sku)) {
    const porSku = await fb().buscarIgual('productos', 'sku', sku);
    if (porSku.length) return porSku;
  }
  if (!it.id) return [];
  const hasta = Date.parse(fechaOrden) || 0;
  const ligadas = (await fb().buscarIgual('productos', 'ml.itemId', String(it.id).toUpperCase())).filter(p => !hasta || !(Number(p.recibidoEn) > hasta));
  const variacion = it.variation_id ? String(it.variation_id) : '';
  if (!variacion) return ligadas.filter(p => p.sku);
  const exactas = ligadas.filter(p => p.sku && String(p.ml.variacionId || '') === variacion);
  // Si las ligas distinguen variaciones y ninguna es esta, no se adivina
  return exactas.length ? exactas : ligadas.some(p => p.ml.variacionId) ? [] : ligadas.filter(p => p.sku);
}

// La reserva hecha a mano puede decir "orden 2000012345678": un número largo de orden o de paquete escrito completo cuenta
const nombra = (texto, id) => !!id && (texto === id || (id.length >= 10 && new RegExp('(^|\\D)' + id + '(\\D|$)').test(texto)));
const reservadaPor = (p, ids) => !!p.reserva && ids.some(id => nombra(String(p.reserva.orden || ''), id));
const yaLaTiene = (p, ids) => reservadaPor(p, ids) || (p.mlOrdenes || []).includes(ids[0]);
const idsDe = o => [String(o.id)].concat(o.pack_id && /^\d+$/.test(String(o.pack_id)) ? String(o.pack_id) : []);
const conOrden = (p, orden) => [...new Set((p.mlOrdenes || []).concat(orden))].slice(-20);
const sello = () => ({ updatedAt: fb().marcaTiempo(), updatedBy: 'mercadolibre' });

// 'reservada' (la tomó esta orden), 'ya' (ya era de esta orden) u 'ocupada'
async function reservarUna(id, ids, ventaId) {
  const orden = ids[0];
  let resultado = 'ocupada';
  await fb().modificar('productos', id, p => {
    // Ya era suya (apartada a mano con ese número): solo se anota la orden, para reconocer su cancelación
    if (yaLaTiene(p, ids)) { resultado = 'ya'; return (p.mlOrdenes || []).includes(orden) ? null : Object.assign({ mlOrdenes: conOrden(p, orden) }, sello()); }
    if (!piezas.disponible(p)) { resultado = 'ocupada'; return null; }
    resultado = 'reservada';
    const sinEtiqueta = piezas.etapaDe(p) === 'recibida' ? ' (todavía sin etiqueta confirmada)' : '';
    return Object.assign({ etapaPieza: 'reservada', reserva: { origen: 'ml', orden, ventaId: ventaId || '', fecha: Date.now(), por: POR }, mlOrdenes: conOrden(p, orden),
      historial: conHistorial(p, 'reservada', POR, '', 'Orden de Mercado Libre #' + orden + sinEtiqueta, 'ml') }, sello());
  });
  return resultado;
}

// Deja la pieza para revisar (una sola vez por orden y tipo). La que ya salió o volvió conserva su etapa
async function marcarIncidencia(id, orden, tipo, motivo) {
  const clave = orden + ':' + tipo;
  return !!(await fb().modificar('productos', id, p => {
    if ((p.mlAlertas || []).includes(clave)) return null;
    const de = piezas.etapaDe(p);
    const etapa = de === 'salida' || de === 'devuelta' ? de : 'incidencia';
    return Object.assign({ etapaPieza: etapa, incidencia: { motivo, fecha: Date.now(), por: POR }, mlOrdenes: conOrden(p, orden), mlAlertas: (p.mlAlertas || []).concat(clave).slice(-20),
      historial: conHistorial(p, etapa, POR, '', motivo, 'ml') }, sello());
  }));
}

async function avisarEquipo(titulo, texto) {
  try {
    const avisos = require('./avisos');
    const equipo = [].concat(await fb().buscarIgual('usuarios', 'rol', 'admin'), await fb().buscarIgual('usuarios', 'rol', 'almacen'));
    for (const u of equipo) await avisos.avisar(u, { tipo: 'momento', titulo, texto }).catch(e => console.error('ml: aviso', e.message));
  } catch (e) { console.error('ml: aviso', e.message); }
}

// 'tomado', 'hecho' (ya se procesó) u 'ocupado' (otro proceso está en eso ahora mismo)
async function tomarCandado(id) {
  if (await fb().crear(CANDADOS, id, { cuando: Date.now(), hecho: false, fallo: false })) return 'tomado';
  const retomado = await fb().modificar(CANDADOS, id, c => (!c.hecho && (c.fallo || Date.now() - c.cuando > ATORADO_MS) ? { cuando: Date.now(), fallo: false } : null));
  if (retomado) return 'tomado';
  const c = await fb().obtener(CANDADOS, id);
  return c && c.hecho ? 'hecho' : 'ocupado';
}

async function pagada(o, orden, ventaId, r) {
  const usadas = new Set(), ids = idsDe(o);
  for (const renglon of o.order_items || []) {
    const grupo = await identificar(renglon, o.date_created);
    if (!grupo.length) continue;
    const pide = Number(renglon.quantity) || 1;
    // Lo que un intento anterior de esta misma orden ya había apartado cuenta
    const previas = grupo.filter(p => !usadas.has(p.id) && yaLaTiene(p, ids)).slice(0, pide);
    for (const p of previas) {
      usadas.add(p.id);
      if (!(p.mlOrdenes || []).includes(orden)) await reservarUna(p.id, ids, ventaId);
    }
    let faltan = pide - previas.length;
    let ultima = previas[previas.length - 1] || null;
    const libres = grupo.filter(p => !usadas.has(p.id) && !yaLaTiene(p, ids) && piezas.disponible(p))
      .sort((a, b) => (piezas.etapaDe(b) === 'publicada') - (piezas.etapaDe(a) === 'publicada') || (a.numeroSku || 0) - (b.numeroSku || 0));
    for (const p of libres) {
      if (faltan <= 0) break;
      const x = await reservarUna(p.id, ids, ventaId);
      if (x === 'ocupada') continue; // alguien se adelantó
      usadas.add(p.id);
      ultima = p;
      faltan--;
      if (x === 'reservada') r.reservadas.push(p.sku);
    }
    if (faltan <= 0) continue;
    const ocupada = ultima || grupo.filter(p => !usadas.has(p.id)).sort((a, b) => (b.numeroSku || 0) - (a.numeroSku || 0))[0] || grupo[0];
    const motivo = 'Posible doble venta: la orden de Mercado Libre #' + orden + (ultima ? ' pide ' + pide + ' y no hay tantas piezas disponibles.' : ' pide esta pieza y ya no está disponible.');
    usadas.add(ocupada.id);
    if (await marcarIncidencia(ocupada.id, orden, 'doble', motivo)) {
      r.incidencias.push(ocupada.sku);
      await avisarEquipo('Posible doble venta', '⚠️ ' + ocupada.sku + ' · ' + (ocupada.descripcion || '') + '\n' + motivo + '\nRevísalo antes de entregar.');
    }
  }
}

async function anulada(o, orden, tipo, r) {
  const ids = idsDe(o);
  const afectadas = new Map((await fb().buscarIgual('productos', 'reserva.orden', orden)).map(p => [p.id, p]));
  // También la orden que quedó como "posible doble venta", si esa pieza sigue sin revisar. Si Dirección ya la revisó y
  // la tiene otra orden, no se toca
  for (const renglon of o.order_items || []) {
    (await identificar(renglon, o.date_created)).filter(p => reservadaPor(p, ids) || ((p.mlOrdenes || []).includes(orden) &&
      (['incidencia', 'devuelta'].includes(piezas.etapaDe(p)) || (!p.reserva && ['reservada', 'salida'].includes(piezas.etapaDe(p))))))
      .forEach(p => afectadas.set(p.id, p));
  }
  for (const p of afectadas.values()) {
    const motivo = 'La orden de Mercado Libre #' + orden + (tipo === 'reembolso' ? ' tiene un reembolso' : ' se canceló o reembolsó') + ': revisar antes de volver a venderla.';
    if (await marcarIncidencia(p.id, orden, tipo, motivo)) {
      r.incidencias.push(p.sku);
      await avisarEquipo('Orden cancelada o reembolsada', '↩️ ' + p.sku + ' · ' + (p.descripcion || '') + '\n' + motivo + '\nNo se liberó sola.');
    }
  }
}

// Procesa una orden. Regresa qué pasos quedaron hechos (los demás se reintentan en la siguiente revisión)
async function procesarOrden(o, { ventaId, pasos } = {}) {
  const orden = String(o.id);
  const r = { hechos: [], reservadas: [], incidencias: [] };
  for (const paso of pasos || pasosDe(o)) {
    const candado = 'mlorden_' + orden.replace(/[^A-Za-z0-9]/g, '') + '_' + paso;
    const estado = await tomarCandado(candado);
    if (estado === 'hecho') { r.hechos.push(paso); continue; }
    if (estado === 'ocupado') break;
    try {
      if (paso === 'pagada') await pagada(o, orden, ventaId, r); else await anulada(o, orden, paso, r);
      await fb().actualizar(CANDADOS, candado, { hecho: true });
      r.hechos.push(paso);
    } catch (e) {
      await fb().actualizar(CANDADOS, candado, { fallo: true }).catch(() => {});
      throw e;
    } finally {
      if (r.reservadas.length || r.incidencias.length) datos.olvidarCache();
    }
  }
  return r;
}

module.exports = { CANDADOS, pasosDe, identificar, procesarOrden };
