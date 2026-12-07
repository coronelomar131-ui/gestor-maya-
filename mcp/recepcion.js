// Recepción de piezas usadas (Nenuquito: WhatsApp, chat del gestor y MCP). Una pieza física = un documento en
// "productos", con el mismo formato que la pantalla "Recibir pieza" (tipos y SKU: public/diseno/piezas.js) y las
// mismas fotos que el Inventario (productosFotos). No toca Mercado Libre: publicar y copiar el SKU es a mano.
const crypto = require('crypto');
const { fb } = require('./firebase');
const datos = require('./datos');
const escritura = require('./escritura');
const catalogo = require('./catalogo');
const aprendizaje = require('./aprendizaje');
const almacen = require('./almacen');
const piezas = require('../public/diseno/piezas.js');
const { ErrorUsuario } = escritura;

// Fotos que llegan por WhatsApp mientras no están en una pieza. Solo las usa el servidor y caducan solas.
const TEMP = 'pepito_fotos';
const RECEPCIONES = 'pepito_recepciones'; // candado: dos "sí" o un reintento no crean dos piezas
const MAX_FOTOS = 6;
// Un documento de Firestore admite 1 MiB: la foto va como texto base64 y se deja margen para los demás campos
const MAX_FOTO = 950000;
const VIGENCIA_MS = 30 * 60 * 1000;      // después de esto ya no se ofrece para una pieza
const BORRAR_MS = 24 * 60 * 60 * 1000;   // y al día se borra
const CANDADO_MS = 90 * 1000;
const GUARDANDO_MS = 60 * 1000;          // una confirmación que lleva más de esto se da por caída y se puede repetir
const PARECIDA_MS = 15 * 60 * 1000;      // una pieza igual capturada hace menos de esto se avisa antes de guardar
const MAX_UNIDADES = 20;                 // unidades iguales en un solo pedido (cada una con su SKU)
// Propuesta que la persona ya confirmó y se está guardando en este momento
const enCurso = p => !!(p && p.guardando && Date.now() - p.guardando < GUARDANDO_MS);

// Solo quien tiene el área de inventario en SU rol (Dirección, almacén, facturación). No aplica "fuera de rol".
const puede = almacen.puede;
// Lo que se propone y se guarda hasta el SÍ, con textos que arma el sistema
const PROPUESTAS = new Set(['recibir_pieza', 'agregar_fotos_pieza', 'marcar_pieza', 'reservar_pieza', 'confirmar_salida', 'ligar_publicacion', 'proponer_vehiculo']);
const CON_FOTOS = new Set(['recibir_pieza', 'agregar_fotos_pieza']);
const DE_FOTO = ['tipo', 'lado', 'color', 'marca', 'modelo']; // lo único que la IA puede sugerir de una foto

const limpio = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 120);
const norm = s => datos.norm(limpio(s, 200));
const nombreDe = u => u.nombre || u.email || 'Usuario';
// La propuesta se guarda en la conversación y Firestore no acepta campos undefined
const definidos = o => Object.keys(o).reduce((r, k) => { if (o[k] !== undefined) r[k] = o[k]; return r; }, {});
const hash = s => crypto.createHash('sha1').update(s).digest('hex');
const mayuscula = s => (s && s === s.toLowerCase() ? s.replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : s);

// ── Fotos temporales ──

