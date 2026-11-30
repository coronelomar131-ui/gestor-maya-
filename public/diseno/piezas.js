// Recepción de piezas: UNA sola definición de tipos, lados, colores, estado y SKU para la pantalla "Recibir pieza"
// y para Pepito. Si se agrega un tipo de pieza, se agrega aquí y nada más.
(function (raiz) {
  // lados: 'cuatro' (delantero/trasero + izquierdo/derecho) · 'izqder' · 'delatras' · '' (no lleva lado)
  const T = (prefijo, nombre, genero, lados, grupo) => ({ prefijo, nombre, genero, lados, grupo });
  const TIPOS = [
    T('PUE', 'Puerta', 'f', 'cuatro', 'Carrocería'),
    T('COF', 'Cofre', 'm', '', 'Carrocería'),
    T('CAJ', 'Tapa cajuela', 'f', '', 'Carrocería'),
    T('SAL', 'Salpicadera', 'f', 'cuatro', 'Carrocería'),
    T('COS', 'Costado', 'm', 'izqder', 'Carrocería'),
    T('EST', 'Estribo', 'm', 'izqder', 'Carrocería'),
    T('FAS', 'Fascia', 'f', 'delatras', 'Frente y defensas'),
    T('DEF', 'Alma de defensa', 'f', 'delatras', 'Frente y defensas'),
    T('PAR', 'Parrilla', 'f', '', 'Frente y defensas'),
    T('MOL', 'Moldura', 'f', 'cuatro', 'Frente y defensas'),
    T('TOL', 'Tolva', 'f', 'cuatro', 'Frente y defensas'),
    T('FAR', 'Faro', 'm', 'izqder', 'Luces'),
    T('CAL', 'Calavera', 'f', 'izqder', 'Luces'),
    T('NIE', 'Faro de niebla', 'm', 'izqder', 'Luces'),
    T('ESP', 'Espejo', 'm', 'izqder', 'Cristales y espejos'),
    T('CRI', 'Cristal', 'm', 'cuatro', 'Cristales y espejos'),
    T('PBR', 'Parabrisas', 'm', '', 'Cristales y espejos'),
    T('MED', 'Medallón', 'm', '', 'Cristales y espejos'),
    T('RAD', 'Radiador', 'm', '', 'Motor y mecánica'),
    T('CON', 'Condensador', 'm', '', 'Motor y mecánica'),
    T('VEN', 'Motoventilador', 'm', '', 'Motor y mecánica'),
    T('SUS', 'Pieza de suspensión', 'f', 'cuatro', 'Motor y mecánica'),
    T('MEC', 'Pieza de motor', 'f', '', 'Motor y mecánica'),
    T('RIN', 'Rin', 'm', '', 'Llantas y rines'),
    T('ASI', 'Asiento', 'm', 'cuatro', 'Interior'),
    T('TAB', 'Tablero', 'm', '', 'Interior'),
    T('VOL', 'Volante', 'm', '', 'Interior'),
    T('INT', 'Pieza de interior', 'f', 'cuatro', 'Interior'),
    // "Otra": la persona escribe el nombre
    T('OTR', 'Otra pieza', 'f', 'cuatro', 'Otra')
  ];
  // Los valores son los mismos que usa el campo "lado" del inventario
  const LADOS = {
    cuatro: ['Delantero izquierdo', 'Delantero derecho', 'Trasero izquierdo', 'Trasero derecho', 'Delantero', 'Trasero', 'Izquierdo', 'Derecho'],
    izqder: ['Izquierdo', 'Derecho', 'Par (ambos lados)'],
    delatras: ['Delantero', 'Trasero'],
    '': []
  };
  const COLORES = ['Blanco', 'Negro', 'Gris', 'Plata', 'Rojo', 'Azul', 'Verde', 'Amarillo', 'Naranja', 'Café', 'Beige', 'Vino', 'Dorado', 'Sin pintar'];
  // Escala de la operación: A es la mejor, C la peor
  const ESTADOS = [
    { clave: 'A', nombre: 'A · La mejor', ayuda: 'Muy buen estado' },
    { clave: 'B', nombre: 'B · Regular', ayuda: 'Con detalles' },
    { clave: 'C', nombre: 'C · La más dañada', ayuda: 'Daño notable o necesita reparación' }
  ];
  // Avance de la pieza. Publicar en Mercado Libre se hace a mano; aquí solo se marca.
  const ETAPAS = [
    { clave: 'recibida', nombre: 'Recibida' },
    { clave: 'limpia', nombre: 'Limpia' },
    { clave: 'con_fotos', nombre: 'Con fotos' },
    { clave: 'publicada', nombre: 'Publicada' }
  ];
  const limpio = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const sinAcentos = s => limpio(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  // Acepta prefijo ("PUE"), nombre ("puerta") o plural ("puertas"); lo que no reconoce devuelve null
  const tipoDe = v => {
    const q = sinAcentos(v).replace(/^tapa de cajuela/, 'tapa cajuela');
    return q ? TIPOS.find(t => t.prefijo.toLowerCase() === q || [t.nombre, t.nombre + 's', t.nombre + 'es'].some(n => sinAcentos(n) === q)) || null : null;
  };
  const estadoDe = v => ESTADOS.find(e => e.clave === limpio(v).toUpperCase()) || null;

  // El número es único en todo el almacén (no por tipo): se aparta creando skus/{idNumero(n)} antes de guardar la pieza
  const idNumero = n => String(n).padStart(6, '0');
  const skuDe = (prefijo, n) => prefijo + '-' + String(n).padStart(5, '0');

  // Años del carro: "2018", "18", "2011 al 2016", "11 al 16", "2011-16"… → { desde, hasta }. Si no se entiende, null
  function leerAnios(v, hoy = new Date().getFullYear()) {
    const m = /^(?:del? )?(\d{4}|\d{2})(?: ?(?:-|–|\/|al|a) ?(\d{4}|\d{2}))?$/i.exec(limpio(v));
    if (!m) return null;
    const completo = s => (s.length === 4 ? Number(s) : Number(s) + (Number(s) <= (hoy + 2) % 100 ? 2000 : 1900));
    const desde = completo(m[1]), hasta = m[2] ? completo(m[2]) : desde;
    return desde >= 1950 && hasta >= desde && hasta <= hoy + 2 ? { desde, hasta } : null;
  }

  const enGenero = (lado, genero) => (genero === 'f' ? lado.replace(/ero\b/g, 'era').replace(/(Izquierd|Derech|izquierd|derech)o\b/g, '$1a') : lado);
  // d: { prefijo, otra, lado, marca, modelo, anio, color }
  function descripcionDe(d) {
    const t = tipoDe(d.prefijo) || tipoDe('OTR');
    const nombre = t.prefijo === 'OTR' ? limpio(d.otra) || t.nombre : t.nombre;
    const lado = d.lado ? (d.lado === 'Par (ambos lados)' ? '(par)' : enGenero(limpio(d.lado).toLowerCase(), t.genero)) : '';
    const base = [nombre, lado, limpio(d.marca), limpio(d.modelo), limpio(d.anio).replace(/^(\d{4}) ?- ?(\d{4})$/, '$1 al $2')].filter(Boolean).join(' ');
    return base + (limpio(d.color) ? ', color ' + limpio(d.color).toLowerCase() : '');
  }

  const api = { TIPOS, LADOS, COLORES, ESTADOS, ETAPAS, tipoDe, estadoDe, leerAnios, idNumero, skuDe, descripcionDe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.mayaPiezas = api;
})(typeof window !== 'undefined' ? window : globalThis);
