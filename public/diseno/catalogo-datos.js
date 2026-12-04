// Catálogo de vehículos, sin pantalla (se puede probar con node). Colección "catalogo_vehiculos":
// { marca, modelo, generacion, alias: [], anioDesde, anioHasta, validado, activo, notas, historial: [{ fecha, por, cambio }] }
// Reglas: solo Dirección valida y edita; almacén propone (validado: false). Un dato sin validar nunca se usa como cierto
// y los años no se inventan: ante la duda se pregunta.

export const COLECCION = 'catalogo_vehiculos';
export const MAX_HISTORIAL = 60;
const texto = (s, max = 80) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
export const norm = s => texto(s, 500).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

// Los ejemplos que dio el dueño. Entran SIN VALIDAR: Dirección los revisa antes de que se usen.
// Son los mismos (con los mismos ids) que siembra el servidor en mcp/catalogo.js: así no se duplican
export const EJEMPLOS = [
  ['semilla_versa', 'Nissan', 'Versa', 'NG', ['Versa nueva línea'], 2020, 2025],
  ['semilla_aveo', 'Chevrolet', 'Aveo', 'NG', ['Aveo nueva línea'], 2018, 2023],
  ['semilla_k3', 'Kia', 'K3', '', [], 2024, 2026],
  ['semilla_march', 'Nissan', 'March', '', [], 2012, 2025],
  ['semilla_beat', 'Chevrolet', 'Beat', '', [], 2018, 2022]
].map(([id, marca, modelo, generacion, alias, anioDesde, anioHasta]) => ({ id, marca, modelo, generacion, alias, anioDesde, anioHasta, notas: 'Ejemplo del dueño: falta que Dirección lo valide.' }));

export const nombreVehiculo = v => [v.marca, v.modelo, v.generacion].filter(Boolean).join(' ');
export const rangoDe = v => (v.anioDesde ? (v.anioHasta && v.anioHasta !== v.anioDesde ? v.anioDesde + ' al ' + v.anioHasta : String(v.anioDesde)) : v.anioHasta ? String(v.anioHasta) : '');

export function leerFormulario(f, hoy = new Date().getFullYear()) {
  const errores = [];
  const anio = (v, nombre) => {
    const s = texto(v, 10);
    if (!s) return null;
    const n = /^\d{4}$/.test(s) ? Number(s) : 0;
    if (n < 1950 || n > hoy + 2) errores.push(nombre + ': escribe el año con 4 cifras');
    return n || null;
  };
  const datos = {
    marca: texto(f.marca, 40), modelo: texto(f.modelo, 40), generacion: texto(f.generacion, 40),
    alias: Array.from(new Set((Array.isArray(f.alias) ? f.alias : String(f.alias || '').split(/[,;\n]+/)).map(x => texto(x, 40)).filter(Boolean))).slice(0, 12),
    anioDesde: anio(f.anioDesde, 'Desde'), anioHasta: anio(f.anioHasta, 'Hasta'), notas: texto(f.notas, 400)
  };
  if (!datos.marca) errores.push('Escribe la marca');
  if (!datos.modelo) errores.push('Escribe el modelo');
  if (!errores.length && !!datos.anioDesde !== !!datos.anioHasta) errores.push('Pon los dos años (desde y hasta), o ninguno si no se saben');
  if (datos.anioDesde && datos.anioHasta && datos.anioDesde > datos.anioHasta) errores.push('El año "desde" no puede ser mayor que "hasta"');
  return { datos, errores };
}

const clave = v => [v.marca, v.modelo, v.generacion].map(norm).join('|');
export const repetido = (lista, datos, exceptoId) => (lista || []).find(v => v.id !== exceptoId && v.activo !== false && clave(v) === clave(datos) && v.anioDesde === datos.anioDesde && v.anioHasta === datos.anioHasta);

