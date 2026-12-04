// Ficha pública de una pieza: lo que ve quien escanea el QR de la etiqueta SIN cuenta (public/diseno/ficha-publica.js).
//   GET /api/pieza?pieza=MAY-00000487&k=ID           → datos de la pieza y cuántas fotos tiene (también SKU anteriores, PUE-00001)
//   GET /api/pieza?pieza=MAY-00000487&k=ID&foto=0..5 → una foto (van una por una: las 6 juntas no caben en una respuesta)
// "k" es el id del documento en "productos" (aleatorio). Los SKU son consecutivos: con solo el SKU no se entrega nada,
// para que nadie pueda recorrer el inventario. Solo lee, y solo sale lo de la lista de publica(): nunca precio, costo,
// proveedor, existencias ni quién la recibió. La ubicación y las notas de daños sí salen (pedido de la operación).
// Un campo nuevo del producto no sale si no se agrega ahí.
const { fb } = require('../mcp/firebase');
const piezas = require('../public/diseno/piezas.js');

const ID = /^(?!__)[A-Za-z0-9_-]{20,64}$/; // sin barras ni rutas
const ID_FOTO = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_FOTOS = 6;
const MAX_BYTES = 4 * 1000 * 1000; // Vercel no deja responder más de ~4.5 MB

const texto = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');
const anio = v => { const n = parseInt(v, 10); return n >= 1900 && n <= 2100 ? n : null; };

// Los documentos de productosFotos de esta pieza, la portada primero. Solo los suyos ({id} o {id}_{clave})
function fotosDe(id, p) {
  const extras = (Array.isArray(p.fotosExtra) ? p.fotosExtra : []).filter(x => typeof x === 'string' && x.startsWith(id + '_') && ID_FOTO.test(x));
  return [...new Set((p.tieneFoto ? [id] : []).concat(extras))].slice(0, MAX_FOTOS);
}

function autosDe(p) {
  return (Array.isArray(p.aplicaciones) ? p.aplicaciones : []).slice(0, 12).map(a => {
    const desde = anio(a && a.anioDesde), hasta = anio(a && a.anioHasta);
    return { marca: texto(a && a.marca, 60), modelo: texto(a && a.modelo, 80), anios: desde && hasta && desde !== hasta ? desde + ' al ' + hasta : String(desde || hasta || '') };
  }).filter(a => a.marca || a.modelo || a.anios);
}

// Lista blanca: se arma campo por campo, nunca copiando el documento
function publica(id, p) {
  const tipo = piezas.tipoDe(texto(p.tipoPieza));
  const estado = piezas.estadoDe(texto(p.estadoPieza));
  const autos = autosDe(p);
  return {
    sku: p.sku,
    descripcion: texto(p.descripcion, 300),
    tipo: tipo ? (tipo.prefijo === 'OTR' ? texto(p.nombreOtra, 80) || tipo.nombre : tipo.nombre) : '',
    autos,
    compatibilidad: autos.length ? '' : texto(p.compatibilidad, 300),
    lado: texto(p.lado, 60),
    color: texto(p.color, 40),
    ubicacion: texto(p.ubicacion, 60),
    detalle: texto(p.detalle, 500),
    estado: estado ? { clave: estado.clave, nombre: estado.nombre, significado: estado.ayuda } : null,
    // Reservada, entregada, con incidencia o devuelta sin revisar no se ofrece (la etapa, la reserva y ML no salen)
    disponible: piezas.disponible(p),
    fotos: fotosDe(id, p).length
  };
}

// ── Datos ocultos de las fotos ──
// Una foto mandada "como archivo" por WhatsApp se guarda tal cual: puede traer el lugar (GPS), el teléfono, la fecha o
// archivos pegados al final. Al público solo sale la imagen. Si no se entiende el archivo, no sale (null).

