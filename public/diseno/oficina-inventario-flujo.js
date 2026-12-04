// El camino de cada pieza, sin pantalla (se puede probar con node): qué paso sigue, qué se puede y qué no, y qué campos
// cambian. Las etapas y sus reglas salen de piezas.js (P). Cada cambio agrega un renglón al historial de la pieza.
// Publicar en Mercado Libre se hace a mano: aquí solo se liga la publicación.

export const MAX_HISTORIAL = 60;
// Quién valida que la pieza le queda a los autos anotados
export const ROLES_VALIDAN = ['admin', 'facturacion'];
export const puedeValidar = rol => ROLES_VALIDAN.includes(rol);

const texto = (s, max = 300) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const num = v => Number(v) || 0;
const APARTADAS = ['reservada', 'salida', 'incidencia', 'devuelta'];
// Etapas en las que la existencia solo la cambia el flujo (no los botones de + y −)
export const apartada = (p, P) => !!(p && p.sku) && APARTADAS.includes(P.etapaDe(p));
export const cuantasFotos = p => (p.tieneFoto ? 1 : 0) + (Array.isArray(p.fotosExtra) ? p.fotosExtra.filter(Boolean).length : 0);
export const impresionesDe = p => num(p && p.impresiones) || (p && p.etiquetaImpresaEn ? 1 : 0);
export const tieneLiga = p => !!(p && p.ml && p.ml.itemId);

export const agregarHistorial = (p, renglon) => (Array.isArray(p.historial) ? p.historial : []).concat(renglon).slice(-MAX_HISTORIAL);

export class ErrorFlujo extends Error {
  constructor(mensaje) { super(mensaje); this.name = 'ErrorFlujo'; this.esNegocio = true; }
}
const no = m => { throw new ErrorFlujo(m); };

