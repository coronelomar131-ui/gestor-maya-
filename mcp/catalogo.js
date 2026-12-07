// Catálogo de vehículos (colección catalogo_vehiculos) en el servidor. Solo una entrada "validado: true" se usa como
// dato cierto: sirve para completar marca y años cuando hay UNA sola coincidencia; con cualquier duda se pregunta.
// Dirección valida y edita; desde aquí (WhatsApp / Pepito) solo se consulta y se PROPONE (validado: false).
const crypto = require('crypto');
const { fb } = require('./firebase');
const piezas = require('../public/diseno/piezas.js');

const COL = 'catalogo_vehiculos';
// El catálogo es chico y casi no cambia: se lee una vez y se reutiliza un rato (cuota gratis de Firebase)
const VIGENCIA_MS = 10 * 60 * 1000;
const MAX_HISTORIAL = 60;

// Ejemplos del dueño, SIN validar. Los ids son fijos para que la pantalla y el servidor no los dupliquen
const SEMILLA = [
  ['semilla_versa', 'Nissan', 'Versa', 'NG', ['Versa nueva línea'], 2020, 2025],
  ['semilla_aveo', 'Chevrolet', 'Aveo', 'NG', ['Aveo nueva línea'], 2018, 2023],
  ['semilla_k3', 'Kia', 'K3', '', [], 2024, 2026],
  ['semilla_march', 'Nissan', 'March', '', [], 2012, 2025],
  ['semilla_beat', 'Chevrolet', 'Beat', '', [], 2018, 2022]
];

const limpio = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 80);
const palabras = s => limpio(s, 300).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^a-z0-9]+/).filter(Boolean);
const igual = (a, b) => palabras(a).join(' ') === palabras(b).join(' ');
const contiene = (texto, frase) => { const f = palabras(frase).join(' '); return !!f && (' ' + palabras(texto).join(' ') + ' ').includes(' ' + f + ' '); };
const rango = v => (v.anioDesde ? (v.anioHasta && v.anioHasta !== v.anioDesde ? v.anioDesde + '-' + v.anioHasta : String(v.anioDesde)) : '');
const nombreDe = v => [v.modelo, v.generacion].filter(Boolean).join(' ');

let cache = null;
const olvidar = () => { cache = null; };

async function leer() {
  const base = fb();
  if (cache && cache.base === base && Date.now() - cache.ts < VIGENCIA_MS) return cache.lista;
  let lista = await base.leerColeccion(COL);
  if (!lista.length) lista = await sembrar();
  cache = { base, ts: Date.now(), lista };
  return lista;
}

async function sembrar() {
  const ahora = Date.now();
  const lista = [];
  for (const [id, marca, modelo, generacion, alias, anioDesde, anioHasta] of SEMILLA) {
    const doc = { marca, modelo, generacion, alias, anioDesde, anioHasta, validado: false, activo: true, notas: 'Ejemplo del dueño: falta que Dirección lo valide.',
      historial: [{ fecha: ahora, por: 'Sistema', cambio: 'Ejemplo inicial, sin validar' }], creadoEn: ahora, actualizadoEn: ahora, actualizadoPor: 'Sistema' };
    // crear() no pisa: si la pantalla ya lo sembró (o ya lo corrigieron), se queda como está
    if (await fb().crear(COL, id, doc)) lista.push(Object.assign({ id }, doc));
    else { const ya = await fb().obtener(COL, id); if (ya) lista.push(Object.assign({ id }, ya)); }
  }
  return lista;
}

// Entradas (activas) cuyo nombre explica TODO lo que se dijo del modelo: "Grand March" no es "March"
function coincidencias(lista, texto) {
  return piezas.buscarEnCatalogo(texto, lista).filter(v => {
    const conocidas = new Set([v.marca, v.modelo, v.generacion].concat(v.alias || []).flatMap(palabras));
    return palabras(texto).every(p => conocidas.has(p));
  });
}

// ¿Qué se puede dar por cierto de este carro? d: { marca, modelo, generacion, anios: {desde,hasta} | null }
// Regresa { entrada (validada y sin dudas) | null, duda (para preguntar), aviso (algo no cuadra), nueva (no está en el catálogo) }
function resolver(lista, d) {
  const modelo = limpio(d.modelo);
  const texto = d.generacion && !contiene(modelo, d.generacion) ? modelo + ' ' + limpio(d.generacion) : modelo;
  if (!modelo) return { entrada: null, duda: '', aviso: '', nueva: false };
  const todas = coincidencias(lista, texto);
  const validas = todas.filter(v => v.validado === true && v.anioDesde && v.anioHasta);
  const deMarca = d.marca ? validas.filter(v => igual(v.marca, d.marca)) : validas;
  const cubre = v => d.anios && d.anios.desde >= v.anioDesde && d.anios.hasta <= v.anioHasta;
  // Se dijo la generación (o un alias), o la entrada no distingue generaciones
  const dicha = v => !v.generacion || contiene(texto, v.generacion) || (v.alias || []).some(a => contiene(texto, a));
  let candidatas = deMarca;
  if (d.anios && candidatas.length > 1) { const x = candidatas.filter(cubre); if (x.length) candidatas = x; }
  const una = candidatas.length === 1 ? candidatas[0] : null;
  const entrada = una && (d.anios ? cubre(una) : dicha(una)) ? una : null;
  const como = v => v.marca + ' ' + nombreDe(v) + ' (' + rango(v) + ')';
  let duda = '', aviso = '';
  if (!entrada) {
    if (candidatas.length > 1) duda = 'En el catálogo hay varias versiones: ' + candidatas.map(como).join('; ') + '. ¿Cuál es?';
    else if (una) duda = '¿Es ' + como(una) + ' u otra versión?';
    else if (validas.length) duda = 'En el catálogo ese modelo es ' + [...new Set(validas.map(v => v.marca))].join(' o ') + ', no ' + limpio(d.marca) + ': confirma la marca.';
    else if (todas.length) duda = 'Ese modelo todavía no está validado en el catálogo.';
    else duda = 'Ese modelo no está en el catálogo.';
    if (d.anios && una) aviso = 'Ojo: el catálogo validado dice ' + como(una) + ' y el año capturado es ' + rango({ anioDesde: d.anios.desde, anioHasta: d.anios.hasta }) + '.';
    else if (d.marca && validas.length && !deMarca.length) aviso = 'Ojo: ' + duda;
  }
  return { entrada, duda, aviso, nueva: !todas.length, validas: validas.length };
}

