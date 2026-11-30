// Recepción de piezas usadas desde Pepito (WhatsApp, chat del gestor y MCP). Una pieza física = un documento en
// "productos", con el mismo formato que la pantalla "Recibir pieza" (tipos y SKU: public/diseno/piezas.js) y las
// mismas fotos que el Inventario (productosFotos). No toca Mercado Libre: publicar y copiar el SKU es a mano.
const crypto = require('crypto');
const { fb } = require('./firebase');
const datos = require('./datos');
const escritura = require('./escritura');
const piezas = require('../public/diseno/piezas.js');
const ROLES = require('../public/diseno/roles.js');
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
// Propuesta que la persona ya confirmó y se está guardando en este momento
const enCurso = p => !!(p && p.guardando && Date.now() - p.guardando < GUARDANDO_MS);

// Solo quien tiene el área de inventario en SU rol (Dirección, almacén, facturación). No aplica "fuera de rol".
const puede = u => !!u && (ROLES.PERMISOS_MCP.inventario || []).includes(u.rolReal || u.rol);
const PROPUESTAS = new Set(['recibir_pieza', 'agregar_fotos_pieza', 'marcar_pieza']);
const CON_FOTOS = new Set(['recibir_pieza', 'agregar_fotos_pieza']);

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

const claveDe = (uid, mensajeId) => 'f' + hash(uid + '|' + mensajeId).slice(0, 8);
const docDe = (uid, clave) => uid + '_' + String(clave).replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
const porOrden = (a, b) => (a.enviada - b.enviada) || (a.ts - b.ts) || (a.clave < b.clave ? -1 : 1);

// Borra lo que ya caducó (de cualquier persona); si falla no detiene nada
async function limpiar(ahora = Date.now()) {
  try {
    for (const f of await fb().anteriores(TEMP, 'ts', ahora - BORRAR_MS)) await fb().borrar(TEMP, f.id);
    for (const r of await fb().anteriores(RECEPCIONES, 'ts', ahora - 7 * BORRAR_MS)) await fb().borrar(RECEPCIONES, r.id);
  } catch (e) { console.error('recepcion: limpieza', e.message); }
}

// Un documento por foto (su id sale del mensaje de WhatsApp): las que llegan juntas no se pisan y un reintento no la repite
async function guardarTemporal(u, { mensajeId, bytes, mime, texto, enviada }) {
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return { clave: null, grande: false };
  const foto = 'data:' + mime + ';base64,' + bytes.toString('base64');
  if (foto.length > MAX_FOTO) return { clave: null, grande: true };
  await limpiar();
  const clave = claveDe(u.uid, mensajeId);
  const ts = Date.now();
  await fb().crear(TEMP, docDe(u.uid, clave), Object.assign({ uid: u.uid, clave, foto, texto: limpio(texto, 500), ts, enviada: Number(enviada) || Math.floor(ts / 1000), atendida: false }, medidas(bytes)));
  return { clave, grande: false };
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
  const m = /^\s*((?:19|20)\d{2})(?:\s*(?:-|–|\/|a|al)\s*((?:19|20)\d{2}|\d{2}))?\s*$/i.exec(String(v == null ? '' : v));
  if (!m) return null;
  const desde = Number(m[1]);
  let hasta = m[2] ? Number(m[2]) : desde;
  if (m[2] && m[2].length === 2) hasta = Math.floor(desde / 100) * 100 + hasta + (hasta < desde % 100 ? 100 : 0);
  const tope = new Date().getFullYear() + 1;
  if (hasta < desde || desde < 1950 || hasta > tope) return null;
  return { desde, hasta, texto: desde === hasta ? String(desde) : desde + '-' + hasta };
}

const SIN_LADO_OPCIONAL = new Set(['INT', 'SUS', 'MOL', 'TOL']);

// ¿Dos propuestas hablan de la misma pieza? (color, estado y fotos pueden ser la corrección)
const llavePieza = a => ['tipo', 'nombre_otra', 'lado', 'marca', 'modelo', 'anio'].map(k => norm(a && a[k])).join('|');
const mismaPieza = (a, b) => !!a && !!b && a.herramienta === 'recibir_pieza' && b.herramienta === 'recibir_pieza' && llavePieza(a.args) === llavePieza(b.args);

