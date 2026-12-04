// Ficha pública (api/pieza.js): lo que ve quien escanea el QR sin cuenta. Base simulada; no toca Firebase.
const test = require('node:test');
const assert = require('node:assert/strict');
const { usar } = require('./firebase');
const manejar = require('../api/pieza');

const ID = 'Ab3dEf6hIj9lMn2pQr5t';
const OTRO = 'Zz3dEf6hIj9lMn2pQr5t';
// Imágenes mínimas con la forma de verdad (partes y largos), para que pasen la limpieza
const seg = (marca, datos) => { const c = Buffer.from([0xff, marca, 0, 0]); c.writeUInt16BE(datos.length + 2, 2); return Buffer.concat([c, Buffer.from(datos)]); };
const SOI = Buffer.from([0xff, 0xd8]), EOI = Buffer.from([0xff, 0xd9]);
const PUNTOS = Buffer.concat([seg(0xda, [1, 1, 0, 0, 63, 0]), Buffer.from([1, 0xff, 0x00, 2, 0xff, 0xd0, 3])]);
const jpg = (...antes) => Buffer.concat([SOI, ...antes, seg(0xdb, [0, 1, 2]), PUNTOS, EOI]);
const JFIF = seg(0xe0, Buffer.from('JFIF\0\x01\x02'));
const JPG = jpg(JFIF);
const trozo = (tipo, datos) => { const c = Buffer.alloc(8); c.writeUInt32BE(datos.length, 0); c.write(tipo, 4, 'latin1'); return Buffer.concat([c, Buffer.from(datos), Buffer.alloc(4)]); };
const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const png = (...extra) => Buffer.concat([FIRMA_PNG, trozo('IHDR', Buffer.alloc(13)), ...extra, trozo('IDAT', Buffer.from('segunda')), trozo('IEND', Buffer.alloc(0))]);
const chunk = (tipo, datos) => { const c = Buffer.alloc(8); c.write(tipo, 0, 'latin1'); c.writeUInt32LE(datos.length, 4); return Buffer.concat([c, Buffer.from(datos), Buffer.alloc(datos.length % 2)]); };
const webp = (...partes) => { const cuerpo = Buffer.concat([Buffer.from('WEBP'), ...partes]); const c = Buffer.from('RIFF\0\0\0\0'); c.writeUInt32LE(cuerpo.length, 4); return Buffer.concat([c, cuerpo]); };
const dataUrl = (bytes, tipo = 'image/jpeg') => 'data:' + tipo + ';base64,' + bytes.toString('base64');

// Todo lo privado lleva la marca SECRETO para buscarla en las respuestas
const producto = cambios => Object.assign({
  codigo: 'PUE-00001', sku: 'PUE-00001', numeroSku: 1, descripcion: 'Puerta delantera izquierda Nissan Versa 2018, color blanco',
  tipoPieza: 'PUE', lado: 'Delantero izquierdo', color: 'Blanco', estadoPieza: 'B', marca: 'Nissan',
  aplicaciones: [{ marca: 'Nissan', modelo: 'Versa', anioDesde: 2015, anioHasta: 2018, nota: 'SECRETO-app' }],
  compatibilidad: 'Nissan Versa 2015-2018', tipo: 'existencia', stock: 1, stockMin: 987001, precio: 987002, costoRef: 987003,
  costo: 987004, proveedor: 'SECRETO-proveedor', ubicacion: 'Anaquel B-3', detalle: 'Rayón chico', notas: 'SECRETO-nota',
  clase: 'SECRETO-clase', oem: ['SECRETO-oem'], etapaPieza: 'SECRETO-etapa', origen: 'SECRETO-origen', etiquetaPendiente: true,
  recibidoEn: 1790000000000, recibidoPor: 'SECRETO-persona', recibidoPorUid: 'SECRETO-uid', updatedBy: 'SECRETO-uid2',
  createdAt: 'SECRETO-fecha', updatedAt: 'SECRETO-fecha2', tieneFoto: true, fotoEn: 1, fotosExtra: [ID + '_b'],
  campoNuevo: 'SECRETO-futuro'
}, cambios);

