/**
 * E2E (app completa + base de pruebas): EPP y equipos.
 */
import {
  Employee,
  EmployeeArea,
  EmployeePosition,
} from '../../src/employees/entities/index.js';
import { Equipment } from '../../src/equipments/entities/index.js';
import { Genre } from '../../src/genres/entities/genre.entity.js';
import { createE2eApp, type E2eApp } from './e2e-app.js';
import { EPP_USER_EMAILS } from '../../src/epps/epp-access.js';
import { countMatching, recordQueries } from './query-recorder.js';

// PNG de 1x1 como firma (data URL, como la manda el UI).
const SIGNATURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('E2E: EPP y equipos', () => {
  let e2e: E2eApp;
  let employee: Employee;
  let employeeColombia: Employee;
  let casco: Equipment;
  let equipoColombia: Equipment;
  // Las entregas las registra el correo de EPP (no administrador).
  let eppUser: string;

  beforeAll(async () => {
    e2e = await createE2eApp();
    eppUser = await e2e.sessionsFor.eppUser();
    const repo = <T>(entity: new () => T) =>
      e2e.dataSource.getRepository(entity);
    const { tepotzotlan, manizales } = e2e.base.plants;

    const area = await repo(EmployeeArea).save({ name: 'Producción' });
    const position = await repo(EmployeePosition).save({ name: 'Operador' });
    const gender = await repo(Genre).save({ name: 'Femenino' });
    employee = await repo(Employee).save({
      code: 123,
      name: 'Ana Pérez',
      area,
      position,
      gender,
      manufacturingPlants: [tepotzotlan],
    });
    employeeColombia = await repo(Employee).save({
      code: 456,
      name: 'Luis Gómez',
      area,
      position,
      gender,
      manufacturingPlants: [manizales],
    });
    casco = await repo(Equipment).save({
      name: 'Casco',
      deliveryFrequency: 30,
      manufacturingPlant: tepotzotlan,
      createdBy: e2e.base.users.admin,
    });
    equipoColombia = await repo(Equipment).save({
      name: 'Guantes',
      manufacturingPlant: manizales,
      createdBy: e2e.base.users.admin,
    });
  });

  afterAll(() => e2e?.close());

  const delivery = (employeeId: number, equipmentId: number) => ({
    employeeId,
    signature: SIGNATURE,
    equipments: [{ id: equipmentId, quantity: 1, observations: 'talla M' }],
  });

  it('registra una entrega y aparece en la lista paginada de la planta', async () => {
    await e2e
      .call('post', '/epps', eppUser)
      .send(delivery(employee.id, casco.id))
      .expect(201, { message: 'EPP created successfully' });

    const res = await e2e
      .call('get', '/epps?manufacturingPlantId=1&page=1&limit=10', eppUser)
      .expect(200);

    expect(res.body.count).toBe(1);
    expect(res.body.data[0]).toMatchObject({ name: 'Ana Pérez' });
    expect(res.body.data[0].epps[0].equipments[0]).toMatchObject({
      quantity: 1,
      observations: 'talla M',
    });
  });

  it('con withHistory=false la lista no trae historial; se pide por colaborador', async () => {
    const list = await e2e
      .call(
        'get',
        '/epps?manufacturingPlantId=1&page=1&limit=10&withHistory=false',
        eppUser,
      )
      .expect(200);

    expect(list.body.count).toBe(1);
    expect(list.body.data[0]).toMatchObject({
      id: employee.id,
      name: 'Ana Pérez',
      position: { name: 'Operador' },
      area: { name: 'Producción' },
    });
    expect(list.body.data[0]).not.toHaveProperty('epps');

    const history = await e2e
      .call(
        'get',
        `/epps/employees/${employee.id}/history?manufacturingPlantId=1`,
        eppUser,
      )
      .expect(200);

    expect(history.body).toEqual([
      {
        id: expect.any(Number),
        // Mismo formato que tenía el historial dentro de la lista.
        deliveryDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        observations: 'talla M',
        equipment: { id: casco.id, name: 'Casco' },
        signature: SIGNATURE,
        // La registró el correo de EPP (ver sessionsFor.eppUser).
        createBy: { id: expect.any(Number), name: EPP_USER_EMAILS[0] },
      },
    ]);
  });

  // La página sale en una consulta con LIMIT/OFFSET: antes, skip/take con el
  // join de planta agregaba un SELECT DISTINCT sobre todos los empleados.
  it('la lista pagina sin repetir ni saltar empleados y sin la consulta DISTINCT', async () => {
    const repo = e2e.dataSource.getRepository(Employee);
    const { tepotzotlan, manizales } = e2e.base.plants;
    // Uno en dos plantas: con un join de planta podría salir repetido.
    const extra = await repo.save([
      {
        code: 901,
        name: 'Beto Ruiz',
        manufacturingPlants: [tepotzotlan, manizales],
      },
      { code: 902, name: 'Carla Díaz', manufacturingPlants: [tepotzotlan] },
    ]);
    try {
      for (const { id } of extra)
        await e2e
          .call('post', '/epps', eppUser)
          .send(delivery(id, casco.id))
          .expect(201);

      const ids: number[] = [];
      let queries: string[] = [];
      for (let page = 1; page <= 4; page++) {
        let body: { count: number; data: { id: number }[] };
        const recorded = await recordQueries(async () => {
          ({ body } = await e2e
            .call(
              'get',
              `/epps?manufacturingPlantId=1&page=${page}&limit=1&withHistory=false`,
              eppUser,
            )
            .expect(200));
        });
        if (page === 1) queries = recorded;
        expect(body.count).toBe(3);
        ids.push(...body.data.map(({ id }) => id));
      }

      // Por nombre: Ana, Beto, Carla; la página 4 viene vacía.
      expect(ids).toEqual([employee.id, extra[0].id, extra[1].id]);
      expect(countMatching(queries, /"distinctAlias"/)).toBe(0);
      expect(countMatching(queries, /FROM "employee"/i)).toBe(2);
    } finally {
      await repo.update(
        extra.map(({ id }) => id),
        { isActive: false },
      );
    }
  });

  it('recién entregado: la frecuencia indica cuándo se puede volver a entregar', async () => {
    const res = await e2e
      .call(
        'get',
        `/epps/validate-delivery-frequency?equipmentId=${casco.id}&employeeId=${employee.id}`,
        eppUser,
      )
      .expect(200);

    expect(res.body.canDeliver).toBe(false);
    expect(res.body.message).toMatch(/Faltan \d+ día\(s\)/);
  });

  it('una entrega de varios equipos no consulta ni guarda uno por uno', async () => {
    const repo = <T>(entity: new () => T) =>
      e2e.dataSource.getRepository(entity);
    const { tepotzotlan } = e2e.base.plants;
    const other = await repo(Employee).save({
      code: 789,
      name: 'Eva Ruiz',
      area: employee.area,
      position: employee.position,
      gender: employee.gender,
      manufacturingPlants: [tepotzotlan],
    });
    const [lentes, botas] = await repo(Equipment).save([
      {
        name: 'Lentes',
        deliveryFrequency: 60,
        manufacturingPlant: tepotzotlan,
        createdBy: e2e.base.users.admin,
      },
      {
        name: 'Botas',
        manufacturingPlant: tepotzotlan,
        createdBy: e2e.base.users.admin,
      },
    ]);
    await e2e
      .call('post', '/epps', eppUser)
      .send(delivery(other.id, casco.id))
      .expect(201);

    const queries = await recordQueries(() =>
      e2e
        .call('post', '/epps', eppUser)
        .send({
          employeeId: other.id,
          signature: SIGNATURE,
          equipments: [casco, lentes, botas].map(({ id }) => ({
            id,
            quantity: 1,
            observations: '',
          })),
        })
        .expect(201),
    );

    // Antes: 2 consultas por equipo, otras 2-3 por cada uno con frecuencia y
    // un INSERT por renglón.
    expect(countMatching(queries, /^INSERT INTO "epp_equipment"/)).toBe(1);
    expect(countMatching(queries, /FROM "equipment"/)).toBe(1);
    expect(countMatching(queries, /FROM "epp_equipment"/)).toBe(1);
    // El casco se entregó hace un momento (frecuencia de 30 días): fuera de
    // rango. Los lentes nunca se entregaron; las botas no tienen frecuencia.
    const rows = await e2e.dataSource.query(
      `SELECT h."equipmentId" AS id, h."outOfRangeDelivery" AS out
         FROM epp_equipment h JOIN epp ON epp.id = h."eppId"
        WHERE epp."employeeId" = $1 ORDER BY h.id`,
      [other.id],
    );
    expect(rows).toEqual([
      { id: casco.id, out: false },
      { id: casco.id, out: true },
      { id: lentes.id, out: false },
      { id: botas.id, out: false },
    ]);

    // Fuera del resto del archivo: las listas esperan solo sus datos.
    await e2e.dataSource.query(
      `DELETE FROM epp_equipment WHERE "eppId" IN
         (SELECT id FROM epp WHERE "employeeId" = $1)`,
      [other.id],
    );
    await e2e.dataSource.query('DELETE FROM epp WHERE "employeeId" = $1', [
      other.id,
    ]);
    await repo(Equipment).delete([lentes.id, botas.id]);
    await repo(Employee).remove(other);
  });

  it('descarga el formato de EPP del empleado (Excel)', async () => {
    const res = await e2e
      .call(
        'get',
        `/epps/download/file/${employee.id}?timeZone=America/Mexico_City`,
        eppUser,
      )
      .expect(200);

    expect(res.headers['content-disposition']).toMatch(
      /EPP_Tepotzotlan_123_AnaPerez/,
    );
  });

  describe('plantas ajenas y errores', () => {
    it('el historial de un colaborador de otra planta, o de una planta ajena, responde 404', async () => {
      await e2e
        .call(
          'get',
          `/epps/employees/${employeeColombia.id}/history?manufacturingPlantId=1`,
          eppUser,
        )
        .expect(404);
      await e2e
        .call(
          'get',
          `/epps/employees/${employee.id}/history?manufacturingPlantId=2`,
          eppUser,
        )
        .expect(404);
    });

    it('entregar a un empleado de otra planta responde 404', async () => {
      await e2e
        .call('post', '/epps', eppUser)
        .send(delivery(employeeColombia.id, casco.id))
        .expect(404);
    });

    it('un cuerpo de más de 100 KB (p. ej. una firma enorme) responde 413 en español, no 500', async () => {
      const res = await e2e
        .call('post', '/epps', eppUser)
        .send({
          ...delivery(employee.id, casco.id),
          signature: `data:image/png;base64,${'A'.repeat(150_000)}`,
        })
        .expect(413);

      expect(res.body).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'La información enviada es demasiado grande.',
      });
    });

    it('un JSON mal formado responde 400 en español, sin el texto del lector', async () => {
      const res = await e2e
        .call('post', '/epps', eppUser)
        .set('Content-Type', 'application/json')
        .send('{"employeeId": 1,')
        .expect(400);

      expect(res.body).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'La solicitud no es válida.',
      });
    });

    it('entregar un equipo de otra planta responde 404', async () => {
      await e2e
        .call('post', '/epps', eppUser)
        .send(delivery(employee.id, equipoColombia.id))
        .expect(404);
    });

    it('la lista de otra planta responde 404 y sin planta 400 (sin permiso EPP responde 403)', async () => {
      await e2e
        .call('get', '/epps?manufacturingPlantId=1&page=1', e2e.tokens.general)
        .expect(403);
      await e2e
        .call('get', '/epps?manufacturingPlantId=2&page=1', eppUser)
        .expect(404);
      await e2e.call('get', '/epps?page=1', eppUser).expect(400);
    });

    it('descargar el formato de un empleado de otra planta o sin EPP responde 404', async () => {
      await e2e
        .call('get', `/epps/download/file/${employeeColombia.id}`, eppUser)
        .expect(404);
      await e2e
        .call(
          'get',
          `/epps/download/file/${employeeColombia.id}`,
          e2e.tokens.admin,
        )
        .expect(404, /no tiene EPP registrados/);
    });

    it('una entrega sin equipos o sin empleado responde 400 y sin sesión 401', async () => {
      await e2e
        .call('post', '/epps', eppUser)
        .send({ ...delivery(employee.id, casco.id), equipments: [] })
        .expect(400);
      await e2e
        .call('post', '/epps', eppUser)
        .send({ signature: SIGNATURE, equipments: [] })
        .expect(400);
      await e2e
        .call('post', '/epps')
        .send(delivery(employee.id, casco.id))
        .expect(401);
    });
  });

  describe('equipos', () => {
    it('lista sin planta = las del usuario; con planta ajena 404', async () => {
      const res = await e2e
        .call('get', '/equipments', e2e.tokens.general)
        .expect(200);

      expect(res.body.map(({ name }) => name)).toEqual(['Casco']);
      await e2e
        .call('get', '/equipments?manufacturingPlantId=2', e2e.tokens.general)
        .expect(404);
    });

    it('un equipo de otra planta no se ve, no se edita ni se borra (404)', async () => {
      // Editar y borrar es de administradores: uno de la otra planta.
      const adminTepotzotlan = await e2e.sessionsFor.adminTepotzotlan();
      await e2e
        .call('get', `/equipments/${equipoColombia.id}`, e2e.tokens.general)
        .expect(404);
      await e2e
        .call('patch', `/equipments/${equipoColombia.id}`, adminTepotzotlan)
        .send({ price: 10 })
        .expect(404);
      await e2e
        .call('delete', `/equipments/${equipoColombia.id}`, adminTepotzotlan)
        .expect(404);
    });

    it('crear con precio guarda el historial de costos', async () => {
      const created = await e2e
        .call('post', '/equipments', e2e.tokens.admin)
        .send({ name: 'Lentes', price: 50, manufacturingPlantId: 1 })
        .expect(201);

      expect(
        created.body.costHistory.map(({ price }) => Number(price)),
      ).toEqual([50]);
    });
  });

  // Selector de colaborador en EPP, ICS y CIAEL.
  describe('colaboradores para selectores (view=options)', () => {
    it('solo id, código y nombre, una vez aunque esté en varias plantas', async () => {
      const { tepotzotlan, manizales } = e2e.base.plants;
      const both = await e2e.dataSource.getRepository(Employee).save({
        code: 789,
        name: 'Beto Ruiz',
        area: employee.area,
        position: employee.position,
        gender: employee.gender,
        manufacturingPlants: [tepotzotlan, manizales],
      });

      const res = await e2e
        .call('get', '/employees?view=options', e2e.tokens.admin)
        .expect(200);

      expect(res.body).toEqual([
        // code es bigint: llega como texto, igual que en el listado completo.
        { id: employee.id, code: '123', name: 'Ana Pérez' },
        { id: both.id, code: '789', name: 'Beto Ruiz' },
        { id: employeeColombia.id, code: '456', name: 'Luis Gómez' },
      ]);
    });

    it('respeta la planta pedida y las del usuario en sesión', async () => {
      const byPlant = await e2e
        .call(
          'get',
          '/employees?view=options&manufacturingPlantId=2',
          e2e.tokens.admin,
        )
        .expect(200);
      expect(byPlant.body.map(({ name }) => name)).toEqual([
        'Beto Ruiz',
        'Luis Gómez',
      ]);

      // El usuario de EPP solo tiene Tepotzotlán.
      const mine = await e2e
        .call('get', '/employees?view=options', eppUser)
        .expect(200);
      expect(mine.body.map(({ name }) => name)).toEqual([
        'Ana Pérez',
        'Beto Ruiz',
      ]);

      // Un usuario sin acceso a EPP no puede consultar colaboradores.
      await e2e
        .call('get', '/employees?view=options', e2e.tokens.general)
        .expect(403);
    });
  });
});