// Revisa y normaliza lo capturado; si falta algo obligatorio lo dice todo junto
function revisarDatos(a) {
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
  const marca = mayuscula(limpio(a.marca, 40)), modelo = mayuscula(limpio(a.modelo, 60));
  if (!marca) faltan.push('la marca del auto');
  if (!modelo) faltan.push('el modelo');
  const anios = aniosDe(a.anio);
  if (!anios) faltan.push('el año del auto (ej. 2018 o 2015-2019)');
  const color = colorDe(a.color);
  if (!color) faltan.push('el color (' + piezas.COLORES.join(', ') + ')');
  const estado = piezas.estadoDe(a.estado);
  if (!estado) faltan.push('el estado: A (la mejor), B (regular) o C (la más dañada)');
  if (faltan.length) throw new ErrorUsuario('Para recibir la pieza falta: ' + faltan.join('; ') + '.');
  return { tipo, otra, lado, sinLado, marca, modelo, anios, color, estado: estado.clave, estadoNombre: estado.nombre, ubicacion: limpio(a.ubicacion, 60), detalle: limpio(a.detalle, 300) };
}

const descripcion = d => piezas.descripcionDe({ prefijo: d.tipo.prefijo, otra: d.otra, lado: d.lado, marca: d.marca, modelo: d.modelo, anio: d.anios.texto, color: d.color });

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

const docFoto = (u, productoId, f) => Object.assign({ productoId, foto: f.foto }, f.ancho ? { ancho: f.ancho } : {}, f.alto ? { alto: f.alto } : {}, { updatedAt: fb().marcaTiempo(), updatedBy: u.uid });
const cuantasFotos = p => (p.tieneFoto ? 1 : 0) + (Array.isArray(p.fotosExtra) ? p.fotosExtra.length : 0);

const resultadoPieza = (id, p, extra) => Object.assign({ recibida: true, id, sku: p.sku, descripcion: p.descripcion, estado: p.estadoPieza, fotos_guardadas: cuantasFotos(p), ubicacion: p.ubicacion || undefined, etiqueta: 'Etiquetas pendientes' }, extra);

async function recibirPieza(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede recibir piezas. Lo hace almacén o dirección.');
  const d = revisarDatos(a);
  const idRec = limpio(a.id_recepcion, 40).replace(/[^A-Za-z0-9_-]/g, '') || crypto.randomBytes(9).toString('hex');
  // Los datos entran en la llave: el mismo id con otra pieza nunca se confunde con la que ya estaba guardada
  const llave = u.uid + '_' + idRec + '_' + hash(JSON.stringify([d.tipo.prefijo, d.otra, d.lado, d.marca, d.modelo, d.anios.texto, d.color, d.estado])).slice(0, 10);
  const productoId = 'pz_' + hash(llave).slice(0, 20);

  if (opciones.soloRevisar) {
    const { halladas, perdidas } = await leerFotos(u, a.fotos);
    const usar = halladas.slice(0, MAX_FOTOS);
    const args = { tipo: d.tipo.prefijo, nombre_otra: d.otra || undefined, lado: d.sinLado ? 'Sin lado' : d.lado || undefined, marca: d.marca, modelo: d.modelo, anio: d.anios.texto, color: d.color, estado: d.estado,
      ubicacion: d.ubicacion || undefined, detalle: d.detalle || undefined, fotos: usar.map(f => f.clave), id_recepcion: idRec, hay_mas_pendiente: a.hay_mas_pendiente || undefined };
    return { alertas: [], args: definidos(args), resumen: { descripcion: descripcion(d), estado: d.estadoNombre, fotos: usar.length, sobran: halladas.length - usar.length, perdidas, ubicacion: d.ubicacion, detalle: d.detalle } };
  }

  const ya = await fb().obtener('productos', productoId);
  if (ya) return resultadoPieza(productoId, ya, { repetida: true });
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
    const fotos = halladas.slice(0, MAX_FOTOS);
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
      marca: d.marca, aplicaciones, compatibilidad: [d.marca, d.modelo, d.anios.texto].join(' '),
      tipo: 'existencia', stock: 1, stockMin: 0, precio: 0, clase: 'B', condicion: 'Usado', oem: [], costoRef: 0, proveedor: '',
      ubicacion: d.ubicacion, detalle: d.detalle, etapaPieza: 'recibida', etiquetaPendiente: true, origen: 'pepito',
      recibidoEn: Date.now(), recibidoPor: nombreDe(u), recibidoPorUid: u.uid,
      tieneFoto: fotos.length > 0, fotoEn: fotos.length ? Date.now() : 0, fotosExtra: extras,
      createdAt: fb().marcaTiempo(), updatedAt: fb().marcaTiempo(), updatedBy: u.uid
    };
    if (!(await fb().crear('productos', productoId, producto))) return resultadoPieza(productoId, await fb().obtener('productos', productoId), { repetida: true });
    await escritura.anotarMovimiento(u, producto, productoId, 'alta', 0, 1);
    await descartar(u, fotos.map(f => f.clave)).catch(e => console.error('recepcion: temporales', e.message));
    datos.olvidarCache();
    return resultadoPieza(productoId, producto, perdidas ? { fotos_perdidas: perdidas } : {});
  } catch (e) {
    // Puede que la base sí la haya guardado y solo se perdió la respuesta: entonces no es una falla
    const hecha = await fb().obtener('productos', productoId).catch(() => null);
    if (hecha) return resultadoPieza(productoId, hecha);
    await fb().actualizar(RECEPCIONES, llave, { fallo: true }).catch(() => {});
    throw e;
  }
}