// Ancho y alto de JPEG o PNG, para guardarlos igual que el Inventario
function medidas(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { ancho: b.readUInt32BE(16), alto: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length && b[i] === 0xff) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { alto: b.readUInt16BE(i + 5), ancho: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return {};
}

// La huella sale del contenido: la misma foto reenviada no se pega dos veces
const huellaDe = foto => hash(String(foto));
const claveDe = (uid, huella) => 'f' + hash(uid + '|' + huella).slice(0, 8);
const docDe = (uid, clave) => uid + '_' + String(clave).replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
const porOrden = (a, b) => (a.enviada - b.enviada) || (a.ts - b.ts) || (a.clave < b.clave ? -1 : 1);

// Borra lo que ya caducó (de cualquier persona); si falla no detiene nada
async function limpiar(ahora = Date.now()) {
  try {
    for (const f of await fb().anteriores(TEMP, 'ts', ahora - BORRAR_MS)) await fb().borrar(TEMP, f.id);
    for (const r of await fb().anteriores(RECEPCIONES, 'ts', ahora - 7 * BORRAR_MS)) await fb().borrar(RECEPCIONES, r.id);
  } catch (e) { console.error('recepcion: limpieza', e.message); }
}

// Un documento por foto (su id sale del contenido): las que llegan juntas no se pisan y la misma foto no se repite
async function guardarTemporal(u, { bytes, mime, texto, enviada }) {
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return { clave: null, grande: false };
  const foto = 'data:' + mime + ';base64,' + bytes.toString('base64');
  if (foto.length > MAX_FOTO) return { clave: null, grande: true };
  await limpiar();
  const huella = huellaDe(foto);
  const clave = claveDe(u.uid, huella);
  const ts = Date.now();
  const doc = Object.assign({ uid: u.uid, clave, huella, foto, texto: limpio(texto, 500), ts, enviada: Number(enviada) || Math.floor(ts / 1000), atendida: false }, medidas(bytes));
  if (await fb().crear(TEMP, docDe(u.uid, clave), doc)) return { clave, grande: false };
  // Ya la teníamos: no se guarda otra, la misma vuelve a quedar por atender. Si estaba caducada cuenta como nueva
  let repetida = true;
  await fb().modificar(TEMP, docDe(u.uid, clave), d => {
    repetida = d.ts > ts - VIGENCIA_MS;
    return repetida ? Object.assign({ ts, atendida: false }, doc.texto ? { texto: doc.texto } : {}) : doc;
  });
  return { clave, grande: false, repetida };
}

async function pendientes(u, ahora = Date.now()) {
  return (await fb().buscarIgual(TEMP, 'uid', u.uid)).filter(f => f.ts > ahora - VIGENCIA_MS).sort(porOrden);
}

// Marca como atendidas (una sola vez cada una) y regresa las que sí tomó este turno
async function atender(lista) {
  const tomadas = [];
  for (const f of lista) {
    if (await fb().modificar(TEMP, f.id, d => (d.atendida ? null : { atendida: true }))) tomadas.push(f);
  }
  return tomadas;
}

// Varias fotos seguidas se atienden en una sola vuelta: solo sigue el mensaje de la más nueva; los demás regresan null
async function tomarLote(u, clave) {
  const sueltas = (await pendientes(u)).filter(f => !f.atendida);
  const mia = sueltas.find(f => f.clave === clave);
  if (!mia || sueltas.some(f => f.ts > mia.ts || (f.ts === mia.ts && f.clave > mia.clave))) return null;
  const tomadas = await atender(sueltas);
  return tomadas.length ? tomadas : null;
}

const tomarSueltas = async u => atender((await pendientes(u)).filter(f => !f.atendida));

async function descartar(u, claves) {
  for (const c of claves || []) await fb().borrar(TEMP, docDe(u.uid, c));
}

async function leerFotos(u, claves) {
  const unicas = [...new Set((claves || []).map(c => limpio(c, 20).toLowerCase()).filter(Boolean))];
  const halladas = [];
  for (const c of unicas) {
    const d = await fb().obtener(TEMP, docDe(u.uid, c));
    if (d && d.uid === u.uid) halladas.push(d);
  }
  return { halladas: halladas.sort(porOrden), perdidas: unicas.length - halladas.length };
}

// Lo que Claude necesita saber en cada turno (solo texto: no gasta una vuelta más)
async function contexto(u, propuesta) {
  const lineas = [];
  const fotos = await pendientes(u);
  if (fotos.length) {
    lineas.push('Fotos que mandó esta persona y aún no están en ninguna pieza (pon en "fotos" solo las ids de la pieza de la que se habla; nunca notas, listas, facturas ni otra pieza): ' +
      fotos.slice(-12).map(f => f.clave + ' (hace ' + Math.max(0, Math.round((Date.now() - f.ts) / 60000)) + ' min' + (f.texto ? ', decía "' + f.texto.slice(0, 120) + '"' : '') + ')').join('; ') + '.');
  }
  if (propuesta && CON_FOTOS.has(propuesta.herramienta)) {
    const args = Object.assign({}, propuesta.args);
    delete args.id_recepcion;
    lineas.push('Está sin confirmar ' + propuesta.herramienta + ' con ' + JSON.stringify(args) + '. Si es una corrección o son más fotos de ESA pieza, vuelve a llamarla con todos los datos y la lista completa de fotos.');
  }
  return lineas.length ? '(Sistema: ' + lineas.join(' ') + ')' : '';
}

// De estas fotos temporales, cuáles ya están guardadas en OTRA pieza (misma huella)
async function revisarFotos(lista, productoId) {
  const libres = [], repetidas = [];
  for (const f of lista) {
    const iguales = await fb().buscarIgual('productosFotos', 'huella', f.huella || huellaDe(f.foto));
    let en = null;
    for (const x of iguales) {
      if (x.productoId === productoId) continue;
      const p = await fb().obtener('productos', x.productoId);
      if (p) { en = p.sku || p.codigo || 'otra pieza'; break; }
    }
    if (en) repetidas.push({ clave: f.clave, sku: en }); else libres.push(f);
  }
  return { libres, repetidas };
}

// ¿Se capturó hace poco una pieza igual? (solo lee las de los últimos minutos)
async function parecidas(d, productoId) {
  const recientes = await fb().rango('productos', 'recibidoEn', Date.now() - PARECIDA_MS, Number.MAX_SAFE_INTEGER, 30);
  return recientes.filter(p => {
    const a = (p.aplicaciones || [])[0] || {};
    return p.id !== productoId && p.sku && !p.archivado && p.tipoPieza === d.tipo.prefijo && (p.lado || '') === d.lado && norm(p.nombreOtra) === norm(d.otra) &&
      norm(p.marca) === norm(d.marca) && norm(a.modelo) === norm(d.modelo) && a.anioDesde === d.anios.desde && a.anioHasta === d.anios.hasta && p.color === d.color;
  });
}
const hace = ts => 'hace ' + Math.max(1, Math.round((Date.now() - ts) / 60000)) + ' min';

// ── Datos de la pieza ──

const SINONIMOS_COLOR = { guinda: 'Vino', tinto: 'Vino', plateado: 'Plata', plateada: 'Plata', plata: 'Plata', marron: 'Café', cafe: 'Café', crema: 'Beige', gris: 'Gris', 'sin pintar': 'Sin pintar', primer: 'Sin pintar' };
function colorDe(v) {
  const q = norm(v);
  if (!q) return null;
  const buscar = x => piezas.COLORES.find(c => norm(c) === x || norm(c).replace(/o$/, 'a') === x) || SINONIMOS_COLOR[x] || null;
  // "azul marino" o "gris oscuro" cuentan como su color base
  return buscar(q) || buscar(q.split(' ')[0]);
}

// "delantera izquierda", "izq trasera", "derecho", "par" → el valor exacto del campo lado
function ladoDe(v, tipo) {
  const q = norm(v);
  const validos = piezas.LADOS[tipo.lados] || [];
  if (!q || !validos.length) return null;
  const exacto = validos.find(l => norm(l) === q);
  if (exacto) return exacto;
  if (/\b(par|ambos|los dos)\b/.test(q)) return validos.find(l => l.startsWith('Par')) || null;
  const frente = /traser|posterior|atras|\btras\b/.test(q) ? 'trasero' : /delant|frontal|enfrente|\bdel\.?\s+(izq|der)/.test(q) ? 'delantero' : '';
  const costado = /izq|piloto|chofer/.test(q) && !/copiloto/.test(q) ? 'izquierdo' : /\bder\b|derech|copiloto/.test(q) ? 'derecho' : '';
  // Una calavera "trasera izquierda" es Izquierdo; una fascia "delantera" no lleva costado
  const armado = tipo.lados === 'izqder' ? costado : tipo.lados === 'delatras' ? frente : [frente, costado].filter(Boolean).join(' ');
  return validos.find(l => norm(l) === armado) || null;
}

function aniosDe(v) {
  const r = piezas.leerAnios(v);
  return r && { desde: r.desde, hasta: r.hasta, texto: r.desde === r.hasta ? String(r.desde) : r.desde + '-' + r.hasta };
}

const SIN_LADO_OPCIONAL = new Set(['INT', 'SUS', 'MOL', 'TOL']);

// ¿Dos propuestas hablan de la misma pieza? (color, estado y fotos pueden ser la corrección)
const llavePieza = a => ['tipo', 'nombre_otra', 'lado', 'marca', 'modelo', 'generacion', 'anio'].map(k => norm(a && a[k])).join('|');
const mismaPieza = (a, b) => !!a && !!b && a.herramienta === 'recibir_pieza' && b.herramienta === 'recibir_pieza' && llavePieza(a.args) === llavePieza(b.args);

// Revisa y normaliza lo capturado; si falta algo obligatorio lo dice todo junto.
// Marca y años solo se completan con una entrada VALIDADA del catálogo y sin dudas
async function revisarDatos(a) {
  const faltan = [];
  const tipo = piezas.tipoDe(a.tipo);
  if (!tipo) faltan.push(limpio(a.tipo) ? 'qué tipo de pieza es ("' + limpio(a.tipo) + '" no está en la lista; si ninguno le queda usa OTR con nombre_otra)' : 'qué pieza es');
  const otra = tipo && tipo.prefijo === 'OTR' ? limpio(a.nombre_otra, 60) : '';
  if (tipo && tipo.prefijo === 'OTR' && !otra) faltan.push('el nombre de la pieza');
  let lado = '';
  let sinLado = false;
  if (tipo && tipo.lados) {
    sinLado = /^(sin lado|ninguno|no lleva|no aplica)$/.test(norm(a.lado)) && (SIN_LADO_OPCIONAL.has(tipo.prefijo) || tipo.prefijo === 'OTR');
    lado = sinLado ? '' : ladoDe(a.lado, tipo) || '';
    if (!lado && !sinLado && (tipo.prefijo !== 'OTR' || limpio(a.lado))) faltan.push('el lado (' + piezas.LADOS[tipo.lados].join(', ') + (SIN_LADO_OPCIONAL.has(tipo.prefijo) ? ', o "sin lado"' : '') + ')');
  }
  let marca = mayuscula(limpio(a.marca, 40)), modelo = mayuscula(limpio(a.modelo, 60)), generacion = limpio(a.generacion, 30);
  let anios = aniosDe(a.anio);
  const ilegible = !!limpio(a.anio) && !anios;
  const cat = modelo ? catalogo.resolver(await catalogo.leer(), { marca, modelo, generacion, anios }) : { entrada: null, duda: '', aviso: '', nueva: false };
  // Lo aprendido de piezas anteriores solo se OFRECE (a confirmar): manda siempre el catálogo validado
  let deMemoria = false, ofrecida = null;
  if (marca && modelo && !cat.entrada && !cat.validas && (!anios || a.anio_de_memoria === true)) ofrecida = await aprendizaje.sugerirAnios(marca, modelo, generacion).catch(() => null);
  if (a.anio_de_memoria === true && anios) {
    // Solo vale si es justo lo que ofrece la memoria de ESTE modelo; si cambió el modelo, el año se vuelve a preguntar
    if (ofrecida && ofrecida.desde === anios.desde && ofrecida.hasta === anios.hasta) deMemoria = true;
    else anios = null;
  }
  let catalogoId = '', deCatalogo = false;
  if (cat.entrada && !ilegible) {
    const e = cat.entrada;
    catalogoId = e.id;
    marca = e.marca;
    modelo = e.modelo;
    generacion = e.generacion || '';
    if (!anios) anios = aniosDe(catalogo.rango(e));
    deCatalogo = !!anios && anios.desde === e.anioDesde && anios.hasta === e.anioHasta;
  }
  const duda = (!marca || !anios) && cat.duda ? ' (' + cat.duda + ')' : '';
  if (!marca) faltan.push('la marca del auto' + (anios ? duda : ''));
  if (!modelo) faltan.push('el modelo');
  const oferta = !anios && ofrecida ? ' ' + ofrecida.frase + ' Pregúntaselo tal cual; solo si dice que sí, vuelve a llamar con anio: "' + ofrecida.texto + '" y anio_de_memoria: true. Si dice otro año, usa ese.' : '';
  if (!anios) faltan.push('el año del auto (ej. 2018, o 2011 al 2016)' + duda + oferta);
  const color = colorDe(a.color);
  if (!color) faltan.push('el color (' + piezas.COLORES.join(', ') + '; si se ve en la foto, proponlo con color_de_foto: true para que lo confirme)');
  const estado = piezas.estadoDe(a.estado);
  if (!estado) faltan.push('el estado: A (la mejor), B (regular) o C (la más dañada)');
  if (faltan.length) throw new ErrorUsuario('Para recibir la pieza falta: ' + faltan.join('; ') + '.');
  return { tipo, otra, lado, sinLado, marca, modelo, generacion, anios, color, estado: estado.clave, estadoNombre: estado.nombre, ubicacion: limpio(a.ubicacion, 60), detalle: limpio(a.detalle, 300),
    catalogoId, deCatalogo, deMemoria, piezasMemoria: deMemoria ? ofrecida.piezas : 0, avisoCatalogo: cat.aviso, nuevoEnCatalogo: cat.nueva };
}

const modeloCompleto = (modelo, generacion) => (generacion && !catalogo.contiene(modelo, generacion) ? modelo + ' ' + generacion : modelo || '');
const descripcion = d => piezas.descripcionDe({ prefijo: d.tipo.prefijo, otra: d.otra, lado: d.lado, marca: d.marca, modelo: modeloCompleto(d.modelo, d.generacion), anio: d.anios.texto, color: d.color });

// Número único: skus/{000123} se crea solo si no existe; si alguien lo ganó, se prueba el siguiente. Nunca se reutiliza.
async function apartarSku(u, prefijo, productoId) {
  const previo = (await fb().buscarIgual('skus', 'productoId', productoId))[0];
  if (previo) return { sku: previo.sku, numero: previo.numero };
  // El mayor de los apartados y de las piezas guardadas (por si faltara algún registro en "skus")
  const [ultimo, ultima] = await Promise.all([fb().ultimo('skus', 'numero'), fb().ultimo('productos', 'numeroSku')]);
  let n = Math.max(Number(ultimo && ultimo.numero) || 0, Number(ultima && ultima.numeroSku) || 0) + 1;
  for (let intento = 0; intento < 100; intento++, n++) {
    const sku = piezas.skuDe(prefijo, n);
    // Un producto capturado a mano con ese mismo código: ese SKU no se usa
    if ((await fb().buscarIgual('productos', 'codigo', sku)).length) continue;
    if (await fb().crear('skus', piezas.idNumero(n), { sku, numero: n, productoId, tipoPieza: prefijo, creadoEn: Date.now(), creadoPor: nombreDe(u), creadoPorUid: u.uid })) return { sku, numero: n };
  }
  throw new ErrorUsuario('No se pudo apartar un número de SKU. Intenta de nuevo.');
}

const docFoto = (u, productoId, f) => Object.assign({ productoId, foto: f.foto, huella: f.huella || huellaDe(f.foto) }, f.ancho ? { ancho: f.ancho } : {}, f.alto ? { alto: f.alto } : {}, { updatedAt: fb().marcaTiempo(), updatedBy: u.uid });
const cuantasFotos = p => (p.tieneFoto ? 1 : 0) + (Array.isArray(p.fotosExtra) ? p.fotosExtra.length : 0);

const resultadoPieza = (id, p, extra) => {
  const a = (p.aplicaciones || [])[0] || {};
  return Object.assign({ recibida: true, id, sku: p.sku, descripcion: p.descripcion, modelo: modeloCompleto(a.modelo, p.generacion), anios: catalogo.rango(a), color: p.color, estado: p.estadoPieza,
    fotos_guardadas: cuantasFotos(p), ubicacion: p.ubicacion || undefined, etiqueta: 'Etiquetas pendientes' }, extra);
};

// Varias unidades iguales: una entrada y un SKU por cada una. Las fotos quedan en la primera (cada unidad lleva la suya)
async function recibirVarias(u, a, cantidad) {
  const idRec = limpio(a.id_recepcion, 30).replace(/[^A-Za-z0-9_-]/g, '') || crypto.randomBytes(9).toString('hex');
  const hechas = [];
  try {
    for (let i = 1; i <= cantidad; i++) {
      hechas.push(await recibirPieza(u, Object.assign({}, a, { cantidad: undefined, id_recepcion: idRec + '-u' + i, fotos: i === 1 ? a.fotos : [] }, i > 1 ? { confirmar_repetida: true } : {}), { sinAprender: i > 1 }));
    }
  } catch (e) {
    if (!hechas.length) throw e;
    throw new ErrorUsuario('Se guardaron ' + hechas.length + ' de ' + cantidad + ' (' + hechas.map(h => h.sku).join(', ') + '). Confirma otra vez para completar las que faltan; no se repiten. Falla: ' + e.message);
  }
  return Object.assign({}, hechas[0], { cantidad, skus: hechas.map(h => h.sku), repetida: hechas.every(h => h.repetida) || undefined });
}

// opciones.sinAprender: las unidades 2, 3… de un mismo pedido no cuentan otra vez (es una sola captura)
async function recibirPieza(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede recibir piezas. Lo hace almacén o dirección.');
  const cantidad = a.cantidad === undefined ? 1 : Number(a.cantidad);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > MAX_UNIDADES) throw new ErrorUsuario('La cantidad va de 1 a ' + MAX_UNIDADES + ' unidades por pedido.');
  const d = await revisarDatos(a);
  if (cantidad > 1 && !opciones.soloRevisar) return recibirVarias(u, a, cantidad);
  const idRec = limpio(a.id_recepcion, 40).replace(/[^A-Za-z0-9_-]/g, '') || crypto.randomBytes(9).toString('hex');
  // Los datos entran en la llave: el mismo id con otra pieza nunca se confunde con la que ya estaba guardada
  const llave = u.uid + '_' + idRec + '_' + hash(JSON.stringify([d.tipo.prefijo, d.otra, d.lado, d.marca, d.modelo, d.generacion, d.anios.texto, d.color, d.estado])).slice(0, 10);
  const productoId = 'pz_' + hash(llave).slice(0, 20);

  if (opciones.soloRevisar) {
    const { halladas, perdidas } = await leerFotos(u, a.fotos);
    const { libres, repetidas } = await revisarFotos(halladas, productoId);
    const usar = libres.slice(0, MAX_FOTOS);
    const iguales = await parecidas(d, productoId);
    const avisos = [];
    if (d.avisoCatalogo) avisos.push(d.avisoCatalogo);
    if (d.deMemoria) avisos.push('Los años (' + d.anios.texto + ') salen de tus piezas anteriores de este modelo (' + d.piezasMemoria + ' piezas), no del catálogo. Confírmalos o dime el año correcto.');
    if (repetidas.length) avisos.push('No pego ' + (repetidas.length === 1 ? 'una foto que ya está' : repetidas.length + ' fotos que ya están') + ' en ' + [...new Set(repetidas.map(x => x.sku))].join(', ') + '.');
    if (iguales.length) avisos.push('Parece la misma pieza recién capturada: ' + iguales.slice(0, 3).map(p => p.sku + ' (' + hace(p.recibidoEn) + ')').join(', ') + '. Si es OTRA unidad, di SÍ; si es la misma, di NO.');
    // Si la marca salió de una entrada validada del catálogo no hace falta pedir que la confirmen
    if (a.marca_sugerida && !d.catalogoId) avisos.push('La marca ' + d.marca + ' no la escribiste: confírmala.');
    // Lo que sugirió la IA de la foto (lista cerrada) y de verdad quedó en la propuesta: la persona lo ve marcado y lo confirma
    const deFoto = [...new Set([].concat(a.de_foto || [], a.color_de_foto ? ['color'] : []).filter(k => DE_FOTO.includes(k)))]
      .filter(k => ({ tipo: true, lado: !!d.lado, color: true, marca: !!d.marca, modelo: !!d.modelo })[k]);
    const args = { tipo: d.tipo.prefijo, nombre_otra: d.otra || undefined, lado: d.sinLado ? 'Sin lado' : d.lado || undefined, marca: d.marca, modelo: d.modelo, generacion: d.generacion || undefined, anio: d.anios.texto,
      anio_de_catalogo: d.deCatalogo || undefined, anio_de_memoria: d.deMemoria || undefined, color: d.color, color_de_foto: deFoto.includes('color') || undefined, de_foto: deFoto.length ? deFoto : undefined, estado: d.estado, cantidad: cantidad > 1 ? cantidad : undefined,
      ubicacion: d.ubicacion || undefined, detalle: d.detalle || undefined, fotos: usar.map(f => f.clave), id_recepcion: idRec, confirmar_repetida: true, hay_mas_pendiente: a.hay_mas_pendiente || undefined };
    return { alertas: [], args: definidos(args), resumen: { descripcion: descripcion(d), estado: d.estadoNombre, fotos: usar.length, sobran: libres.length - usar.length, perdidas, ubicacion: d.ubicacion, detalle: d.detalle,
      carro: modeloCompleto(d.modelo, d.generacion), anios: d.anios.texto, de_catalogo: d.deCatalogo, color_sugerido: deFoto.includes('color') ? d.color : '', sugerido_ia: deFoto.filter(k => k !== 'color'), cantidad, avisos } };
  }

  const ya = await fb().obtener('productos', productoId);
  if (ya) return resultadoPieza(productoId, ya, { repetida: true });
  // Sin pasar por el resumen (MCP directo): una pieza igual recién capturada por la misma persona se pregunta
  if (!a.confirmar_repetida) {
    const mias = (await parecidas(d, productoId)).filter(p => p.recibidoPorUid === u.uid);
    if (mias.length) throw new ErrorUsuario('Parece la misma pieza que ' + mias[0].sku + ', capturada ' + hace(mias[0].recibidoEn) + '. Pregunta si es OTRA unidad física; si lo es, vuelve a llamar con confirmar_repetida: true.');
  }
  if (!(await fb().crear(RECEPCIONES, llave, { uid: u.uid, productoId, ts: Date.now(), fallo: false }))) {
    // Solo se retoma si el intento anterior falló o se quedó colgado
    const retomada = await fb().modificar(RECEPCIONES, llave, c => (c.fallo || Date.now() - c.ts > CANDADO_MS ? { ts: Date.now(), fallo: false } : null));
    if (!retomada) {
      const hecha = await fb().obtener('productos', productoId);
      if (hecha) return resultadoPieza(productoId, hecha, { repetida: true });
      throw new ErrorUsuario('Esa pieza ya se está guardando. Espera unos segundos.');
    }
  }
  try {
    const { halladas, perdidas } = await leerFotos(u, a.fotos);
    const { libres, repetidas } = await revisarFotos(halladas, productoId);
    const fotos = libres.slice(0, MAX_FOTOS);
    const { sku, numero } = await apartarSku(u, d.tipo.prefijo, productoId);
    // Primero las fotos y al final la pieza: nunca queda una pieza que apunte a fotos que no existen
    const extras = [];
    for (let i = 0; i < fotos.length; i++) {
      const docId = i ? productoId + '_' + fotos[i].clave : productoId;
      await fb().guardar('productosFotos', docId, docFoto(u, productoId, fotos[i]));
      if (i) extras.push(docId);
    }
    const aplicaciones = [{ marca: d.marca, modelo: d.modelo, anioDesde: d.anios.desde, anioHasta: d.anios.hasta }];
    const producto = {
      codigo: sku, sku, numeroSku: numero, descripcion: descripcion(d), tipoPieza: d.tipo.prefijo, ...(d.otra ? { nombreOtra: d.otra } : {}), lado: d.lado, color: d.color, estadoPieza: d.estado,
      marca: d.marca, aplicaciones, compatibilidad: [d.marca, d.modelo, d.anios.texto].join(' '), catalogoId: d.catalogoId, generacion: d.generacion, ...(d.deMemoria ? { anioMemoria: true } : {}),
      tipo: 'existencia', stock: 1, stockMin: 0, precio: 0, clase: 'B', condicion: 'Usado', oem: [], costoRef: 0, proveedor: '',
      ubicacion: d.ubicacion, detalle: d.detalle, etapaPieza: 'recibida', etiquetaPendiente: true, impresiones: 0, evidenciaSku: false, reserva: null, incidencia: null, origen: 'pepito',
      historial: almacen.conHistorial({}, 'recibida', nombreDe(u), u.uid, 'Entrada registrada', 'pepito'),
      recibidoEn: Date.now(), recibidoPor: nombreDe(u), recibidoPorUid: u.uid,
      tieneFoto: fotos.length > 0, fotoEn: fotos.length ? Date.now() : 0, fotosExtra: extras,
      createdAt: fb().marcaTiempo(), updatedAt: fb().marcaTiempo(), updatedBy: u.uid
    };
    if (!(await fb().crear('productos', productoId, producto))) return resultadoPieza(productoId, await fb().obtener('productos', productoId), { repetida: true });
    await escritura.anotarMovimiento(u, producto, productoId, 'alta', 0, 1);
    await descartar(u, fotos.concat(repetidas).map(f => f.clave)).catch(e => console.error('recepcion: temporales', e.message));
    datos.olvidarCache();
    // La memoria de la IA aprende de lo que ya quedó guardado (una sola captura cuenta una vez; nunca estorba al guardar)
    if (!opciones.sinAprender) await aprendizaje.aprenderDeProducto(u, productoId, producto, { deMemoria: d.deMemoria });
    // El catálogo no lo conoce: queda propuesto (sin validar) para que Dirección lo revise
    let propuesto = false;
    if (d.nuevoEnCatalogo) {
      propuesto = await catalogo.proponer(u, { marca: d.marca, modelo: d.modelo, generacion: d.generacion, anioDesde: d.anios.desde, anioHasta: d.anios.hasta, notas: 'Propuesta desde la recepción de ' + sku })
        .then(r => r.creada, e => { console.error('recepcion: catálogo', e.message); return false; });
    }
    return resultadoPieza(productoId, producto, Object.assign({}, perdidas ? { fotos_perdidas: perdidas } : {}, repetidas.length ? { fotos_repetidas: [...new Set(repetidas.map(x => x.sku))] } : {},
      d.deCatalogo ? { anios_por_catalogo: true } : {}, propuesto ? { catalogo_propuesto: true } : {}));
  } catch (e) {
    // Puede que la base sí la haya guardado y solo se perdió la respuesta: entonces no es una falla
    const hecha = await fb().obtener('productos', productoId).catch(() => null);
    if (hecha) return resultadoPieza(productoId, hecha);
    await fb().actualizar(RECEPCIONES, llave, { fallo: true }).catch(() => {});
    throw e;
  }
}