// Solo existe "obtener": cualquier escritura o lectura de colecciones enteras truena la prueba
function base(docs) {
  const lecturas = [];
  usar({
    async obtener(col, id) {
      lecturas.push(col + '/' + id);
      const d = docs[col + '/' + id];
      return d ? structuredClone(d) : null;
    }
  });
  return lecturas;
}
const normal = cambios => base({
  ['productos/' + ID]: producto(cambios),
  ['productosFotos/' + ID]: { productoId: ID, foto: dataUrl(JPG), updatedBy: 'SECRETO-uid' },
  ['productosFotos/' + ID + '_b']: { productoId: ID, foto: dataUrl(png(), 'image/png') }
});

async function pedir(query, method = 'GET') {
  const r = { codigo: 0, cabeceras: {}, cuerpo: undefined };
  const res = {
    setHeader: (k, v) => { r.cabeceras[k.toLowerCase()] = v; },
    status(c) { r.codigo = c; return this; },
    json(o) { r.cuerpo = o; return this; },
    end(b) { r.cuerpo = b; return this; }
  };
  await manejar({ method, query }, res);
  return r;
}
const bien = { pieza: 'PUE-00001', k: ID };

test.after(() => usar(null));

test('sin sesión entrega solo la lista blanca de campos', async () => {
  const lecturas = normal();
  const r = await pedir(bien);
  assert.equal(r.codigo, 200);
  assert.deepEqual(r.cuerpo, {
    ok: true,
    pieza: {
      sku: 'PUE-00001', descripcion: 'Puerta delantera izquierda Nissan Versa 2018, color blanco', tipo: 'Puerta',
      autos: [{ marca: 'Nissan', modelo: 'Versa', anios: '2015 al 2018' }], compatibilidad: '', lado: 'Delantero izquierdo', color: 'Blanco', ubicacion: 'Anaquel B-3', detalle: 'Rayón chico',
      estado: { clave: 'B', nombre: 'B · Regular', significado: 'Con detalles' }, disponible: true, fotos: 2
    }
  });
  assert.doesNotMatch(JSON.stringify(r.cuerpo), /SECRETO|98700|1790000000000/);
  assert.equal(JSON.stringify(r.cuerpo).includes(ID), false);
  assert.deepEqual(lecturas, ['productos/' + ID]);
});

test('cabeceras: caché corta, sin buscadores', async () => {
  normal();
  const r = await pedir(bien);
  assert.equal(r.cabeceras['cache-control'], 'public, max-age=60, s-maxage=60');
  assert.match(r.cabeceras['x-robots-tag'], /noindex/);
  assert.equal(r.cabeceras['x-content-type-options'], 'nosniff');
  assert.equal(r.cabeceras['access-control-allow-origin'], undefined);
});

test('con solo el SKU o parámetros mal formados no se lee nada', async () => {
  const lecturas = normal();
  const malos = [
    {}, { pieza: 'PUE-00001' }, { k: ID }, { pieza: 'PUE-00001', k: '' }, { pieza: '', k: ID },
    { pieza: 'PUE-00001', k: 'corto' }, { pieza: 'PUE-00001', k: 'a'.repeat(65) },
    { pieza: 'PUE-00001', k: ID + '/x/y' }, { pieza: 'PUE-00001', k: '../usuarios/aaaaaaaaaaaaaaaaaaaa' }, { pieza: 'PUE-00001', k: '__reservado_de_firestore__' },
    { pieza: 'PUE-00001', k: [ID, ID] }, { pieza: ['PUE-00001'], k: ID }, { pieza: 'pue-00001', k: ID }, { pieza: 'PUE-00001 ', k: ID },
    { pieza: 'PUE-1', k: ID }, { pieza: '../PUE-00001', k: ID }, { pieza: 'PUE-00001', k: { a: 1 } },
    { ...bien, foto: '6' }, { ...bien, foto: '-1' }, { ...bien, foto: '' }, { ...bien, foto: '00' }, { ...bien, foto: ['0', '1'] }, { ...bien, foto: '../x' }
  ];
  for (const q of malos) assert.equal((await pedir(q)).codigo, 404, JSON.stringify(q));
  assert.deepEqual(lecturas, []);
});

