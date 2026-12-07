// Recibir pieza: la lógica sin pantalla (se puede probar con node). Tipos, colores, estado y SKU salen de piezas.js
// (window.mayaPiezas), que también usa Pepito.

const texto = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
export const compacto = s => texto(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]/g, '');
export const esPieza = p => !!(p && p.sku);

// Cómo más le dicen a cada pieza, para que el buscador la encuentre
export const OTROS_NOMBRES = {
  PUE: 'portezuela', COF: 'capo cap', CAJ: 'cajuela quinta puerta porton tapa trasera', SAL: 'guardafango guardabarro aleta', COS: 'lateral cuarto',
  EST: 'estribera', FAS: 'defensa facia parachoques bumper', DEF: 'refuerzo viga defensa', PAR: 'rejilla', MOL: 'bisel cenefa', TOL: 'lodera guardapolvo salpicadera interior',
  FAR: 'optica luz delantera', CAL: 'stop mica luz trasera', NIE: 'exploradora antiniebla', ESP: 'retrovisor', CRI: 'vidrio ventana', PBR: 'cristal delantero vidrio',
  MED: 'cristal trasero vidrio', RAD: 'enfriador', CON: 'aire acondicionado', VEN: 'ventilador abanico', SUS: 'amortiguador horquilla rotula', MEC: 'alternador marcha compresor transmision caja',
  RIN: 'llanta rueda', ASI: 'butaca', TAB: 'instrumentos consola', VOL: 'direccion', INT: 'vestidura panel cinturon bolsa de aire'
};

export const MARCAS = ['Nissan', 'Chevrolet', 'Volkswagen', 'Toyota', 'Kia', 'Mazda', 'Honda', 'Hyundai', 'Ford', 'Dodge', 'Renault', 'Seat', 'Suzuki', 'Jeep', 'Mitsubishi', 'Peugeot', 'MG', 'BMW', 'Mercedes Benz', 'Audi'];
export const MODELOS = {
  Nissan: ['Versa', 'March', 'Sentra', 'Tsuru', 'NP300', 'Kicks', 'X-Trail', 'Altima', 'Tiida', 'Frontier'],
  Chevrolet: ['Aveo', 'Beat', 'Spark', 'Onix', 'Cavalier', 'Trax', 'Sonic', 'Cruze', 'Captiva', 'Silverado'],
  Volkswagen: ['Jetta', 'Vento', 'Polo', 'Gol', 'Virtus', 'Tiguan', 'Taos', 'Golf', 'Saveiro', 'Amarok'],
  Toyota: ['Yaris', 'Corolla', 'Hilux', 'RAV4', 'Camry', 'Avanza', 'Prius', 'Tacoma'],
  Kia: ['Rio', 'Forte', 'Seltos', 'Sportage', 'Soul', 'Sorento'],
  Mazda: ['Mazda 2', 'Mazda 3', 'Mazda 6', 'CX-3', 'CX-30', 'CX-5'],
  Honda: ['City', 'Civic', 'CR-V', 'HR-V', 'Accord', 'Fit', 'BR-V'],
  Hyundai: ['Grand i10', 'Accent', 'Elantra', 'Creta', 'Tucson'],
  Ford: ['Figo', 'Fiesta', 'Focus', 'EcoSport', 'Escape', 'Ranger', 'Lobo', 'Explorer'],
  Dodge: ['Attitude', 'Journey', 'Neon', 'Vision', 'Durango'],
  Renault: ['Kwid', 'Logan', 'Sandero', 'Stepway', 'Duster'],
  Seat: ['Ibiza', 'Leon', 'Toledo', 'Arona', 'Ateca'],
  Suzuki: ['Swift', 'Ignis', 'Ciaz', 'Vitara']
};

// "18" → 2018, "98" → 1998; fuera de rango o incompleto → ''
export function leerAnio(v, hoy = new Date().getFullYear()) {
  const s = texto(v);
  if (!/^(\d{2}|\d{4})$/.test(s)) return '';
  let n = Number(s);
  if (s.length === 2) n += n <= (hoy + 1) % 100 ? 2000 : 1900;
  return n >= 1950 && n <= hoy + 2 ? n : '';
}