// Giro de la cámara (1 a 8): es lo único que se conserva, para que la foto no salga acostada
function giroDe(s) {
  if (s.length < 14 || s.toString('latin1', 0, 6) !== 'Exif\0\0') return 0;
  const t = s.subarray(6), orden = t.toString('latin1', 0, 2);
  if (orden !== 'II' && orden !== 'MM') return 0;
  const n16 = i => (orden === 'II' ? t.readUInt16LE(i) : t.readUInt16BE(i));
  const inicio = orden === 'II' ? t.readUInt32LE(4) : t.readUInt32BE(4);
  if (inicio + 2 > t.length) return 0;
  for (let n = n16(inicio), i = inicio + 2; n > 0 && i + 12 <= t.length; n--, i += 12) {
    if (n16(i) === 0x112) { const v = n16(i + 8); return v >= 1 && v <= 8 ? v : 0; }
  }
  return 0;
}
// Se quedan las partes de la imagen y de su color (JFIF, perfil ICC, Adobe); fuera EXIF, XMP, comentarios y lo demás
function limpiarJpeg(b) {
  const partes = [];
  let giro = 0, hayImagen = false, i = 2;
  while (i + 1 < b.length) {
    const m = b[i + 1];
    if (b[i] !== 0xff || m === 0xff || m === 0) { i++; continue; } // relleno
    if (m === 0xd9) break; // fin de la imagen: lo que venga después no sale
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    if (i + 4 > b.length) break;
    let fin = i + 2 + b.readUInt16BE(i + 2);
    if (fin < i + 4 || fin > b.length) return null;
    const marca = b.toString('latin1', i + 4, Math.min(fin, i + 16));
    if (m === 0xe1) giro = giro || giroDe(b.subarray(i + 4, fin));
    const sirve = m !== 0xfe && (m < 0xe0 || m > 0xef || m === 0xee || (m === 0xe0 && marca.startsWith('JFIF\0')) || (m === 0xe2 && marca.startsWith('ICC_PROFILE\0')));
    if (m === 0xda) { // después de este encabezado van los puntos de la imagen, hasta la siguiente marca
      hayImagen = true;
      while (fin < b.length && !(b[fin] === 0xff && b[fin + 1] !== 0 && !(b[fin + 1] >= 0xd0 && b[fin + 1] <= 0xd7))) fin++;
    }
    if (sirve) partes.push(b.subarray(i, fin));
    i = fin;
  }
  if (!hayImagen) return null;
  // EXIF mínimo con el puro giro
  const exif = giro > 1 ? [Buffer.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, giro, 0, 0, 0, 0, 0, 0])] : [];
  return Buffer.concat([b.subarray(0, 2), ...exif, ...partes, Buffer.from([0xff, 0xd9])]);
}
const PNG_SIRVE = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs', 'bKGD', 'cICP', 'acTL', 'fcTL', 'fdAT']);
function limpiarPng(b) {
  const partes = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length;) {
    const fin = i + 12 + b.readUInt32BE(i), tipo = b.toString('latin1', i + 4, i + 8);
    if (fin > b.length) return null;
    if (PNG_SIRVE.has(tipo)) partes.push(b.subarray(i, fin));
    if (tipo === 'IEND') return Buffer.concat(partes);
    i = fin;
  }
  return null;
}
const WEBP_SIRVE = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
function limpiarWebp(b) {
  const tope = Math.min(b.length, 8 + b.readUInt32LE(4)), partes = [];
  for (let i = 12; i + 8 <= tope;) {
    const largo = b.readUInt32LE(i + 4), fin = i + 8 + largo, tipo = b.toString('latin1', i, i + 4);
    if (fin > tope) return null;
    if (WEBP_SIRVE.has(tipo)) {
      const parte = Buffer.alloc(8 + largo + (largo % 2)); // cada parte ocupa un número par de bytes
      b.copy(parte, 0, i, fin);
      if (tipo === 'VP8X' && largo) parte[8] &= ~0x0c; // ya no hay EXIF ni XMP
      partes.push(parte);
    }
    i = fin + (largo % 2);
  }
  if (!partes.length) return null;
  const cuerpo = Buffer.concat([Buffer.from('WEBP'), ...partes]), cabeza = Buffer.from('RIFF\0\0\0\0');
  cabeza.writeUInt32LE(cuerpo.length, 4);
  return Buffer.concat([cabeza, cuerpo]);
}
// El tipo se decide por lo que trae el archivo, no por lo que dice
function imagenLimpia(b) {
  const firma = (desde, texto) => b.toString('latin1', desde, desde + texto.length) === texto;
  let tipo = '', bytes = null;
  if (firma(0, '\xff\xd8\xff')) { tipo = 'image/jpeg'; bytes = limpiarJpeg(b); }
  else if (firma(0, '\x89PNG\r\n\x1a\n')) { tipo = 'image/png'; bytes = limpiarPng(b); }
  else if (b.length > 12 && firma(0, 'RIFF') && firma(8, 'WEBP')) { tipo = 'image/webp'; bytes = limpiarWebp(b); }
  return bytes ? { tipo, bytes } : null;
}

function responder(res, codigo, cuerpo, cache) {
  res.setHeader('Cache-Control', cache || 'no-store');
  return res.status(codigo).json(cuerpo);
}
// La misma respuesta si no existe, si el SKU no coincide o si los datos vienen mal: no se dice cuál fue
const noEsta = res => responder(res, 404, { ok: false, error: 'No encontramos esta pieza.' });

module.exports = async (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noimageindex');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return responder(res, 405, { ok: false, error: 'Solo se puede consultar.' });
  }
  try {
    const q = req.query || {};
    const { pieza: sku, k: id, foto } = q;
    // Un parámetro repetido llega como lista: tampoco pasa
    if (typeof sku !== 'string' || typeof id !== 'string' || !piezas.SKU_VALIDO.test(sku) || !ID.test(id)) return noEsta(res);
    if (foto !== undefined && !(typeof foto === 'string' && /^[0-5]$/.test(foto))) return noEsta(res);

    const p = await fb().obtener('productos', id);
    if (!p || typeof p.sku !== 'string' || p.sku !== sku) return noEsta(res);

    if (foto === undefined) return responder(res, 200, { ok: true, pieza: publica(id, p) }, 'public, max-age=60, s-maxage=60');

    const docId = fotosDe(id, p)[Number(foto)];
    const d = docId ? await fb().obtener('productosFotos', docId) : null;
    if (!d || (d.productoId && d.productoId !== id)) return noEsta(res);
    const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof d.foto === 'string' ? d.foto : '');
    if (!m) return noEsta(res);
    const imagen = imagenLimpia(Buffer.from(m[1], 'base64'));
    if (!imagen || imagen.bytes.length > MAX_BYTES) return noEsta(res);
    const { bytes } = imagen;
    res.setHeader('Content-Type', imagen.tipo);
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
    return res.status(200).end(bytes);
  } catch (e) {
    console.error('pieza:', e && e.message);
    return responder(res, 500, { ok: false, error: 'No se pudo cargar la pieza. Intenta de nuevo.' });
  }
};