const NOMBRES = { marca: 'marca', modelo: 'modelo', generacion: 'generación', alias: 'otros nombres', anioDesde: 'desde', anioHasta: 'hasta', notas: 'notas' };
const mostrar = v => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v)) || '—';
export const describirCambios = (antes, despues) => Object.keys(NOMBRES).filter(k => mostrar(antes[k]) !== mostrar(despues[k])).map(k => NOMBRES[k] + ': ' + mostrar(antes[k]) + ' → ' + mostrar(despues[k])).join('; ');
const renglon = (v, por, cambio, ahora) => (Array.isArray(v && v.historial) ? v.historial : []).concat({ fecha: ahora, por, cambio }).slice(-MAX_HISTORIAL);

export const esDireccion = u => !!u && u.rol === 'admin';
const falla = m => { throw Object.assign(new Error(m), { esNegocio: true }); };

export function entradaNueva(datos, u, ahora, validada) {
  if (!u || !u.edita) falla('Tu rol no puede proponer vehículos');
  if (validada && !esDireccion(u)) falla('Solo Dirección valida');
  if (validada && !(datos.anioDesde && datos.anioHasta)) falla('Para validarlo faltan los años');
  return Object.assign({}, datos, {
    validado: !!validada, activo: true,
    historial: renglon(null, u.nombre, (validada ? 'Alta validada: ' : 'Propuesta: ') + nombreVehiculo(datos) + (rangoDe(datos) ? ' ' + rangoDe(datos) : ' sin años'), ahora),
    creadoEn: ahora, actualizadoEn: ahora, actualizadoPor: u.nombre
  });
}

// accion: 'editar' | 'validar' | 'quitarValidacion' | 'desactivar' | 'activar'. Regresa los campos que cambian
export function cambioEntrada(actual, accion, datos, u, ahora) {
  if (!esDireccion(u)) falla('Solo Dirección puede validar o cambiar el catálogo');
  const cambios = {};
  let que = '';
  if (accion === 'editar') {
    que = describirCambios(actual, datos);
    if (!que) falla('No cambiaste nada');
    if (actual.validado && !(datos.anioDesde && datos.anioHasta)) falla('Una entrada validada necesita los dos años');
    Object.assign(cambios, datos);
    que = 'Cambió ' + que;
  } else if (accion === 'validar') {
    if (actual.validado) falla('Ya estaba validado');
    if (!(actual.anioDesde && actual.anioHasta)) falla('Para validarlo primero captura los dos años');
    cambios.validado = true;
    que = 'Validado: ' + nombreVehiculo(actual) + ' ' + rangoDe(actual);
  } else if (accion === 'quitarValidacion') {
    cambios.validado = false;
    que = 'Se quitó la validación';
  } else if (accion === 'desactivar' || accion === 'activar') {
    cambios.activo = accion === 'activar';
    que = accion === 'activar' ? 'Se volvió a activar' : 'Se desactivó';
  } else falla('Cambio desconocido');
  return Object.assign(cambios, { historial: renglon(actual, u.nombre, que, ahora), actualizadoEn: ahora, actualizadoPor: u.nombre });
}

// Qué dice el catálogo de un carro. "validas" se pueden usar con un toque; "porValidar" solo avisa que hay una duda
export function sugerencias(lista, marca, modelo, P) {
  if (!texto(modelo)) return { validas: [], porValidar: 0 };
  // El nombre de la entrada debe explicar TODO lo escrito (igual que en el servidor): "Grand March" no es "March"
  const palabras = s => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
  const explica = v => { const hay = new Set([v.marca, v.modelo, v.generacion].concat(v.alias || []).flatMap(palabras)); return palabras(modelo).every(x => hay.has(x)); };
  const deMarca = (lista || []).filter(v => v && v.activo !== false && (!texto(marca) || norm(v.marca) === norm(marca)) && explica(v));
  return {
    validas: P.buscarEnCatalogo(modelo, deMarca.filter(v => v.validado === true && v.anioDesde && v.anioHasta)),
    porValidar: P.buscarEnCatalogo(modelo, deMarca.filter(v => v.validado !== true)).length
  };
}