// Acepta "MAY-00000487", "may 487", el SKU anterior ("PUE-00123"), solo el número o el enlace del QR de la etiqueta
async function porSku(texto) {
  const qr = /[?&]pieza=([A-Za-z]{3}-\d{5,8})(?![\w-])/.exec(String(texto));
  const dado = limpio(qr ? qr[1] : texto, 30);
  const m = /^([A-Z]{3})?[-\s#]*0*(\d{1,7})$/.exec(dado.toUpperCase());
  if (!m) throw new ErrorUsuario('"' + dado + '" no es un SKU. Se ve así: MAY-00000487.');
  const registro = await fb().obtener('skus', piezas.idNumero(Number(m[2])));
  if (registro && (!m[1] || registro.sku.startsWith(m[1] + '-'))) {
    const p = await fb().obtener('productos', registro.productoId);
    if (p) return Object.assign({ id: registro.productoId }, p);
  }
  // Los SKU anteriores (PUE-00123) llevan 5 dígitos
  const sku = registro && !m[1] ? registro.sku : !m[1] ? '' : m[1] === 'MAY' ? piezas.skuDe(m[1], Number(m[2])) : m[1] + '-' + String(Number(m[2])).padStart(5, '0');
  // Solo piezas recibidas (traen SKU): un producto capturado a mano con ese código no se toca desde aquí
  const porCodigo = sku ? (await fb().buscarIgual('productos', 'codigo', sku)).find(p => p.sku) : null;
  if (porCodigo) return porCodigo;
  throw new ErrorUsuario('No encontré ninguna pieza con el SKU ' + dado.toUpperCase() + '.');
}

async function verPieza(a) {
  const p = await porSku(a.sku);
  return { id: p.id, sku: p.sku || p.codigo, descripcion: p.descripcion, estado: p.estadoPieza || null, color: p.color || null, lado: p.lado || null, etapa: piezas.nombreEtapa(piezas.etapaDe(p)),
    disponible: piezas.disponible(p), reserva: p.reserva ? { origen: p.reserva.origen, orden: p.reserva.orden || null } : undefined, incidencia: p.incidencia ? p.incidencia.motivo : undefined,
    publicacion_ml: p.ml && p.ml.itemId ? p.ml.itemId : undefined, historial: (p.historial || []).slice(-8).map(h => ({ etapa: piezas.nombreEtapa(h.etapa), fecha: datos.fechaISO(new Date(h.fecha)), por: h.por, nota: h.nota || undefined })),
    ubicacion: p.ubicacion || null, detalle: p.detalle || null, precio: Number(p.precio) || 0, existencias: Number(p.stock) || 0, fotos: cuantasFotos(p), etiqueta_pendiente: !!p.etiquetaPendiente,
    recibida_por: p.recibidoPor || null, recibida: p.recibidoEn ? datos.fechaISO(new Date(p.recibidoEn)) : null, archivada: !!p.archivado || undefined };
}

async function agregarFotos(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede cambiar piezas.');
  const p = await porSku(a.sku);
  const sku = p.sku || p.codigo;
  const { halladas: pedidas } = await leerFotos(u, a.fotos);
  if (!pedidas.length) throw new ErrorUsuario('No tengo fotos pendientes para agregar. Que mande la foto otra vez (como foto, no como archivo) y diga el SKU.');
  const { libres: halladas, repetidas } = await revisarFotos(pedidas, p.id);
  const enOtras = [...new Set(repetidas.map(x => x.sku))];
  if (!halladas.length) throw new ErrorUsuario('Esa foto ya está en ' + enOtras.join(', ') + '; no la pego dos veces. Toma una foto de ' + sku + '.');
  const huecos = MAX_FOTOS - cuantasFotos(p);
  if (huecos <= 0) throw new ErrorUsuario(sku + ' ya tiene ' + MAX_FOTOS + ' fotos. Para cambiar alguna hay que quitarla en Inventario.');
  const usar = halladas.slice(0, huecos);
  if (opciones.soloRevisar) {
    return { alertas: [], args: definidos({ sku, fotos: usar.map(f => f.clave), hay_mas_pendiente: a.hay_mas_pendiente || undefined }),
      resumen: { sku, descripcion: p.descripcion, fotos: usar.length, tiene: cuantasFotos(p), sobran: halladas.length - usar.length, repetidas: enOtras } };
  }
  const nuevas = [];
  let portada = false;
  const yaEnPortada = ((await fb().obtener('productosFotos', p.id)) || {}).foto;
  for (const f of usar) {
    // Si ya es la portada es un reintento: no se repite como foto extra
    if (f.foto === yaEnPortada) { portada = true; continue; }
    // La portada es productosFotos/{id}; solo se crea si no existe, así dos envíos juntos no se pisan
    if (!p.tieneFoto && !portada) {
      if (await fb().crear('productosFotos', p.id, docFoto(u, p.id, f)) || ((await fb().obtener('productosFotos', p.id)) || {}).foto === f.foto) { portada = true; continue; }
    }
    const docId = p.id + '_' + f.clave;
    await fb().guardar('productosFotos', docId, docFoto(u, p.id, f));
    nuevas.push(docId);
  }
  let fuera = [], total = 0, agregadas = 0;
  const cambio = await fb().modificar('productos', p.id, actual => {
    const antes = Array.isArray(actual.fotosExtra) ? actual.fotosExtra : [];
    const tiene = !!actual.tieneFoto || portada;
    const todas = [...new Set(antes.concat(nuevas))];
    const extras = todas.slice(0, Math.max(antes.length, MAX_FOTOS - (tiene ? 1 : 0)));
    fuera = todas.slice(extras.length);
    total = (tiene ? 1 : 0) + extras.length;
    agregadas = total - cuantasFotos(actual);
    return { tieneFoto: tiene, fotoEn: Date.now(), fotosExtra: extras, updatedAt: fb().marcaTiempo(), updatedBy: u.uid };
  });
  if (!cambio) throw new ErrorUsuario('Esa pieza ya no existe.');
  for (const docId of fuera) await fb().borrar('productosFotos', docId);
  await descartar(u, usar.map(f => f.clave)).catch(e => console.error('recepcion: temporales', e.message));
  datos.olvidarCache();
  return { sku, descripcion: p.descripcion, fotos_agregadas: agregadas, fotos_total: total, no_cupieron: halladas.length - usar.length + fuera.length || undefined };
}

const marcarPieza = (u, a, opciones) => almacen.cambiarEtapa(u, a, opciones);

// ── Proponer una entrada del catálogo (siempre sin validar) ──
async function proponerVehiculo(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede proponer carros al catálogo.');
  const marca = mayuscula(limpio(a.marca, 40)), modelo = mayuscula(limpio(a.modelo, 60)), generacion = limpio(a.generacion, 30);
  const anios = aniosDe(a.anios);
  const faltan = [!marca && 'la marca', !modelo && 'el modelo', !anios && 'los años (ej. 2020 al 2025)'].filter(Boolean);
  if (faltan.length) throw new ErrorUsuario('Para proponer el carro falta: ' + faltan.join('; ') + '.');
  const alias = [].concat(a.alias || []).map(x => limpio(x, 60)).filter(Boolean);
  const resumen = { carro: [marca, modeloCompleto(modelo, generacion)].join(' '), anios: anios.texto, alias };
  if (opciones.soloRevisar) {
    return { alertas: [], args: definidos({ marca, modelo, generacion: generacion || undefined, anios: anios.texto, alias: alias.length ? alias : undefined, notas: limpio(a.notas, 300) || undefined, hay_mas_pendiente: a.hay_mas_pendiente || undefined }), resumen };
  }
  const r = await catalogo.proponer(u, { marca, modelo, generacion, alias, anioDesde: anios.desde, anioHasta: anios.hasta, notas: a.notas });
  return Object.assign(resumen, { propuesta: true, ya_estaba: !r.creada, validado: r.validado });
}

// ── Textos que ve la persona (los arma el sistema: no gastan otra vuelta de Claude y el SKU no se puede equivocar) ──
const fuerte = (canal, t) => (canal === 'whatsapp' ? '*' + t + '*' : '**' + t + '**');
const fotosTexto = n => n + (n === 1 ? ' foto' : ' fotos');
const firmar = (canal, t) => fuerte(canal, 'Nenuquito:') + ' ' + t;
const lineas = l => l.filter(Boolean).join('\n');

function textoPropuesta(herramienta, r, canal) {
  if (herramienta === 'agregar_fotos_pieza') {
    return firmar(canal, 'Voy a agregar ' + fotosTexto(r.fotos) + ' a ' + fuerte(canal, r.sku)) + '\n' + r.descripcion + '\nYa tiene ' + r.tiene + '.' +
      (r.repetidas && r.repetidas.length ? '\nNo pego las fotos que ya están en ' + r.repetidas.join(', ') + '.' : '') +
      (r.sobran ? '\nSolo caben ' + MAX_FOTOS + ': ' + r.sobran + ' no se agregarán.' : '') + '\n\n¿Las agrego?';
  }
  if (herramienta === 'marcar_pieza' || herramienta === 'reservar_pieza' || herramienta === 'confirmar_salida') {
    return lineas([firmar(canal, fuerte(canal, r.sku)) + ' · ' + r.descripcion, 'Etapa: ' + r.antes + ' → ' + fuerte(canal, r.despues),
      r.orden && 'Orden: ' + r.orden, r.motivo && 'Motivo: ' + r.motivo, r.recordatorio_ml, herramienta === 'confirmar_salida' ? '\n¿Confirmas que ya salió físicamente?' : '\n¿Lo cambio?']);
  }
  if (herramienta === 'ligar_publicacion') {
    return lineas([firmar(canal, 'Voy a ligar ' + fuerte(canal, r.sku) + ' con la publicación ' + fuerte(canal, r.publicacion) + (r.variacion ? ' (variación ' + r.variacion + ')' : '')), r.descripcion,
      ...r.avisos, 'Solo guardo el dato en el gestor; en Mercado Libre no cambio nada.', '\n¿La ligo?']);
  }
  if (herramienta === 'proponer_vehiculo') {
    return lineas([firmar(canal, 'Voy a proponer al catálogo: ' + fuerte(canal, r.carro + ' ' + r.anios)), r.alias.length && 'También le dicen: ' + r.alias.join(', '), 'Queda sin validar hasta que Dirección la revise.', '\n¿La propongo?']);
  }
  return lineas([firmar(canal, 'Voy a recibir esta pieza:'), fuerte(canal, r.descripcion), 'Estado: ' + fuerte(canal, r.estado),
    r.de_catalogo && r.carro + '; años sugeridos por catálogo: ' + r.anios + '.',
    r.color_sugerido && 'Color sugerido por la foto: ' + r.color_sugerido.toLowerCase() + ' (confírmalo).',
    (r.sugerido_ia || []).length > 0 && 'Sugerido por IA desde la foto: ' + r.sugerido_ia.join(', ') + '. Si algo está mal, dime cuál es.',
    r.cantidad > 1 && 'Cantidad: ' + r.cantidad + ' unidades, cada una con su SKU.' + (r.fotos ? ' Las fotos quedan en la primera.' : ''),
    r.detalle && 'Daño o notas: ' + r.detalle, r.ubicacion && 'Ubicación: ' + r.ubicacion,
    'Fotos: ' + r.fotos + (r.fotos ? '' : canal === 'whatsapp' ? ' (puedes mandarlas antes de decir SÍ)' : ' (se agregan después en Inventario o por WhatsApp)'),
    r.sobran > 0 && 'Solo caben ' + MAX_FOTOS + ': ' + r.sobran + ' no se guardarán.',
    r.perdidas > 0 && 'Ojo: ' + fotosTexto(r.perdidas) + ' ya no estaba(n) disponible(s).',
    ...(r.avisos || []).map(x => '⚠️ ' + x),
    '\n¿La guardo? Si algo está mal, dime qué corrijo.']);
}

async function textoResultado(u, herramienta, r, canal, desde) {
  if (herramienta === 'agregar_fotos_pieza') return '✅ ' + firmar(canal, fuerte(canal, r.sku) + ': agregué ' + fotosTexto(r.fotos_agregadas) + ' (ya son ' + r.fotos_total + ').') + (r.no_cupieron ? ' ' + r.no_cupieron + ' no cupieron.' : '');
  if (herramienta === 'marcar_pieza' || herramienta === 'reservar_pieza' || herramienta === 'confirmar_salida') {
    return lineas(['✅ ' + firmar(canal, fuerte(canal, r.sku) + ' quedó como ' + fuerte(canal, r.despues) + '.'), r.recordatorio_ml]);
  }
  if (herramienta === 'ligar_publicacion') return '✅ ' + firmar(canal, fuerte(canal, r.sku) + ' quedó ligada a ' + r.publicacion + (r.variacion ? ' (variación ' + r.variacion + ')' : '') + '.');
  if (herramienta === 'proponer_vehiculo') return '✅ ' + firmar(canal, r.ya_estaba ? r.carro + ' ' + r.anios + ' ya estaba en el catálogo' + (r.validado ? '.' : ' (falta validarlo).') : 'Propuse ' + r.carro + ' ' + r.anios + '. Falta que Dirección lo valide.');
  // Fotos que entraron después de la propuesta y no quedaron en la pieza
  const tarde = desde ? (await pendientes(u).catch(() => [])).filter(f => f.ts > desde).length : 0;
  const varias = r.skus && r.skus.length > 1;
  const sku = varias ? r.skus.map(s => fuerte(canal, s)).join(', ') : fuerte(canal, r.sku);
  return lineas([firmar(canal, (r.repetida ? 'Esa entrada ya estaba registrada. ' : varias ? r.skus.length + ' entradas registradas. ' : 'Entrada registrada. ') + 'SKU ' + sku + '. ' +
      r.modelo + '; años ' + (r.anios_por_catalogo ? 'por catálogo: ' : '') + r.anios + '. Color ' + String(r.color || '').toLowerCase() + '. Pendiente de etiquetar.'),
    r.descripcion + ' · Estado ' + r.estado,
    'Fotos guardadas: ' + r.fotos_guardadas + (r.fotos_perdidas ? ' (' + r.fotos_perdidas + ' ya no estaban: mándalas otra vez con el SKU)' : '') + (varias ? ' (en la primera; toma foto de cada una)' : ''),
    r.fotos_repetidas && 'No pegué la foto que ya está en ' + r.fotos_repetidas.join(', ') + '.',
    r.catalogo_propuesto && 'Ese carro no estaba en el catálogo: lo dejé propuesto para que Dirección lo valide.',
    'La etiqueta quedó en "Etiquetas pendientes" del gestor.',
    tarde > 0 && 'Hay ' + fotosTexto(tarde) + ' sin pieza. Si son de esta, escribe: agrégalas al ' + r.sku]);
}

module.exports = {
  TEMP, RECEPCIONES, MAX_FOTOS, MAX_FOTO, GUARDANDO_MS, MAX_UNIDADES, PROPUESTAS, CON_FOTOS, puede, enCurso, mismaPieza, huellaDe,
  guardarTemporal, pendientes, tomarLote, tomarSueltas, descartar, limpiar, contexto,
  recibirPieza, agregarFotos, marcarPieza, proponerVehiculo, verPieza, porSku, textoPropuesta, textoResultado
};