// ── Liga o ID de la publicación de Mercado Libre ──
// Acepta "MLM1234567890", "MLM-1234567890", solo los números o la liga de la publicación (con su variación, si la trae)
export function leerLigaML(valor) {
  let s = String(valor == null ? '' : valor).trim();
  if (!s) return { error: 'Pega la liga o el ID de la publicación' };
  // "Compartir" en el celular a veces pega un texto antes de la liga
  const dentro = /https?:\/\/\S+/i.exec(s);
  if (dentro) s = dentro[0];
  const esLiga = /^https?:\/\//i.test(s) || /mercadolibre\.com/i.test(s);
  let url = null;
  if (esLiga) {
    try { url = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch (e) { return { error: 'Esa liga está incompleta. Cópiala otra vez.' }; }
    if (!/(^|\.)mercadolibre\.com(\.mx)?$/i.test(url.hostname)) return { error: 'Esa liga no es de Mercado Libre' };
  }
  let todo = s;
  try { todo = decodeURIComponent(s); } catch (e) { /* se usa tal cual */ }
  let id = '';
  if (url) {
    const marcado = /(?:item_id[:=]|[?&#]wid=)MLM-?(\d{6,13})/i.exec(todo);
    if (marcado) id = marcado[1];
    else if (/\/(p|up)\/MLMU?\d+/i.test(url.pathname)) return { error: 'Esa es la liga del catálogo, no la de tu publicación. En "Mis publicaciones" copia el número que empieza con MLM.' };
    else { const m = /MLM-?(\d{6,13})/i.exec(url.pathname); if (m) id = m[1]; }
  } else {
    const m = /^#?\s*(?:MLM)?\s*-?\s*(\d{8,13})$/i.exec(s);
    if (m) id = m[1];
  }
  if (!id) return { error: 'No encontré el número de la publicación (se ve así: MLM1234567890)' };
  const v = /[?&#](?:variation|variation_id)=(\d{3,20})/i.exec(todo);
  let permalink = '';
  if (url) permalink = (url.origin + url.pathname).replace(/^http:/i, 'https:').slice(0, 500);
  return { itemId: 'MLM' + id, variacionId: v ? v[1] : '', permalink };
}

// Otra pieza (de las ya cargadas) que tenga la misma publicación y variación. Sin variación cuenta como la publicación
// completa. Una que ya salió (sin nada pendiente) no estorba: la publicación se puede volver a usar
export const ligadaEn = (productos, id, ml) => (productos || []).find(x => x.id !== id && !x.archivado && !(x.etapaPieza === 'salida' && !x.incidencia) &&
  x.ml && x.ml.itemId === ml.itemId && (!x.ml.variacionId || !ml.variacionId || String(x.ml.variacionId) === String(ml.variacionId)));

// El número de orden de la reserva que se suelta queda recordado: así su cancelación o reembolso todavía encuentra la pieza
function recordarOrden(p) {
  const t = String((p.reserva && p.reserva.orden) || '');
  const n = /^\d{6,}$/.test(t) ? t : (/(?:^|\D)(\d{10,})(?!\d)/.exec(t) || [])[1];
  return n ? { mlOrdenes: Array.from(new Set((p.mlOrdenes || []).concat(n))).slice(-20) } : {};
}

// Por qué no se puede confirmar la salida ('' = sí se puede)
export function bloqueoSalida(p, P) {
  if (!p || !p.sku) return 'Esta pieza no tiene SKU';
  if (p.archivado) return 'Está archivada: restáurala primero';
  const e = P.etapaDe(p);
  if (e === 'salida') return 'La salida de esta pieza ya estaba confirmada';
  if (e === 'incidencia') return 'Tiene una incidencia sin revisar' + (p.incidencia && p.incidencia.motivo ? ': ' + p.incidencia.motivo : '');
  if (e === 'devuelta') return 'Es una devolución sin revisar';
  if (e === 'recibida') return 'Todavía no se confirma su etiqueta: pégala y confírmala primero';
  if (!P.puedePasar(e, 'salida')) return 'No se puede dar salida desde "' + P.nombreEtapa(e) + '"';
  if (!(num(p.stock) > 0)) return 'No tiene existencia';
  return '';
}

export function bloqueoReserva(p, P) {
  if (!p || !p.sku) return 'Esta pieza no tiene SKU';
  const e = P.etapaDe(p);
  if (p.reserva || e === 'reservada') {
    const r = p.reserva || {};
    return 'Ya está reservada' + (r.orden ? ' (' + r.orden + ')' : '') + (r.por ? ' por ' + r.por : '') + '. No se puede apartar dos veces.';
  }
  if (!P.disponible(p)) return 'Esta pieza no está disponible';
  if (!P.puedePasar(e, 'reservada')) return 'Primero confirma que tiene su etiqueta';
  return '';
}

// Qué botón sigue y qué otras cosas se pueden hacer con esta pieza
export function pasosDe(p, rol, P) {
  const e = P.etapaDe(p), jefe = rol === 'admin';
  const otras = [];
  let sigue = null, espera = '';
  if (p.archivado) return { etapa: e, sigue: null, otras: [], espera: 'Está archivada.' };
  if (e === 'recibida') sigue = ['etiquetar', 'Ya pegué la etiqueta'];
  else if (e === 'etiquetada') sigue = ['fotos', 'Fotos finales listas'];
  else if (e === 'fotos_listas') {
    if (puedeValidar(rol)) sigue = ['validar', 'Validar compatibilidad'];
    else espera = 'Falta que Dirección o Facturación valide a qué autos le queda.';
  } else if (e === 'validada') sigue = ['publicar', 'Ya la publiqué: ligar Mercado Libre'];
  else if (e === 'publicada') sigue = ['reservar', 'Reservar (hay una orden)'];
  else if (e === 'reservada') sigue = ['salida', 'Confirmar salida física'];
  else if (porRevisar(p, e)) {
    if (jefe) sigue = ['revisar', 'Revisar y decidir'];
    else espera = 'Dirección tiene que revisarla. Mientras tanto no se puede vender.';
  }
  if (!p.etiquetaConfirmadaEn && ['etiquetada', 'fotos_listas', 'validada', 'publicada', 'reservada'].includes(e)) otras.push(['etiquetar', 'Confirmar etiqueta pegada']);
  if (e === 'reservada') otras.push(['cancelar_reserva', 'Cancelar la reserva']);
  if (['etiquetada', 'fotos_listas', 'validada'].includes(e) && !bloqueoReserva(p, P)) otras.push(['reservar', 'Reservar']);
  if (['etiquetada', 'fotos_listas', 'validada', 'publicada'].includes(e) && !bloqueoSalida(p, P)) otras.push(['salida', 'Confirmar salida']);
  if ((e === 'publicada' || e === 'reservada') && (!tieneLiga(p) || jefe)) otras.push(['ligar', tieneLiga(p) ? 'Cambiar la publicación ligada' : 'Ligar publicación de Mercado Libre']);
  if (e === 'salida') otras.push(['devolucion', 'Registrar devolución']);
  if (e !== 'incidencia') otras.push(['incidencia', 'Reportar incidencia']);
  if (jefe && ['recibida', 'etiquetada', 'fotos_listas', 'validada', 'publicada'].includes(e)) otras.push(['corregir', 'Corregir etapa']);
  return { etapa: e, sigue, otras, espera };
}

// Con algo pendiente de que Dirección lo revise (incluye avisos de Mercado Libre sobre una pieza que ya salió)
export const porRevisar = (p, e) => e === 'incidencia' || e === 'devuelta' || (e === 'salida' && !!p.incidencia);

// A dónde puede mandar Dirección una pieza al revisar una incidencia o devolución, o al corregir
export function destinosDe(p, P) {
  const e = P.etapaDe(p);
  if (e === 'salida') return ['salida']; // solo se puede dar por revisada; si regresó, se registra la devolución
  const base = ['recibida', 'etiquetada', 'fotos_listas', 'validada'].concat(tieneLiga(p) ? ['publicada'] : []);
  if (e === 'incidencia') return base.concat(p.reserva ? ['reservada'] : [], yaSalio(p) ? ['salida'] : []);
  if (e === 'devuelta') return base.concat('salida'); // 'salida' = se anotó la devolución por error
  return base.filter(x => x !== e);
}
// ¿La incidencia llegó después de haber salido? (entonces la pieza no está en bodega)
const yaSalio = p => !!p.salidaEn && num(p.stock) <= 0;

// Devuelve { etapa, de, cambios, movimiento } o lanza ErrorFlujo con la explicación para la persona.
//   quien = { uid, nombre, rol, edita }   datos = lo que capturó la persona
export function planear(accion, p, datos, quien, P, ahora) {
  const d = datos || {};
  if (!p || !p.sku) no('Esta pieza no tiene SKU');
  if (!quien || !quien.edita) no('Tu rol no puede cambiar piezas');
  if (p.archivado && accion !== 'impresa' && accion !== 'cambio_autos') no('La pieza está archivada: restáurala primero');
  const de = P.etapaDe(p), jefe = quien.rol === 'admin';
  const motivo = texto(d.motivo), nota = texto(d.nota);
  const pide = m => { if (motivo.length < 3) no(m); return motivo; };
  const exige = (ok, m) => { if (!ok) no(m); };
  const avanza = a => exige(P.puedePasar(de, a), 'La pieza está en "' + P.nombreEtapa(de) + '": no se puede pasar a "' + P.nombreEtapa(a) + '"');
  const por = quien.nombre || '';
  const resultado = (etapa, cambios, comentario, movimiento) => ({
    etapa, de, movimiento: movimiento || null,
    cambios: Object.assign({ etapaPieza: etapa }, cambios, {
      historial: agregarHistorial(p, { etapa, fecha: ahora, por, uid: quien.uid || '', nota: texto(comentario), origen: d.origen || 'app' })
    })
  });
  const mover = (tipo, antes, despues, motivoMov, notaMov) => (antes === despues ? null : {
    productoId: p.id, codigo: p.codigo || p.sku, descripcion: p.descripcion || '', tipo, cantidad: despues - antes,
    stockAntes: antes, stockDespues: despues, motivo: motivoMov, nota: texto(notaMov), por: quien.uid || '', porNombre: por
  });

  switch (accion) {
    case 'impresa': {
      const n = impresionesDe(p) + 1;
      return resultado(de, { etiquetaPendiente: false, etiquetaImpresaEn: ahora, impresiones: n },
        n === 1 ? 'Etiqueta impresa' : 'Reimpresión de etiqueta (impresión ' + n + ')' + (motivo ? ': ' + motivo : ''));
    }
    case 'etiquetar': {
      exige(!p.etiquetaConfirmadaEn, 'La etiqueta de ' + p.sku + ' ya estaba confirmada' + (p.etiquetaConfirmadaPor ? ' por ' + p.etiquetaConfirmadaPor : ''));
      exige(!['salida', 'devuelta', 'incidencia'].includes(de), p.sku + ' está en "' + P.nombreEtapa(de) + '": revísala antes de confirmar la etiqueta');
      return resultado(de === 'recibida' ? 'etiquetada' : de, { etiquetaConfirmadaEn: ahora, etiquetaConfirmadaPor: por, etiquetaPendiente: false },
        d.origen === 'escaneo' ? 'Etiqueta confirmada al escanearla' : 'Etiqueta confirmada pegada');
    }
    case 'fotos': {
      exige(de === 'etiquetada', 'Las fotos finales van después de etiquetar');
      exige(cuantasFotos(p) > 0, 'La pieza todavía no tiene fotos');
      exige(d.evidencia === true, 'Marca que una de las fotos muestra la etiqueta con el SKU');
      return resultado('fotos_listas', { fotosFinalesEn: ahora, fotosFinalesPor: por, evidenciaSku: true }, 'Fotos finales con evidencia del SKU');
    }
    case 'validar': {
      exige(puedeValidar(quien.rol), 'Solo Dirección o Facturación pueden validar la compatibilidad');
      exige(de === 'fotos_listas', 'Primero deben estar las fotos finales');
      const apps = (Array.isArray(p.aplicaciones) ? p.aplicaciones : []).filter(a => a && a.modelo);
      exige(apps.length && apps.every(a => a.anioDesde || a.anioHasta), 'Falta el modelo y los años del auto: edita la pieza y captúralos (si hay duda, pregunta)');
      exige(d.confirmo === true, 'Confirma que revisaste a qué autos le queda');
      return resultado('validada', { validadaEn: ahora, validadaPor: por }, nota || 'Compatibilidad validada');
    }
    case 'publicar':
    case 'ligar': {
      const ml = leerLigaML(d.liga);
      exige(!ml.error, ml.error);
      const variacion = texto(d.variacion, 30);
      exige(!variacion || /^\d{3,20}$/.test(variacion), 'La variación son solo números');
      if (accion === 'publicar') avanza('publicada');
      else {
        exige(de === 'publicada' || de === 'reservada', 'La pieza no está publicada');
        exige(!tieneLiga(p) || jefe, 'Solo Dirección cambia una publicación ya ligada');
      }
      const liga = { itemId: ml.itemId, variacionId: variacion || ml.variacionId || '', permalink: ml.permalink, ligadoEn: ahora, por };
      return resultado(accion === 'publicar' ? 'publicada' : de, { ml: liga },
        (accion === 'publicar' ? 'Publicada en Mercado Libre ' : tieneLiga(p) ? 'Se cambió la publicación (' + p.ml.itemId + ') por ' : 'Publicación ligada ') + liga.itemId + (liga.variacionId ? ' variación ' + liga.variacionId : ''));
    }
    case 'reservar': {
      const b = bloqueoReserva(p, P);
      exige(!b, b);
      const orden = texto(d.orden, 120);
      exige(orden.length >= 3, 'Escribe la orden o para quién se aparta');
      return resultado('reservada', { reserva: { origen: 'manual', orden, ventaId: '', fecha: ahora, por } }, 'Reservada: ' + orden);
    }
    case 'cancelar_reserva': {
      exige(de === 'reservada', 'La pieza no está reservada');
      const m = pide('Escribe por qué se cancela la reserva');
      const orden = p.reserva && p.reserva.orden;
      const completo = 'Reserva cancelada' + (orden ? ' (' + orden + ')' : '') + ': ' + m;
      return resultado('incidencia', Object.assign({ reserva: null, incidencia: { motivo: completo, fecha: ahora, por } }, recordarOrden(p)), completo);
    }
    case 'salida': {
      const b = bloqueoSalida(p, P);
      exige(!b, b);
      exige(d.confirmo === true, 'Falta confirmar la salida');
      exige(de === 'reservada' || nota.length >= 3, 'No está reservada: escribe a quién o por qué sale');
      const detalle = nota || (p.reserva && p.reserva.orden) || '';
      return resultado('salida', { stock: 0, salidaEn: ahora, salidaPor: por }, 'Salida confirmada' + (detalle ? ': ' + detalle : ''),
        mover('salida', num(p.stock), 0, 'Salida confirmada', p.sku + (detalle ? ' · ' + detalle : '')));
    }
    case 'incidencia': {
      exige(P.puedePasar(de, 'incidencia'), 'Ya tiene una incidencia abierta');
      const m = pide('Escribe qué pasó');
      return resultado('incidencia', { incidencia: { motivo: m, fecha: ahora, por } }, 'Incidencia: ' + m);
    }
    case 'devolucion': {
      exige(P.puedePasar(de, 'devuelta'), 'Solo se devuelve una pieza que ya salió');
      const m = pide('Escribe por qué la devolvieron');
      // La existencia se queda en 0 hasta que Dirección la revise: así ninguna pantalla la vuelve a ofrecer
      return resultado('devuelta', Object.assign({ reserva: null, incidencia: { motivo: 'Devolución: ' + m, fecha: ahora, por } }, recordarOrden(p)), 'Devolución: ' + m);
    }
    // Si cambian los autos o años de una pieza ya validada, esa validación deja de valer
    case 'cambio_autos':
      return resultado(de === 'validada' ? 'fotos_listas' : de, { validadaEn: null, validadaPor: '' }, 'Cambiaron los autos o años: la compatibilidad hay que validarla otra vez');
    case 'revisar':
    case 'corregir': {
      exige(jefe, 'Solo Dirección puede hacer esto');
      if (accion === 'revisar') exige(porRevisar(p, de), 'No hay nada que revisar');
      else exige(!APARTADAS.includes(de), 'Esa etapa tiene su propio botón');
      const destino = d.destino;
      exige(destinosDe(p, P).includes(destino), 'Elige a dónde regresa la pieza');
      const m = pide('Escribe el motivo o lo que revisaste');
      const orden = ['recibida', 'etiquetada', 'fotos_listas', 'validada', 'publicada', 'reservada', 'salida'];
      const antesDe = x => orden.indexOf(destino) < orden.indexOf(x);
      const cambios = {};
      if (accion === 'revisar') {
        cambios.incidencia = null;
        if (destino !== 'reservada' && destino !== 'salida') cambios.reserva = null;
        if (destino !== 'salida') Object.assign(cambios, { salidaEn: null, salidaPor: '' });
      }
      if (antesDe('validada')) Object.assign(cambios, { validadaEn: null, validadaPor: '' });
      if (antesDe('fotos_listas')) Object.assign(cambios, { fotosFinalesEn: null, fotosFinalesPor: '', evidenciaSku: false });
      if (antesDe('etiquetada')) Object.assign(cambios, { etiquetaConfirmadaEn: null, etiquetaConfirmadaPor: '', etiquetaPendiente: true });
      const antes = num(p.stock), despues = accion === 'revisar' ? (destino === 'salida' ? 0 : 1) : antes;
      if (despues !== antes) cambios.stock = despues;
      const titulo = accion === 'revisar' ? 'Revisada, pasa a ' : 'Corrección a ';
      return resultado(destino, cambios, titulo + P.nombreEtapa(destino) + ': ' + m,
        mover(despues > antes ? 'entrada' : 'salida', antes, despues, accion === 'revisar' ? 'Revisión de incidencia o devolución' : 'Corrección de etapa', p.sku + ' · ' + m));
    }
    default:
      return no('Paso desconocido');
  }
}
