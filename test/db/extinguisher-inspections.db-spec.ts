/**
 * E2E (app completa + base de pruebas): inspecciones de extintores.
 *
 * Una app por archivo: cada archivo corre en su propio proceso (ver
 * README.md). Antes compartía archivo con Gemba Walk (dos apps en el mismo
 * proceso) y fallaba de forma intermitente.
 */
import { binaryParser } from '../utils/index.js';
import { createE2eApp, type E2eApp } from './e2e-app.js';
import { EPP_USER_EMAILS } from '../../src/epps/epp-access.js';
import { countMatching, recordQueries } from './query-recorder.js';

describe('E2E: inspecciones de extintores', () => {
  let e2e: E2eApp;
  // Las inspecciones las registra el correo de EPP (no administrador).
  let eppUser: string;

  beforeAll(async () => {
    e2e = await createE2eApp();
    eppUser = await e2e.sessionsFor.eppUser();
  });

  afterAll(() => e2e?.close());

  const evaluation = (overrides: object = {}) => ({
    location: 'Almacén norte',
    extinguisherNumber: 'F4E-321',
    typeOfExtinguisher: 'PQS',
    capacity: 6,
    pressureManometer: 'C',
    valve: 'C',
    hose: 'C',
    cylinder: 'C',
    barrette: 'C',
    seal: 'C',
    cornet: 'C',
    access: 'C',
    support: 'C',
    nextRechargeDate: '2099-12-01',
    maintenanceDate: '2099-11-01',
    observations: 'Sin novedad',
    ...overrides,
  });

  it('registra una inspección y descarga su formato (Excel)', async () => {
    const created = await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({ manufacturingPlantId: 1, evaluations: [evaluation()] })
      .expect(201);

    // Responsable: quien la registra (el correo de EPP).
    expect(created.body.responsible.email).toBe(EPP_USER_EMAILS[0]);
    expect(created.body.evaluations).toHaveLength(1);

    const file = await e2e
      .call(
        'get',
        `/extinguisher-inspections/download/file/${created.body.id}`,
        e2e.tokens.supervisor,
      )
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(file.body.subarray(0, 2).toString()).toBe('PK');
    expect(file.headers['content-type']).toContain('spreadsheetml');

    const list = await e2e
      .call(
        'get',
        // Busca por el nombre de quien la registró.
        `/extinguisher-inspections?page=1&limit=10&search=${EPP_USER_EMAILS[0].split('@')[0]}`,
        e2e.tokens.supervisor,
      )
      .expect(200);
    expect(list.body.count).toBe(1);
  });

  it('fechas pasadas responden 400 y datos inválidos también', async () => {
    await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({
        manufacturingPlantId: 1,
        evaluations: [evaluation({ maintenanceDate: '2020-01-01' })],
      })
      .expect(400, /anteriores a la fecha actual/);
    await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({
        manufacturingPlantId: 1,
        evaluations: [evaluation({ valve: 'OK' })],
      })
      .expect(400);
  });

  it('una inspección inexistente o eliminada responde 404; sin sesión 401', async () => {
    const created = await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({ manufacturingPlantId: 1, evaluations: [evaluation()] })
      .expect(201);

    await e2e
      .call('delete', `/extinguisher-inspections/${created.body.id}`, eppUser)
      .expect(200);
    await e2e
      .call(
        'get',
        `/extinguisher-inspections/${created.body.id}`,
        e2e.tokens.supervisor,
      )
      .expect(404);
    await e2e
      .call('get', '/extinguisher-inspections/9999', e2e.tokens.supervisor)
      .expect(404);
    await e2e.call('get', '/extinguisher-inspections').expect(401);
  });

  it('editar conserva el historial de evaluaciones y no actualiza una por una', async () => {
    const created = await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({
        manufacturingPlantId: 1,
        evaluations: [1, 2, 3].map((n) =>
          evaluation({ extinguisherNumber: `H-${n}` }),
        ),
      })
      .expect(201);
    const id = created.body.id;
    const edit = (numbers: number[]) =>
      e2e
        .call('patch', `/extinguisher-inspections/${id}`, eppUser)
        .send({
          evaluations: numbers.map((n) =>
            evaluation({ extinguisherNumber: `E-${n}` }),
          ),
        })
        .expect(200);

    await edit([1, 2]);
    const queries = await recordQueries(() => edit([3, 4]));

    // Las desactivadas siguen ligadas a su inspección (historial): 3 + 2 + 2.
    const [{ total, active }] = await e2e.dataSource.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE "isActive")::int AS active
         FROM extinguisher_inspection_evaluations
        WHERE "extinguisherInspectionId" = $1`,
      [id],
    );
    expect({ total, active }).toEqual({ total: 7, active: 2 });
    // Antes: un UPDATE por cada evaluación ya guardada para "ligarla" otra vez.
    expect(
      countMatching(queries, /^UPDATE "extinguisher_inspection_evaluations"/i),
    ).toBe(1);
  });

  // La lista solo muestra cuántas evaluaciones hay: antes las traía todas
  // (con un join de uno a muchos que obligaba a TypeORM a una consulta
  // DISTINCT para paginar).
  it('la lista cuenta las evaluaciones activas sin traerlas y pagina en una consulta', async () => {
    const created = await e2e
      .call('post', '/extinguisher-inspections', eppUser)
      .send({
        manufacturingPlantId: 1,
        evaluations: [1, 2, 3].map((n) =>
          evaluation({ extinguisherNumber: `L-${n}` }),
        ),
      })
      .expect(201);
    // Una desactivada (al editar quedan 2 activas de 5).
    await e2e
      .call('patch', `/extinguisher-inspections/${created.body.id}`, eppUser)
      .send({
        evaluations: [1, 2].map((n) =>
          evaluation({ extinguisherNumber: `M-${n}` }),
        ),
      })
      .expect(200);

    const list = (page: number) =>
      e2e
        .call(
          'get',
          `/extinguisher-inspections?manufacturingPlantId=1&page=${page}&limit=1`,
          e2e.tokens.general,
        )
        .expect(200);
    let first;
    const queries = await recordQueries(async () => {
      first = await list(1);
    });

    // Más recientes primero: la recién creada.
    expect(first.body.data).toHaveLength(1);
    expect(first.body.data[0]).toMatchObject({
      id: created.body.id,
      evaluationsCount: 2,
    });
    expect(first.body.data[0]).not.toHaveProperty('evaluations');
    expect(countMatching(queries, /"distinctAlias"/)).toBe(0);

    // Las páginas no repiten ni saltan inspecciones.
    const ids = [];
    for (let page = 1; page <= first.body.count; page++)
      ids.push(...(await list(page)).body.data.map(({ id }) => id));
    expect(new Set(ids).size).toBe(first.body.count);
  });
});
