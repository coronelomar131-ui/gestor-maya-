// Checador: la foto al checar. El servidor elige el gesto al azar, revisa que lo que llega sea un JPEG de verdad y
// ligero, y saca su huella (queda firmada dentro del registro). Las fotos viven en "checador_fotos", cerrada al
// navegador, y se borran solas al cumplir el plazo. Aquí NO hay reconocimiento de caras: las revisa una persona.
const crypto = require('crypto');

const COLECCION = 'checador_fotos';
const TIPOS_CON_FOTO = ['entrada', 'salida'];
const AVISO = 1; // versión del aviso de privacidad que se acepta antes de la primera foto
const MAXIMO = 48 * 1024; // límite estricto (la pantalla apunta a 20-40 KB)
const MINIMO = 3000;
const POCO_DETALLE = 6000;
const GESTO_FIJO = 10 * 60000; // volver a pedir no cambia el gesto durante este tiempo

const MANOS = ['1 dedo', '2 dedos', '3 dedos', '4 dedos', 'la mano abierta', 'el pulgar arriba', 'el puño cerrado'];
const LUGARES = ['junto a tu oreja izquierda', 'junto a tu oreja derecha', 'arriba de tu cabeza', 'debajo de tu barbilla'];
const GESTOS = [].concat(...MANOS.map(m => LUGARES.map(l => 'Muestra ' + m + ' ' + l)));
const gestoAlAzar = () => crypto.randomInt(GESTOS.length);

const pide = (config, tipo) => !!config.foto && TIPOS_CON_FOTO.includes(tipo);

// Base64 estricto y corto: lo demás ni se decodifica
function bytesDe(texto) {
  if (typeof texto !== 'string' || !texto || texto.length > Math.ceil(MAXIMO / 3) * 4 + 4 || texto.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(texto)) return null;
  return Buffer.from(texto, 'base64');
}
const huellaDeBytes = b => crypto.createHash('sha256').update(b).digest('hex');
const huellaDe = texto => { const b = bytesDe(texto); return b ? huellaDeBytes(b) : ''; };

// ¿Los datos de cámara (marca o modelo)? La pantalla del checador nunca los manda: delatan una foto sacada de otro lado
function traeDatosDeCamara(seg) {
  if (seg.length < 14 || seg.toString('latin1', 0, 6) !== 'Exif\0\0') return false;
  const t = seg.subarray(6), le = t.toString('latin1', 0, 2) === 'II';
  const u16 = i => (le ? t.readUInt16LE(i) : t.readUInt16BE(i));
  const u32 = i => (le ? t.readUInt32LE(i) : t.readUInt32BE(i));
  try {
    const ifd = u32(4), n = u16(ifd);
    for (let i = 0; i < n; i++) { const etiqueta = u16(ifd + 2 + i * 12); if (etiqueta === 0x010f || etiqueta === 0x0110) return true; }
  } catch (e) { return false; }
  return false;
}

// Recorre la estructura del JPEG: encabezados, tablas, tamaño y datos de imagen. No basta con que empiece como JPEG
function leerJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return null;
  let i = 2, ancho = 0, alto = 0, tablasQ = false, tablasH = false, datos = 0, camara = false;
  const imagen = []; // los datos de imagen, sin encabezados ni comentarios
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i + 1] === 0xff) i++;
    const m = b[i + 1];
    if (m === 0xd9) return i + 2 === b.length && ancho && tablasQ && tablasH && datos ? { ancho, alto, datos, camara, imagen: Buffer.concat(imagen) } : null;
    if (m === undefined || m < 0xc0 || (m >= 0xd0 && m <= 0xd8) || i + 4 > b.length) return null;
    const largo = b.readUInt16BE(i + 2), fin = i + 2 + largo;
    if (largo < 2 || fin > b.length) return null;
    // Otros tipos de JPEG (que un navegador no produce) podrían declarar un tamaño gigante y trabar la pantalla
    if (m >= 0xc3 && m <= 0xcf && m !== 0xc4) return null;
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (ancho || largo < 11) return null;
      alto = b.readUInt16BE(i + 5); ancho = b.readUInt16BE(i + 7);
      if (!ancho || !alto) return null;
    } else if (m === 0xdb) tablasQ = true;
    else if (m === 0xc4) tablasH = true;
    else if (m === 0xe1 && traeDatosDeCamara(b.subarray(i + 4, fin))) camara = true;
    i = fin;
    if (m === 0xda) {
      if (!ancho) return null;
      const inicio = i;
      while (i + 1 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const s = b[i + 1];
        if (s === 0x00 || (s >= 0xd0 && s <= 0xd7)) { i += 2; continue; }
        if (s === 0xff) { i++; continue; }
        break; // siguiente marca
      }
      datos += i - inicio;
      let fin2 = i;
      while (fin2 > inicio && b[fin2 - 1] === 0xff) fin2--; // relleno que no cambia la imagen
      imagen.push(b.subarray(inicio, fin2));
    }
  }
  return null;
}

const mala = (mensaje, motivo) => Object.assign(new Error(mensaje), { status: 400, motivo });
const SIN_CAMARA = ' Si tu cámara no funciona, pide a Dirección que registre tu hora a mano.';

// Regresa { base64, huella, imagen, bytes, senales } o lanza el rechazo. "huella" es del archivo completo (va firmada);
// "imagen" es solo de los datos de imagen: cambiarle un comentario o un encabezado no disfraza una foto repetida
function revisar(texto) {
  if (!texto) throw mala('Falta la foto: sin foto no se puede checar.' + SIN_CAMARA, 'sin_foto');
  const b = bytesDe(texto);
  if (!b) throw mala('La foto llegó mal o pesa demasiado. Vuelve a tomarla.', 'foto');
  if (b.length > MAXIMO) throw mala('La foto pesa demasiado. Vuelve a tomarla.', 'foto');
  const j = b.length >= MINIMO ? leerJpeg(b) : null;
  if (!j || Math.min(j.ancho, j.alto) < 160 || Math.max(j.ancho, j.alto) > 1280 || j.datos < MINIMO / 2) throw mala('Eso no es una foto válida. Vuelve a tomarla con buena luz.' + SIN_CAMARA, 'foto');
  const senales = [];
  if (b.length < POCO_DETALLE) senales.push('La foto casi no tiene detalle (puede estar oscura o con la cámara tapada).');
  if (j.camara) senales.push('La foto trae datos de otra cámara: no salió de la pantalla del checador.');
  return { base64: texto, huella: huellaDeBytes(b), imagen: huellaDeBytes(j.imagen), bytes: b.length, senales };
}

const CAMARA_VIRTUAL = /virtual|\bobs\b|manycam|snap ?cam|droidcam|xsplit|ivcam|iriun|epoccam|\bcamo\b|splitcam|avatarify|webcamoid|fake/i;

module.exports = { COLECCION, TIPOS_CON_FOTO, AVISO, MAXIMO, MINIMO, GESTO_FIJO, GESTOS, gestoAlAzar, pide, huellaDe, huellaDeBytes, leerJpeg, revisar, CAMARA_VIRTUAL };
