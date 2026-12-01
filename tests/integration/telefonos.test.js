const request = require('supertest');
const { createTestApp, getTestPool } = require('../helpers/container');
const { resetDb, closeDb } = require('../helpers/db');
const { createBusiness } = require('../helpers/fixtures');
const { loginAdmin } = require('../helpers/sesion');

const app = createTestApp();

// Un negocio puede tener varios números de WhatsApp, calcado del mismo
// invariante que ubicaciones.test.js cubre para direcciones: **un negocio con
// números tiene exactamente uno principal**. El botón flotante del menú
// público toma `phones[0]`, así que "ningún principal" no es neutro: es el
// número que caiga primero en el ORDER BY.
//
// A diferencia de ubicaciones, acá SÍ se puede llegar a cero: no hay
// dirección de respaldo que mostrar siempre, el botón flotante simplemente se
// oculta (como ya pasa hoy cuando `business.whatsapp` está vacío).

async function principalesDe(businessId) {
  const [filas] = await getTestPool().query(
    'SELECT id, number, label, is_primary FROM business_phones WHERE business_id = ? ORDER BY id',
    [businessId]
  );
  return filas;
}

describe('números de WhatsApp de un negocio', () => {
  let business;
  let agent;

  beforeEach(async () => {
    await resetDb();
    business = await createBusiness({
      slug: 'test-telefonos',
      name: 'Test Teléfonos',
      adminEmail: 'admin-tel@test.local',
      adminPassword: 'password-tel-123'
    });

    agent = await loginAdmin(app, { email: business.adminEmail, password: business.adminPassword });
  });

  afterAll(async () => {
    await closeDb();
  });

  test('el primer número queda principal aunque no se pida', async () => {
    const res = await agent.post('/api/phones').send({ number: '573001112233' });
    expect(res.status).toBe(200);

    const filas = await principalesDe(business.businessId);
    expect(filas).toHaveLength(1);
    expect(filas[0].is_primary).toBe(1);
  });

  test('marcar uno nuevo como principal deja exactamente uno', async () => {
    await agent.post('/api/phones').send({ number: '573001112233', label: 'Pedidos' });
    await agent.post('/api/phones').send({ number: '573004445566', label: 'Domicilios', is_primary: true });

    const filas = await principalesDe(business.businessId);
    expect(filas).toHaveLength(2);
    expect(filas.filter((f) => f.is_primary === 1)).toHaveLength(1);
    expect(filas.find((f) => f.is_primary === 1).number).toBe('573004445566');
  });

  test('is_primary como texto "false" NO lo marca principal', async () => {
    await agent.post('/api/phones').send({ number: '573001112233' });
    await agent.post('/api/phones').send({ number: '573004445566', is_primary: 'false' });

    const filas = await principalesDe(business.businessId);
    expect(filas.find((f) => f.number === '573004445566').is_primary).toBe(0);
    expect(filas.find((f) => f.number === '573001112233').is_primary).toBe(1);
  });

  test('quitarle el flag al único principal asciende a otro', async () => {
    const primero = await agent.post('/api/phones').send({ number: '573001112233' });
    await agent.post('/api/phones').send({ number: '573004445566' });

    const res = await agent
      .put('/api/phones/' + primero.body.id)
      .send({ number: '573001112233', is_primary: false });
    expect(res.status).toBe(200);

    const filas = await principalesDe(business.businessId);
    expect(filas.filter((f) => f.is_primary === 1)).toHaveLength(1);
  });

  test('borrar el principal asciende al más antiguo que queda', async () => {
    const primero = await agent.post('/api/phones').send({ number: '573001112233' });
    await agent.post('/api/phones').send({ number: '573004445566' });
    await agent.post('/api/phones').send({ number: '573007778899' });

    const res = await agent.delete('/api/phones/' + primero.body.id);
    expect(res.status).toBe(200);

    const filas = await principalesDe(business.businessId);
    expect(filas).toHaveLength(2);
    expect(filas.filter((f) => f.is_primary === 1)).toHaveLength(1);
    expect(filas.find((f) => f.is_primary === 1).number).toBe('573004445566');
  });

  // A diferencia de ubicaciones, acá sí se puede quedar sin ninguno: no hay
  // dirección que mostrar siempre, el botón flotante ya se oculta hoy cuando
  // no hay número.
  test('se puede borrar el único número', async () => {
    const único = await agent.post('/api/phones').send({ number: '573001112233' });

    const res = await agent.delete('/api/phones/' + único.body.id);
    expect(res.status).toBe(200);

    expect(await principalesDe(business.businessId)).toHaveLength(0);
  });

  test('borrar un id inexistente da 404', async () => {
    await agent.post('/api/phones').send({ number: '573001112233' });

    const res = await agent.delete('/api/phones/999999');
    expect(res.status).toBe(404);
  });

  test('el listado devuelve el principal primero', async () => {
    await agent.post('/api/phones').send({ number: '573001112233' });
    await agent.post('/api/phones').send({ number: '573004445566', is_primary: true });

    const res = await agent.get('/api/phones');
    expect(res.status).toBe(200);
    expect(res.body.phones[0].number).toBe('573004445566');
  });

  test('un número vacío se rechaza', async () => {
    const res = await agent.post('/api/phones').send({ number: '   ' });
    expect(res.status).toBe(400);
  });

  describe('aislamiento entre negocios', () => {
    let otro;
    let telefonoAjeno;

    beforeEach(async () => {
      otro = await createBusiness({
        slug: 'test-telefonos-otro',
        name: 'Test Teléfonos Otro',
        adminEmail: 'admin-tel-otro@test.local',
        adminPassword: 'password-otro-123'
      });

      const agenteAjeno = await loginAdmin(app, {
        email: otro.adminEmail,
        password: otro.adminPassword
      });
      await agenteAjeno.post('/api/phones').send({ number: '573001112233' });
      const res = await agenteAjeno.post('/api/phones').send({ number: '573004445566' });
      telefonoAjeno = res.body.id;
    });

    test('no se puede editar el número de otro negocio', async () => {
      const res = await agent
        .put('/api/phones/' + telefonoAjeno)
        .send({ number: '573009998877', is_primary: true });
      expect(res.status).toBe(404);
    });

    test('no se puede borrar el número de otro negocio', async () => {
      const res = await agent.delete('/api/phones/' + telefonoAjeno);
      expect(res.status).toBe(404);

      expect(await principalesDe(otro.businessId)).toHaveLength(2);
    });

    test('el listado sólo muestra los propios', async () => {
      await agent.post('/api/phones').send({ number: '573005556677' });

      const res = await agent.get('/api/phones');
      expect(res.body.phones).toHaveLength(1);
      expect(res.body.phones[0].number).toBe('573005556677');
    });
  });

  test('sin sesión no se puede tocar nada', async () => {
    const anónimo = request(app);

    expect((await anónimo.get('/api/phones')).status).toBe(401);
    expect((await anónimo.post('/api/phones').send({ number: '573001112233' })).status).toBe(401);
  });
});
