// Acceso a Firebase del servidor MCP. Es el único módulo que toca Firebase; las pruebas lo cambian con usar().
const admin = require('firebase-admin');

// Configuración web pública (la misma de public/index.html); la usa la página de inicio de sesión
const CONFIG_WEB = {
  apiKey: process.env.FIREBASE_WEB_API_KEY || 'AIzaSyCgMRItmi_9_NjEvYmqp8_Bg2K8XqWY4IE',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || 'mayav3-f9d9b.firebaseapp.com',
  projectId: process.env.FIREBASE_PROJECT_ID || 'mayav3-f9d9b'
};

function app() {
  if (!admin.apps.length) {
    const cuenta = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (!cuenta.project_id) throw new Error('Falta la variable FIREBASE_SERVICE_ACCOUNT');
    admin.initializeApp({ credential: admin.credential.cert(cuenta), projectId: cuenta.project_id });
  }
  return admin;
}

const real = {
  async leerColeccion(nombre) {
    const snap = await app().firestore().collection(nombre).get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  },
  async buscarIgual(coleccion, campo, valor, limite) {
    let q = app().firestore().collection(coleccion).where(campo, '==', valor);
    if (limite) q = q.limit(limite);
    const snap = await q.get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  },
  // Documentos con desde <= campo < hasta, los más nuevos primero (consultas puntuales: no se lee la colección entera)
  async rango(coleccion, campo, desde, hasta, limite) {
    const snap = await app().firestore().collection(coleccion).where(campo, '>=', desde).where(campo, '<', hasta).orderBy(campo, 'desc').limit(limite || 50).get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  },
  async obtener(coleccion, id) {
    const snap = await app().firestore().collection(coleccion).doc(id).get();
    return snap.exists ? snap.data() : null;
  },
  async guardar(coleccion, id, datos) {
    await app().firestore().collection(coleccion).doc(id).set(datos);
  },
  async agregar(coleccion, datos) {
    return (await app().firestore().collection(coleccion).add(datos)).id;
  },
  async actualizar(coleccion, id, cambios) {
    await app().firestore().collection(coleccion).doc(id).update(cambios);
  },
  async incrementar(coleccion, id, campo, cantidad) {
    await app().firestore().collection(coleccion).doc(id).update({ [campo]: admin.firestore.FieldValue.increment(cantidad) });
  },
  // Como serverTimestamp() de la app
  marcaTiempo() {
    return admin.firestore.FieldValue.serverTimestamp();
  },
  async borrar(coleccion, id) {
    await app().firestore().collection(coleccion).doc(id).delete();
  },
  // Crea el documento solo si no existe: false si ya estaba (para apartar números sin que se repitan)
  async crear(coleccion, id, datos) {
    try {
      await app().firestore().collection(coleccion).doc(id).create(datos);
      return true;
    } catch (e) {
      if (e.code === 6 || /ALREADY_EXISTS/i.test(e.message || '')) return false;
      throw e;
    }
  },
  // Lee y cambia en una transacción: fn recibe los datos y regresa los cambios (o null para no tocar nada).
  // Regresa los cambios aplicados, o null si no se cambió o el documento no existe.
  async modificar(coleccion, id, fn) {
    const db = app().firestore();
    const ref = db.collection(coleccion).doc(id);
    return db.runTransaction(async t => {
      const snap = await t.get(ref);
      const cambios = snap.exists ? fn(snap.data()) : null;
      if (cambios) t.update(ref, cambios);
      return cambios || null;
    });
  },
  // Lee y escribe UN documento en una transacción (1 lectura + 1 escritura), exista o no: fn recibe los datos (o null si
  // no existe) y regresa el documento completo nuevo (o null para no tocar nada). Regresa lo que se escribió o null.
  async escribir(coleccion, id, fn) {
    const db = app().firestore();
    const ref = db.collection(coleccion).doc(id);
    return db.runTransaction(async t => {
      const snap = await t.get(ref);
      const nuevo = fn(snap.exists ? snap.data() : null);
      if (nuevo) t.set(ref, nuevo);
      return nuevo || null;
    });
  },
  // El documento con el valor más alto de un campo
  async ultimo(coleccion, campo) {
    const snap = await app().firestore().collection(coleccion).orderBy(campo, 'desc').limit(1).get();
    return snap.empty ? null : Object.assign({ id: snap.docs[0].id }, snap.docs[0].data());
  },
  // Documentos con el campo menor que un valor (para borrar lo caducado)
  async anteriores(coleccion, campo, valor) {
    const snap = await app().firestore().collection(coleccion).where(campo, '<', valor).limit(50).get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  },
  // Lee y borra en una transacción: los códigos y refresh tokens sirven una sola vez
  async tomar(coleccion, id) {
    const db = app().firestore();
    const ref = db.collection(coleccion).doc(id);
    return db.runTransaction(async t => {
      const snap = await t.get(ref);
      if (!snap.exists) return null;
      t.delete(ref);
      return snap.data();
    });
  },
  // Marca un campo en una transacción solo si aún no tenía ese valor: evita que dos tareas manden lo mismo dos veces
  async reservar(coleccion, id, campo, valor) {
    const db = app().firestore();
    const ref = db.collection(coleccion).doc(id);
    return db.runTransaction(async t => {
      const snap = await t.get(ref);
      if (snap.exists && snap.data()[campo] === valor) return false;
      t.set(ref, { [campo]: valor }, { merge: true });
      return true;
    });
  },
  // Igual que loadUserProfile() de la app
  async perfil(uid) {
    const snap = await app().firestore().collection('usuarios').where('uid', '==', uid).limit(1).get();
    return snap.empty ? null : snap.docs[0].data();
  },
  // Token de Firebase Auth de la página de inicio de sesión; checkRevoked también rechaza cuentas desactivadas
  async verificarIdToken(idToken) {
    const t = await app().auth().verifyIdToken(idToken, true);
    return { uid: t.uid, email: t.email || '' };
  },
  // Fecha de creación de la cuenta de Firebase Auth en milisegundos (0 si no se puede saber)
  async cuentaCreada(uid) {
    try {
      return Date.parse((await app().auth().getUser(uid)).metadata.creationTime) || 0;
    } catch (e) {
      return 0;
    }
  },
  // Borra hasta max documentos de una colección sin leerlos (para quitar datos que ya no se usan). Regresa cuántos borró
  async vaciar(coleccion, max) {
    const db = app().firestore();
    const refs = (await db.collection(coleccion).listDocuments()).slice(0, max || 500);
    for (let i = 0; i < refs.length; i += 400) {
      const lote = db.batch();
      refs.slice(i, i + 400).forEach(r => lote.delete(r));
      await lote.commit();
    }
    return refs.length;
  },
  async usuarioActivo(uid) {
    try {
      return !(await app().auth().getUser(uid)).disabled;
    } catch (e) {
      return false;
    }
  }
};

let actual = real;

module.exports = {
  CONFIG_WEB,
  fb: () => actual,
  usar: (otro) => { actual = otro || real; }
};