// Deja una entrada propuesta (validado: false) para que Dirección la revise. Nunca cambia una que ya exista
async function proponer(u, a) {
  const marca = limpio(a.marca, 40), modelo = limpio(a.modelo, 60), generacion = limpio(a.generacion, 30);
  const anioDesde = Number(a.anioDesde) || 0, anioHasta = Number(a.anioHasta) || anioDesde;
  const lista = await leer();
  const ya = lista.find(v => v.activo !== false && igual(v.marca, marca) && igual(nombreDe(v), [modelo, generacion].filter(Boolean).join(' ')) && v.anioDesde === anioDesde && v.anioHasta === anioHasta);
  if (ya) return { id: ya.id, creada: false, validado: ya.validado === true };
  const id = 'prop_' + crypto.createHash('sha1').update(JSON.stringify([palabras(marca), palabras(modelo + ' ' + generacion), anioDesde, anioHasta])).digest('hex').slice(0, 20);
  const ahora = Date.now(), por = u.nombre || u.email || 'Usuario';
  const alias = [].concat(a.alias || []).map(x => limpio(x, 60)).filter(Boolean).slice(0, 10);
  // origen 'aprendido': la propuso el sistema al ver piezas confirmadas de forma consistente (siempre sin validar)
  const aprendido = a.origen === 'aprendido';
  const extra = aprendido ? { origen: 'aprendido', evidencia: { piezas: Number(a.evidencia && a.evidencia.piezas) || 0, personas: Number(a.evidencia && a.evidencia.personas) || 0 } } : {};
  const creada = await fb().crear(COL, id, Object.assign({ marca, modelo, generacion, alias, anioDesde, anioHasta, validado: false, activo: true, notas: limpio(a.notas, 300),
    historial: [{ fecha: ahora, por, cambio: aprendido ? 'Propuesta automática: aprendida de piezas confirmadas (falta validar)' : 'Propuesta por ' + por + ' (falta validar)' }].slice(-MAX_HISTORIAL), creadoEn: ahora, actualizadoEn: ahora, actualizadoPor: por }, extra));
  olvidar();
  return { id, creada, validado: false };
}

// Una propuesta que ya estaba (sin validar) y que ahora las piezas confirmadas respaldan: se le anota la evidencia. Nunca la valida
async function anotarEvidencia(id, ev) {
  const ahora = Date.now();
  const r = await fb().modificar(COL, id, d => (d.validado === true || d.activo === false || d.evidencia ? null : {
    evidencia: { piezas: Number(ev.piezas) || 0, personas: Number(ev.personas) || 0 },
    historial: (d.historial || []).concat({ fecha: ahora, por: 'Aprendido de las piezas', cambio: 'Confirmada por ' + ev.piezas + ' piezas de ' + ev.personas + ' personas (falta validar)' }).slice(-MAX_HISTORIAL), actualizadoEn: ahora }));
  olvidar();
  return !!r;
}

async function consultar(texto) {
  const lista = (await leer()).filter(v => v.activo !== false);
  const q = limpio(texto);
  let halladas = q ? piezas.buscarEnCatalogo(q, lista) : lista;
  if (q && !halladas.length) halladas = lista.filter(v => palabras(q).every(p => palabras([v.marca, v.modelo, v.generacion].concat(v.alias || []).join(' ')).join(' ').includes(p)));
  return {
    encontradas: halladas.length,
    entradas: halladas.slice(0, 40).map(v => Object.assign({ marca: v.marca, modelo: v.modelo, generacion: v.generacion || '', alias: v.alias || [], validado: v.validado === true },
      v.validado === true ? { anios: rango(v) } : { anios_propuestos_sin_validar: rango(v), aviso: 'SIN VALIDAR: no usarlo como dato' }))
  };
}

module.exports = { COL, SEMILLA, VIGENCIA_MS, leer, olvidar, resolver, proponer, anotarEvidencia, consultar, rango, contiene };
