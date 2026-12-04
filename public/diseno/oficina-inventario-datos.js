// Oficina de inventario, sin pantalla (se puede probar con node): totales, pendientes, alertas y filtros.
// Todo se calcula con las piezas que la app ya tiene cargadas: no lee nada más de Firebase.
import { cuantasFotos, porRevisar } from './oficina-inventario-flujo.js';

const DIA = 86400000;
// A partir de cuántos días algo se vuelve alerta
export const DIAS = { sinFoto: 1, sinEtiqueta: 1, sinPublicar: 7, sinSalida: 2 };
const compacto = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]/g, '');
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();

export const piezasDe = productos => (productos || []).filter(p => p && p.sku).sort((a, b) => (Number(b.recibidoEn) || 0) - (Number(a.recibidoEn) || 0));

export const inicioDia = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
// La semana empieza en lunes
export const inicioSemana = ms => { const d = new Date(inicioDia(ms)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
export const inicioMes = ms => { const d = new Date(inicioDia(ms)); d.setDate(1); return d.getTime(); };
// "2026-12-03" → medianoche local de ese día; mal escrito → null
export function dia(texto, despues = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + despues).getTime() : null;
}
export const textoDia = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

export const entradas = (piezas, desde, hasta) => piezas.filter(p => !p.archivado && Number(p.recibidoEn) >= desde && Number(p.recibidoEn) < hasta);
export function totales(piezas, ahora) {
  const fin = inicioDia(ahora) + 2 * DIA;
  return { dia: entradas(piezas, inicioDia(ahora), fin).length, semana: entradas(piezas, inicioSemana(ahora), fin).length, mes: entradas(piezas, inicioMes(ahora), fin).length };
}

const enBodega = p => !p.archivado && Number(p.stock) > 0;
export const CUBOS = [
  { id: 'etiquetar', nombre: 'Por etiquetar', pendiente: true, pasa: (p, e) => enBodega(p) && e === 'recibida' },
  { id: 'fotografiar', nombre: 'Por fotografiar', pendiente: true, pasa: (p, e) => enBodega(p) && e === 'etiquetada' },
  { id: 'validar', nombre: 'Por validar', pendiente: true, pasa: (p, e) => enBodega(p) && e === 'fotos_listas' },
  { id: 'publicar', nombre: 'Por publicar', pendiente: true, pasa: (p, e) => enBodega(p) && e === 'validada' },
  { id: 'publicadas', nombre: 'Publicadas', pasa: (p, e) => enBodega(p) && e === 'publicada' },
  { id: 'reservadas', nombre: 'Reservadas', pasa: (p, e) => !p.archivado && e === 'reservada' },
  { id: 'salidas', nombre: 'Salidas', pasa: (p, e) => e === 'salida' },
  { id: 'incidencias', nombre: 'Incidencias y devoluciones', pasa: (p, e) => !p.archivado && porRevisar(p, e) }
];

const viejo = (desde, dias, ahora) => Number(desde) > 0 && ahora - Number(desde) >= dias * DIA;
export const ALERTAS = [
  { id: 'sinfoto', nombre: 'Sin foto desde hace ' + DIAS.sinFoto + ' día o más', pasa: (p, e, ahora) => enBodega(p) && e !== 'salida' && !cuantasFotos(p) && viejo(p.recibidoEn, DIAS.sinFoto, ahora) },
  { id: 'sinetiqueta', nombre: 'Sin etiqueta confirmada desde hace ' + DIAS.sinEtiqueta + ' día o más', pasa: (p, e, ahora) => enBodega(p) && e === 'recibida' && viejo(p.recibidoEn, DIAS.sinEtiqueta, ahora) },
  { id: 'sinpublicar', nombre: 'Sin publicar desde hace ' + DIAS.sinPublicar + ' días o más', pasa: (p, e, ahora) => enBodega(p) && ['recibida', 'etiquetada', 'fotos_listas', 'validada'].includes(e) && viejo(p.recibidoEn, DIAS.sinPublicar, ahora) },
  { id: 'sinsalida', nombre: 'Reservadas sin salida desde hace ' + DIAS.sinSalida + ' días o más', pasa: (p, e, ahora) => !p.archivado && e === 'reservada' && viejo(p.reserva && p.reserva.fecha, DIAS.sinSalida, ahora) },
  // Una pieza reservada o publicada sin existencia, o que ya salió y todavía cuenta, hay que revisarla
  { id: 'nocuadra', nombre: 'La existencia no cuadra con la etapa', pasa: (p, e) => !p.archivado && ((['publicada', 'reservada'].includes(e) && !(Number(p.stock) > 0)) || (e === 'salida' && Number(p.stock) > 0) || Number(p.stock) > 1) }
];
export const alertas = (piezas, P, ahora) => ALERTAS.map(a => ({ id: a.id, nombre: a.nombre, piezas: piezas.filter(p => a.pasa(p, P.etapaDe(p), ahora)) })).filter(a => a.piezas.length);

// f = { desde, hasta ('AAAA-MM-DD'), sku, modelo, estado: etapa | 'cubo:id' | 'alerta:id' }
export function filtrar(piezas, f, P, ahora) {
  const desde = dia(f.desde), hasta = dia(f.hasta, 1);
  const sku = compacto(f.sku), palabras = norm(f.modelo).split(/\s+/).filter(Boolean);
  const [tipo, id] = String(f.estado || '').split(':');
  const cubo = tipo === 'cubo' ? CUBOS.find(c => c.id === id) : null;
  const alerta = tipo === 'alerta' ? ALERTAS.find(a => a.id === id) : null;
  return piezas.filter(p => {
    const e = P.etapaDe(p);
    if (cubo) { if (!cubo.pasa(p, e)) return false; }
    else if (alerta) { if (!alerta.pasa(p, e, ahora)) return false; }
    else if (f.estado) { if (e !== f.estado || (p.archivado && e !== 'salida')) return false; }
    else if (p.archivado) return false;
    const r = Number(p.recibidoEn) || 0;
    if ((desde && r < desde) || (hasta && r >= hasta)) return false;
    if (sku && !compacto(p.sku).includes(sku) && String(p.numeroSku) !== sku) return false;
    if (!palabras.length) return true;
    const donde = norm([p.descripcion, p.marca, p.generacion, p.compatibilidad, (p.aplicaciones || []).map(a => [a.marca, a.modelo, p.generacion].join(' ')).join(' ')].join(' '));
    return palabras.every(w => donde.includes(w));
  });
}