test('no existe, SKU que no coincide y producto sin SKU responden exactamente igual', async () => {
  normal();
  const noExiste = await pedir({ pieza: 'PUE-00001', k: OTRO });
  const noCoincide = await pedir({ pieza: 'PUE-00002', k: ID });
  const fotoNoCoincide = await pedir({ pieza: 'PUE-00002', k: ID, foto: '0' });
  base({ ['productos/' + ID]: producto({ sku: undefined }) });
  const sinSku = await pedir(bien);
  base({ ['productos/' + ID]: producto({ sku: '' }) });
  const skuVacio = await pedir(bien);
  for (const r of [noCoincide, fotoNoCoincide, sinSku, skuVacio]) assert.deepEqual(r, noExiste);
  assert.equal(noExiste.codigo, 404);
  assert.equal(noExiste.cabeceras['cache-control'], 'no-store');
});

test('archivada, sin existencia o bajo pedido: solo "no disponible", sin decir por qué', async () => {
  for (const cambios of [{ archivado: true, motivoArchivo: 'SECRETO' }, { stock: 0 }, { stock: -1 }, { stock: undefined }, { tipo: 'bajo_pedido' }]) {
    normal(cambios);
    const r = await pedir(bien);
    assert.equal(r.cuerpo.pieza.disponible, false, JSON.stringify(cambios));
    assert.doesNotMatch(JSON.stringify(r.cuerpo), /SECRETO|archiv|stock/i);
  }
});

test('otra pieza, sin estado, sin aplicaciones y datos raros', async () => {
  normal({ tipoPieza: 'OTR', nombreOtra: 'Spoiler', estadoPieza: 'Z', aplicaciones: 'x', compatibilidad: 'Tsuru', color: { privado: 'SECRETO' }, lado: ['SECRETO'], descripcion: 'x'.repeat(5000), fotosExtra: null, tieneFoto: false });
  const p = (await pedir(bien)).cuerpo.pieza;
  assert.equal(p.tipo, 'Spoiler');
  assert.equal(p.estado, null);
  assert.deepEqual(p.autos, []);
  assert.equal(p.compatibilidad, 'Tsuru');
  assert.equal(p.color, '');
  assert.equal(p.lado, '');
  assert.equal(p.descripcion.length, 300);
  assert.equal(p.fotos, 0);
});

test('las fotos salen una por una, como imagen, con dos lecturas', async () => {
  const lecturas = normal();
  const a = await pedir({ ...bien, foto: '0' });
  assert.equal(a.codigo, 200);
  assert.equal(a.cabeceras['content-type'], 'image/jpeg');
  assert.equal(a.cabeceras['cache-control'], 'public, max-age=300, s-maxage=300');
  assert.match(a.cabeceras['x-robots-tag'], /noindex/);
  assert.deepEqual(a.cuerpo, JPG);
  assert.deepEqual(lecturas, ['productos/' + ID, 'productosFotos/' + ID]);
  const b = await pedir({ ...bien, foto: '1' });
  assert.equal(b.cabeceras['content-type'], 'image/png');
  assert.deepEqual(b.cuerpo, png());
  assert.equal((await pedir({ ...bien, foto: '2' })).codigo, 404);
});