// Acepta "PUE-00123", "pue 123", "PUE00123" o solo el número
async function porSku(texto) {
  const m = /^([A-Z]{3})?[-\s#]*0*(\d{1,7})$/.exec(limpio(texto, 30).toUpperCase());
  if (!m) throw new ErrorUsuario('"' + limpio(texto, 30) + '" no es un SKU. Se ve así: PUE-00123.');
  const registro = await fb().obtener('skus', piezas.idNumero(Number(m[2])));
  if (registro && (!m[1] || registro.sku.startsWith(m[1] + '-'))) {
    const p = await fb().obtener('productos', registro.productoId);
    if (p) return Object.assign({ id: registro.productoId }, p);
  }
  const sku = registro && !m[1] ? registro.sku : m[1] ? piezas.skuDe(m[1], Number(m[2])) : '';
  // Solo piezas recibidas (traen SKU): un producto capturado a mano con ese código no se toca desde aquí
  const porCodigo = sku ? (await fb().buscarIgual('productos', 'codigo', sku)).find(p => p.sku) : null;
  if (porCodigo) return porCodigo;
  throw new ErrorUsuario('No encontré ninguna pieza con el SKU ' + limpio(texto, 30).toUpperCase() + '.');
}

const nombreEtapa = c => (piezas.ETAPAS.find(e => e.clave === c) || {}).nombre || c || '';

async function verPieza(a) {
  const p = await porSku(a.sku);
  return { id: p.id, sku: p.sku || p.codigo, descripcion: p.descripcion, estado: p.estadoPieza || null, color: p.color || null, lado: p.lado || null, etapa: nombreEtapa(p.etapaPieza) || null,
    ubicacion: p.ubicacion || null, detalle: p.detalle || null, precio: Number(p.precio) || 0, existencias: Number(p.stock) || 0, fotos: cuantasFotos(p), etiqueta_pendiente: !!p.etiquetaPendiente,
    recibida_por: p.recibidoPor || null, recibida: p.recibidoEn ? datos.fechaISO(new Date(p.recibidoEn)) : null, archivada: !!p.archivado || undefined };
}

async function agregarFotos(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede cambiar piezas.');
  const p = await porSku(a.sku);
  const sku = p.sku || p.codigo;
  const { halladas } = await leerFotos(u, a.fotos);
  if (!halladas.length) throw new ErrorUsuario('No tengo fotos pendientes para agregar. Que mande la foto otra vez (como foto, no como archivo) y diga el SKU.');
  const libres = MAX_FOTOS - cuantasFotos(p);
  if (libres <= 0) throw new ErrorUsuario(sku + ' ya tiene ' + MAX_FOTOS + ' fotos. Para cambiar alguna hay que quitarla en Inventario.');
  const usar = halladas.slice(0, libres);
  if (opciones.soloRevisar) {
    return { alertas: [], args: definidos({ sku, fotos: usar.map(f => f.clave), hay_mas_pendiente: a.hay_mas_pendiente || undefined }),
      resumen: { sku, descripcion: p.descripcion, fotos: usar.length, tiene: cuantasFotos(p), sobran: halladas.length - usar.length } };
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

async function marcarPieza(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede cambiar piezas.');
  const etapa = piezas.ETAPAS.find(e => e.clave === a.etapa || norm(e.nombre) === norm(a.etapa));
  if (!etapa) throw new ErrorUsuario('Etapas: ' + piezas.ETAPAS.map(e => e.nombre).join(', ') + '.');
  const p = await porSku(a.sku);
  const sku = p.sku || p.codigo;
  const resumen = { sku, descripcion: p.descripcion, antes: nombreEtapa(p.etapaPieza) || 'sin etapa', despues: etapa.nombre };
  if (opciones.soloRevisar) return { alertas: [], args: definidos({ sku, etapa: etapa.clave, hay_mas_pendiente: a.hay_mas_pendiente || undefined }), resumen };
  await fb().actualizar('productos', p.id, { etapaPieza: etapa.clave, updatedAt: fb().marcaTiempo(), updatedBy: u.uid });
  datos.olvidarCache();
  return resumen;
}

// ── Textos que ve la persona (los arma el sistema: no gastan otra vuelta de Claude y el SKU no se puede equivocar) ──
const fuerte = (canal, t) => (canal === 'whatsapp' ? '*' + t + '*' : '**' + t + '**');
const fotosTexto = n => n + (n === 1 ? ' foto' : ' fotos');

function textoPropuesta(herramienta, r, canal) {
  if (herramienta === 'agregar_fotos_pieza') {
    return 'Voy a agregar ' + fotosTexto(r.fotos) + ' a ' + fuerte(canal, r.sku) + '\n' + r.descripcion + '\nYa tiene ' + r.tiene + '.' +
      (r.sobran ? '\nSolo caben ' + MAX_FOTOS + ': ' + r.sobran + ' no se agregarán.' : '') + '\n\n¿Las agrego?';
  }
  if (herramienta === 'marcar_pieza') return fuerte(canal, r.sku) + ' · ' + r.descripcion + '\nEtapa: ' + r.antes + ' → ' + fuerte(canal, r.despues) + '\n\n¿Lo cambio?';
  return ['Voy a recibir esta pieza:', fuerte(canal, r.descripcion), 'Estado: ' + fuerte(canal, r.estado),
    r.detalle ? 'Daño o notas: ' + r.detalle : null, r.ubicacion ? 'Ubicación: ' + r.ubicacion : null,
    'Fotos: ' + r.fotos + (r.fotos ? '' : canal === 'whatsapp' ? ' (puedes mandarlas antes de decir SÍ)' : ' (se agregan después en Inventario o por WhatsApp)'),
    r.sobran ? 'Solo caben ' + MAX_FOTOS + ': ' + r.sobran + ' no se guardarán.' : null,
    r.perdidas ? 'Ojo: ' + fotosTexto(r.perdidas) + ' ya no estaba(n) disponible(s).' : null,
    '', '¿La guardo? Si algo está mal, dime qué corrijo.'].filter(l => l !== null).join('\n');
}

async function textoResultado(u, herramienta, r, canal, desde) {
  if (herramienta === 'agregar_fotos_pieza') return '✅ ' + fuerte(canal, r.sku) + ': agregué ' + fotosTexto(r.fotos_agregadas) + ' (ya son ' + r.fotos_total + ').' + (r.no_cupieron ? ' ' + r.no_cupieron + ' no cupieron.' : '');
  if (herramienta === 'marcar_pieza') return '✅ ' + fuerte(canal, r.sku) + ' quedó como ' + fuerte(canal, r.despues) + '.';
  // Fotos que entraron después de la propuesta y no quedaron en la pieza
  const tarde = desde ? (await pendientes(u).catch(() => [])).filter(f => f.ts > desde).length : 0;
  return [(r.repetida ? '✅ Esa pieza ya estaba guardada' : '✅ Pieza recibida'), '', '🏷️ ' + fuerte(canal, r.sku), '', r.descripcion,
    'Estado ' + ((piezas.estadoDe(r.estado) || {}).nombre || r.estado),
    'Fotos guardadas: ' + r.fotos_guardadas + (r.fotos_perdidas ? ' (' + r.fotos_perdidas + ' ya no estaban: mándalas otra vez con el SKU)' : ''),
    '', 'La etiqueta quedó en "Etiquetas pendientes" del gestor para imprimirla en la computadora.',
    tarde ? 'Hay ' + fotosTexto(tarde) + ' sin pieza. Si son de esta, escribe: agrégalas al ' + r.sku : null].filter(l => l !== null).join('\n');
}

module.exports = {
  TEMP, RECEPCIONES, MAX_FOTOS, MAX_FOTO, GUARDANDO_MS, PROPUESTAS, CON_FOTOS, puede, enCurso, mismaPieza,
  guardarTemporal, pendientes, tomarLote, tomarSueltas, descartar, limpiar, contexto,
  recibirPieza, agregarFotos, marcarPieza, verPieza, porSku, textoPropuesta, textoResultado
};