// Lo que se va capturando. "id" es el id que tendrá el producto: reintentar nunca crea otra pieza.
export const nuevoBorrador = (id, carro) => Object.assign({
  id, fotos: [], tipo: '', otra: '', lado: null, marca: '', modelo: '', anio: '', anioIA: false, generacion: '', catalogoId: '', carroListo: false, color: '', estado: '', ubicacion: '', detalle: ''
}, carro ? { marca: carro.marca || '', modelo: carro.modelo || '', anio: carro.anio || '', anioIA: !!carro.anioIA, generacion: carro.generacion || '', catalogoId: carro.catalogoId || '', carroListo: true } : {});

export const empezado = b => !!(b && (b.fotos.length || b.tipo));

// Qué falta, en el orden de los pasos
export function pasoPendiente(b, P) {
  const t = b.tipo ? P.tipoDe(b.tipo) : null;
  if (!t || (t.prefijo === 'OTR' && !texto(b.otra))) return 'tipo';
  if (t.lados && b.lado === null) return 'lado';
  if (!b.carroListo) return 'marca';
  if (!b.color) return 'color';
  if (!P.estadoDe(b.estado)) return 'estado';
  return 'revisar';
}

// "Versa" + generación "NG" → "Versa NG" (sin repetirla si el modelo ya la trae)
export const modeloCon = (modelo, generacion) => (texto(generacion) && !(' ' + compactoPalabras(modelo) + ' ').includes(' ' + compactoPalabras(generacion) + ' ') ? [texto(modelo), texto(generacion)].filter(Boolean).join(' ') : texto(modelo));
const compactoPalabras = s => texto(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export const descripcionBorrador = (b, P) => P.descripcionDe({ prefijo: b.tipo, otra: b.otra, lado: b.lado || '', marca: b.marca, modelo: modeloCon(b.modelo, b.generacion), anio: b.anio ? String(b.anio) : '', color: b.color });

// El documento de "productos". "compatibilidad" usa el mismo texto que arma el inventario
export function armarProducto(b, { sku, numero, uid, nombre, ahora, compatibilidadDe }, P) {
  // b.anio: un año (2018) o un rango ("2011-2016")
  const anios = P.leerAnios(b.anio);
  const aplicaciones = b.marca || b.modelo || anios ? [{ marca: texto(b.marca), modelo: texto(b.modelo), anioDesde: anios ? anios.desde : null, anioHasta: anios ? anios.hasta : null }] : [];
  const p = {
    codigo: sku, sku, numeroSku: numero, descripcion: descripcionBorrador(b, P), tipoPieza: b.tipo, lado: b.lado || '', color: b.color,
    estadoPieza: b.estado, condicion: 'Usado', marca: texto(b.marca), aplicaciones, compatibilidad: compatibilidadDe(aplicaciones),
    tipo: 'existencia', stock: 1, stockMin: 0, precio: 0, clase: 'B', ubicacion: texto(b.ubicacion), oem: [], proveedor: '',
    tieneFoto: false, fotoEn: 0, fotosExtra: [],
    etapaPieza: 'recibida', etiquetaPendiente: true, origen: 'recepcion', recibidoEn: ahora, recibidoPor: nombre, recibidoPorUid: uid,
    historial: [{ etapa: 'recibida', fecha: ahora, por: nombre || '', uid: uid || '', nota: 'Recibida en la app', origen: 'app' }]
  };
  // De dónde salieron la generación y los años, si se tomaron del catálogo validado
  if (texto(b.generacion)) p.generacion = texto(b.generacion);
  if (b.catalogoId) p.catalogoId = b.catalogoId;
  // Los años salieron de "según tus piezas anteriores" (la persona los confirmó): la memoria no los cuenta como años escritos
  if (b.anioIA && !b.catalogoId) p.anioMemoria = true;
  if (b.tipo === 'OTR') p.nombreOtra = texto(b.otra);
  if (texto(b.detalle)) p.detalle = texto(b.detalle);
  return p;
}

// Mayor número ya usado en las piezas (por si alguna vez faltara su registro en "skus")
export const mayorEn = productos => (productos || []).reduce((m, p) => Math.max(m, Number(p.numeroSku) || 0), 0);

const sinPermiso = e => !!e && (e.code === 'permission-denied' || /insufficient permissions/i.test(e.message || ''));

// Aparta el número y guarda la pieza y sus fotos en UNA sola transacción: o queda todo o no queda nada.
//   io.mayorRegistrado()            → mayor "numero" de la colección skus (leído del servidor)
//   io.transaccion(async t => …)    → t.get(ref) / t.set(ref, datos)
//   io.leer(ref)                    → snapshot fuera de la transacción
//   io.ref(coleccion, id)           → referencia
//   armar(numero, sku)              → { producto, sku: documento de skus, fotos: [[docId, datos]] }
// Si el producto ya existe (doble toque o reintento) regresa el que está guardado, sin crear otro.
export async function registrarPieza(io, { productoId, prefijo, usados, minimo = 0, armar }, P) {
  const tomados = new Set((usados || []).map(compacto).filter(Boolean));
  let n = Math.max(await io.mayorRegistrado(), minimo) + 1;
  const refPieza = io.ref('productos', productoId);
  for (let intento = 0; intento < 80; intento++) {
    while (tomados.has(compacto(P.skuDe(prefijo, n)))) n++;
    const id = P.idNumero(n), sku = P.skuDe(prefijo, n);
    const refSku = io.ref('skus', id);
    let r;
    try {
      r = await io.transaccion(async t => {
        const ya = await t.get(refPieza);
        if (ya.exists()) return { ya: ya.data() };
        const apartado = await t.get(refSku);
        if (apartado.exists()) return { ocupado: true };
        const d = armar(n, sku);
        t.set(refSku, d.sku);
        t.set(refPieza, d.producto);
        d.fotos.forEach(([docId, datos]) => t.set(io.ref('productosFotos', docId), datos));
        return { nuevo: d.producto };
      });
    } catch (e) {
      if (!sinPermiso(e)) throw e;
      // Con las reglas, intentar escribir un número que otro acaba de tomar también sale como "sin permiso"
      const apartado = await io.leer(refSku);
      if (!apartado.exists()) throw e;
      r = { ocupado: true };
    }
    if (r.ya) return { repetida: true, producto: Object.assign({ id: productoId }, r.ya) };
    if (r.nuevo) return { repetida: false, producto: Object.assign({}, r.nuevo, { id: productoId }) };
    // Chocó con otra persona: el siguiente (y cada varios choques se vuelve a preguntar por el mayor)
    n = intento % 5 === 4 ? Math.max(n + 1, (await io.mayorRegistrado()) + 1) : n + 1;
  }
  throw new Error('No se pudo apartar un número. Toca Guardar otra vez.');
}

export function motivoError(e) {
  const c = String((e && e.code) || ''), m = String((e && e.message) || e || '');
  if (sinPermiso(e)) return { tipo: 'permiso', texto: 'Firebase no dio permiso para guardar. Falta agregar "skus" (o inventario) en las reglas de Firestore. Avisa a Dirección: la guía está en docs/PERMISOS_FIREBASE.md.' };
  if (/unavailable|offline|network|failed to fetch|deadline/i.test(c + ' ' + m)) return { tipo: 'red', texto: 'No hay conexión. Revisa el internet y toca Guardar otra vez; no se va a repetir la pieza.' };
  if (/resource-exhausted|quota/i.test(c + ' ' + m)) return { tipo: 'cupo', texto: 'La base de datos llegó a su límite de uso. Intenta más tarde.' };
  return { tipo: 'otro', texto: 'No se pudo guardar: ' + m };
}
