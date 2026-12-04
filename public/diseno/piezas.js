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
  // Camino de la pieza (proyecto Nenuquito). Publicar en Mercado Libre se hace a mano; aquí se registra y se liga.
  const ETAPAS = [
    { clave: 'recibida', nombre: 'Recibida' },
    { clave: 'etiquetada', nombre: 'Etiquetada' },
    { clave: 'fotos_listas', nombre: 'Fotos listas' },
    { clave: 'validada', nombre: 'Validada' },
    { clave: 'publicada', nombre: 'Publicada' },
    { clave: 'reservada', nombre: 'Reservada' },
    { clave: 'salida', nombre: 'Salida confirmada' }
  ];
  // Rutas aparte del camino normal
  const APARTE = [
    { clave: 'incidencia', nombre: 'Con incidencia' },
    { clave: 'devuelta', nombre: 'Devuelta' }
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
  // SKU permanente: MAY-00000487. No depende del tipo ni cambia nunca. Las piezas con SKU anterior (PUE-00001) lo conservan
  const skuDe = (prefijo, n) => 'MAY-' + String(n).padStart(8, '0');
  const SKU_VALIDO = /^[A-Z]{3}-\d{5,8}$/;

  // Etapa de una pieza, entendiendo los nombres anteriores ("limpia", "con_fotos")
  function etapaDe(p) {
    const e = p && p.etapaPieza;
    if (e === 'con_fotos') return 'fotos_listas';
    if (e === 'limpia') return p.etiquetaPendiente === false ? 'etiquetada' : 'recibida';
    return ETAPAS.concat(APARTE).some(x => x.clave === e) ? e : 'recibida';
  }
  const nombreEtapa = clave => (ETAPAS.concat(APARTE).find(x => x.clave === clave) || {}).nombre || clave;
  // ¿Se puede pasar de una etapa a otra sin motivo? Avanzar sí; publicar exige validada; la salida sale de una pieza
  // etiquetada o más adelante. Regresar, saltarse la validación o salir de incidencia/devuelta es corrección con motivo (solo Dirección).
  function puedePasar(de, a) {
    const orden = ETAPAS.map(x => x.clave);
    if (a === 'incidencia') return de !== 'incidencia';
    if (a === 'devuelta') return de === 'salida';
    const i = orden.indexOf(de), j = orden.indexOf(a);
    if (i < 0 || j < 0 || j <= i) return false;
    if (a === 'publicada') return de === 'validada';
    if (a === 'reservada') return i >= orden.indexOf('etiquetada');
    if (a === 'salida') return i >= orden.indexOf('etiquetada');
    return true;
  }
  // Una pieza reservada, entregada, con incidencia o devuelta (sin revisar) no se puede vender otra vez
  const disponible = p => !!p && !p.archivado && p.tipo !== 'bajo_pedido' && Number(p.stock) > 0 && !['reservada', 'salida', 'incidencia', 'devuelta'].includes(etapaDe(p));

  // Años del carro: "2018", "18", "2011 al 2016", "11 al 16", "2011-16"… → { desde, hasta }. Si no se entiende, null
  function leerAnios(v, hoy = new Date().getFullYear()) {
    const m = /^(?:del? )?(\d{4}|\d{2})(?: ?(?:-|–|\/|al|a) ?(\d{4}|\d{2}))?$/i.exec(limpio(v));
    if (!m) return null;
    const completo = s => (s.length === 4 ? Number(s) : Number(s) + (Number(s) <= (hoy + 2) % 100 ? 2000 : 1900));
    const desde = completo(m[1]), hasta = m[2] ? completo(m[2]) : desde;
    return desde >= 1950 && hasta >= desde && hasta <= hoy + 2 ? { desde, hasta } : null;
  }

  // ── Catálogo de vehículos (colección catalogo_vehiculos) ──
  // { marca, modelo, generacion, alias: [], anioDesde, anioHasta, validado, activo, notas }
  // Devuelve las entradas cuyo modelo, generación o alias aparecen completos en el texto, las más específicas primero.
  // Solo las "validado: true" se pueden usar como dato cierto; si hay cero o varias, hay que preguntar.
  function buscarEnCatalogo(texto, lista, anio) {
    const q = ' ' + sinAcentos(texto).replace(/[^a-z0-9]+/g, ' ') + ' ';
    const esta = t => { const x = sinAcentos(t).replace(/[^a-z0-9]+/g, ' ').trim(); return x && q.includes(' ' + x + ' ') ? x.length : 0; };
    const hallados = (lista || []).filter(v => v && v.activo !== false).map(v => {
      const gen = limpio(v.generacion);
      const alias = Math.max(0, ...[].concat(v.alias || []).map(esta));
      const conGen = gen ? esta(v.modelo + ' ' + gen) : 0;
      const puntos = conGen ? 1000 + conGen : alias ? 500 + alias : esta(v.modelo);
      return { v, puntos };
    }).filter(x => x.puntos && (!anio || !x.v.anioDesde || (anio >= x.v.anioDesde && anio <= (x.v.anioHasta || anio))));
    const mejor = Math.max(0, ...hallados.map(x => x.puntos));
    return hallados.filter(x => x.puntos === mejor).map(x => x.v);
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

  const api = { TIPOS, LADOS, COLORES, ESTADOS, ETAPAS, tipoDe, estadoDe, leerAnios, buscarEnCatalogo, APARTE, SKU_VALIDO, etapaDe, nombreEtapa, puedePasar, disponible, idNumero, skuDe, descripcionDe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.mayaPiezas = api;
})(typeof window !== 'undefined' ? window : globalThis);
