// Pruebas rápidas: arranca el servidor y revisa los endpoints principales.
const assert = require('assert');
const app = require('./server');
const srv = app.listen(0, async () => {
  const base = `http://localhost:${srv.address().port}`;
  const get = async (u) => (await fetch(base + u)).json();
  const post = async (u, b) => { const r = await fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  try {
    let r = await get('/api/perfumes');
    assert.equal(r.total, 13); assert.equal(r.perfumes.length, 13);
    r = await get('/api/perfumes?genero=hombre&orden=precio-menor');
    assert.ok(r.total >= 5); assert.ok(r.perfumes[0].precio <= r.perfumes[1].precio);
    r = await get('/api/perfumes?q=vainilla'); assert.ok(r.total >= 3);
    r = await get('/api/perfumes?q=ambar&nicho=true'); assert.ok(r.perfumes.every((p) => p.esNicho));
    r = await get('/api/perfumes?oferta=true'); assert.ok(r.perfumes.every((p) => p.descuento > 0));
    r = await get('/api/perfumes?limite=5&pagina=3'); assert.equal(r.perfumes.length, 3); assert.equal(r.paginas, 3);
    r = await get('/api/perfumes/lattafa-khamrah'); assert.equal(r.precio, 980); assert.ok(r.imagenUrl.endsWith('perfume-khamrah.jpg'));
    r = await get('/api/perfumes/afnan-9pm'); assert.equal(r.precio, 1097); // 1290 -15 %
    r = await get('/api/perfumes/lattafa-khamrah/similares'); assert.ok(r.total > 0);
    assert.equal((await fetch(base + '/img/perfume-khamrah.jpg')).status, 200);
    assert.equal((await fetch(base + '/api/perfumes/no-existe')).status, 404);
    r = await get('/api/destacados'); assert.ok(r.novedades.length && r.ofertas.length);
    r = await get('/api/marcas'); assert.ok(r.find((m) => m.nombre === 'Valentino').cantidad === 4);
    // pedido: Khamrah 100ml x2 = 1960; cupón AROMA10 = -196; envío gratis < 2500 => 99
    let p = await post('/api/pedidos', { correo: 'a@b.com', items: [{ perfumeId: 'lattafa-khamrah', ml: 100, cantidad: 2 }], cupon: 'aroma10' });
    assert.equal(p.status, 201); assert.equal(p.body.subtotal, 1960); assert.equal(p.body.descuento, 196); assert.equal(p.body.envio.costo, 99); assert.equal(p.body.total, 1863);
    assert.equal((await get('/api/pedidos/' + p.body.id)).id, p.body.id);
    assert.equal((await get('/api/pedidos?correo=a@b.com')).total, 1);
    p = await post('/api/pedidos', { correo: 'a@b.com', items: [{ perfumeId: 'tom-ford-oud-wood', ml: 50, cantidad: 1 }] }); assert.equal(p.status, 409);
    p = await post('/api/pedidos', { correo: 'x', items: [] }); assert.equal(p.status, 400);
    p = await post('/api/perfumes/lattafa-yara/resenas', { nombre: 'Ana', calificacion: 5, comentario: 'Delicioso' }); assert.equal(p.status, 201);
    p = await post('/api/cupones/validar', { codigo: 'NOPE' }); assert.equal(p.status, 404);
    r = await get('/api/museos'); assert.ok(Array.isArray(r) && r.length >= 10 && r[0].nombre);
    r = await get('/api/museos?categoria=Arte'); assert.ok(r.length > 0 && r.every((m) => m.categoria === 'Arte'));
    assert.equal((await fetch(base + '/api/museos/9999')).status, 404);
    console.log('TODAS LAS PRUEBAS OK');
  } catch (e) { console.error('FALLÓ:', e.message); process.exitCode = 1; }
  srv.close();
});