test('nunca se entrega una foto de otra pieza', async () => {
  const docs = {
    ['productos/' + ID]: producto({ tieneFoto: false, fotosExtra: [OTRO, OTRO + '_a', ID + '_x/../y', 7, ID + '_ajena'] }),
    ['productosFotos/' + OTRO]: { productoId: OTRO, foto: dataUrl(JPG) },
    ['productosFotos/' + ID + '_ajena']: { productoId: OTRO, foto: dataUrl(JPG) }
  };
  const lecturas = base(docs);
  assert.equal((await pedir(bien)).cuerpo.pieza.fotos, 1);
  assert.equal((await pedir({ ...bien, foto: '0' })).codigo, 404);
  assert.equal(lecturas.some(l => l.includes(OTRO)), false);
});

test('una foto que no es imagen o pasa del límite no sale', async () => {
  const malas = ['https://ejemplo.com/a.jpg', 'data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,<x>', dataUrl(jpg(...Array.from({ length: 62 }, () => seg(0xdb, Buffer.alloc(65533))))), dataUrl(Buffer.from('<html>no soy foto</html>')),
    dataUrl(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1])), dataUrl(Buffer.concat([SOI, seg(0xe1, Buffer.from('SECRETO')), EOI])), dataUrl(Buffer.concat([FIRMA_PNG, Buffer.from('cortado')]), 'image/png'), 42];
  for (const foto of malas) {
    base({ ['productos/' + ID]: producto(), ['productosFotos/' + ID]: { productoId: ID, foto } });
    assert.equal((await pedir({ ...bien, foto: '0' })).codigo, 404, String(foto).slice(0, 40));
  }
});

async function fotoPublica(bytes, tipo) {
  base({ ['productos/' + ID]: producto(), ['productosFotos/' + ID]: { productoId: ID, foto: dataUrl(bytes, tipo) } });
  return pedir({ ...bien, foto: '0' });
}

test('las fotos salen sin datos ocultos (lugar, teléfono, comentarios, archivos pegados)', async () => {
  // EXIF con giro 6 y, después, el "lugar" y el "teléfono"
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('SECRETO-gps SECRETO-telefono')]);
  const sucia = Buffer.concat([jpg(JFIF, seg(0xe1, exif), seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0SECRETO-xmp')),
    seg(0xed, Buffer.from('SECRETO-iptc')), seg(0xfe, Buffer.from('SECRETO-comentario')), seg(0xe2, Buffer.from('MPF\0SECRETO-mpf')), seg(0xe2, Buffer.from('ICC_PROFILE\0color'))), Buffer.from('SECRETO-video-pegado')]);
  const r = await fotoPublica(sucia);
  assert.equal(r.codigo, 200);
  assert.doesNotMatch(r.cuerpo.toString('latin1'), /SECRETO/);
  assert.ok(r.cuerpo.includes(JFIF) && r.cuerpo.includes('ICC_PROFILE') && r.cuerpo.includes(PUNTOS));
  assert.deepEqual(r.cuerpo.subarray(-2), EOI);
  // Del EXIF se conserva solo el giro
  assert.equal(r.cuerpo.readUInt16BE(2), 0xffe1);
  assert.equal(r.cuerpo.readUInt16BE(4), 34);
  assert.equal(r.cuerpo[31], 6);
  assert.equal(r.cabeceras['content-length'], r.cuerpo.length);
  // Limpiar una foto ya limpia no la cambia
  assert.deepEqual((await fotoPublica(r.cuerpo)).cuerpo, r.cuerpo);

  const p = await fotoPublica(Buffer.concat([png(trozo('eXIf', Buffer.from('SECRETO')), trozo('tEXt', Buffer.from('SECRETO'))), Buffer.from('SECRETO')]), 'image/png');
  assert.deepEqual(p.cuerpo, png());

  const w = await fotoPublica(webp(chunk('VP8X', Buffer.from([0x0c, 0, 0, 0, 1, 0, 0, 1, 0, 0])), chunk('VP8 ', Buffer.from('puntos!')), chunk('EXIF', Buffer.from('SECRETO')), chunk('XMP ', Buffer.from('SECRETO'))), 'image/webp');
  assert.equal(w.cabeceras['content-type'], 'image/webp');
  assert.deepEqual(w.cuerpo, webp(chunk('VP8X', Buffer.from([0, 0, 0, 0, 1, 0, 0, 1, 0, 0])), chunk('VP8 ', Buffer.from('puntos!'))));
});

test('como mucho 6 fotos', async () => {
  normal({ fotosExtra: Array.from({ length: 20 }, (x, i) => ID + '_' + i) });
  assert.equal((await pedir(bien)).cuerpo.pieza.fotos, 6);
});

test('solo GET', async () => {
  const lecturas = normal();
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const r = await pedir(bien, m);
    assert.equal(r.codigo, 405, m);
    assert.equal(r.cabeceras.allow, 'GET');
  }
  assert.deepEqual(lecturas, []);
});

test('un error de la base no cuenta detalles', async t => {
  t.mock.method(console, 'error', () => {});
  usar({ async obtener() { throw new Error('SECRETO: credencial de servicio inválida'); } });
  const r = await pedir(bien);
  assert.equal(r.codigo, 500);
  assert.equal(r.cabeceras['cache-control'], 'no-store');
  assert.doesNotMatch(JSON.stringify(r.cuerpo), /SECRETO|credencial/);
});

test('el QR de la etiqueta lleva el id solo si la pieza tiene SKU, y api/pieza.js acepta los dos tipos de id', async () => {
  const { enlaceDe, datosEtiqueta } = await import('../public/diseno/etiquetas.js');
  const P = require('../public/diseno/piezas.js');
  const dePepito = 'pz_0123456789abcdef0123';
  for (const id of [ID, dePepito]) {
    const d = datosEtiqueta(producto({ id }), P);
    assert.equal(d.k, id);
    assert.equal(enlaceDe(d.sku, 'https://x.mx', d.k), 'https://x.mx/?pieza=PUE-00001&k=' + id);
    base({ ['productos/' + id]: producto() });
    assert.equal((await pedir({ pieza: 'PUE-00001', k: id })).codigo, 200);
  }
  assert.equal(datosEtiqueta(producto({ id: ID, sku: '' }), P).k, '');
  assert.equal(datosEtiqueta(producto({ id: 'corto' }), P).k, '');
  assert.equal(enlaceDe('PUE-00001', 'https://x.mx', ''), 'https://x.mx/?pieza=PUE-00001');
});

test('SKU nuevo MAY- de 8 dígitos; apartada, con incidencia o devuelta no está disponible y no salen datos nuevos', async () => {
  const privado = { ml: { itemId: 'SECRETO-ml', permalink: 'SECRETO-link' }, reserva: { orden: 'SECRETO-orden', origen: 'ml' }, historial: [{ etapa: 'recibida', por: 'SECRETO-quien' }],
    incidencia: { motivo: 'SECRETO-motivo' }, catalogoId: 'SECRETO-cat', mlOrdenes: ['SECRETO-o'], salidaPor: 'SECRETO-s' };
  for (const [etapaPieza, disponible] of [['publicada', true], ['con_fotos', true], ['reservada', false], ['salida', false], ['incidencia', false], ['devuelta', false]]) {
    normal(Object.assign({ sku: 'MAY-00000487', codigo: 'MAY-00000487', etapaPieza }, privado));
    const r = await pedir({ pieza: 'MAY-00000487', k: ID });
    assert.equal(r.codigo, 200);
    assert.equal(r.cuerpo.pieza.disponible, disponible, etapaPieza);
    assert.doesNotMatch(JSON.stringify(r.cuerpo), /SECRETO|etapa|reserva|incidencia/);
  }
  assert.equal((await pedir({ pieza: 'MAY-000004870', k: ID })).codigo, 404);
});
