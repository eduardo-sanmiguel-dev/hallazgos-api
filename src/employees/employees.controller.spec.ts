import {
  buildAdmin,
  buildSupervisor,
  buildUser,
  createHttpTestApp,
  describeCrudContract,
  mockProvider,
} from '../../test/utils/index.js';
import { EPP_USER_EMAILS } from '../epps/epp-access.js';
import { EmployeesController } from './employees.controller.js';
import { EmployeesService } from './employees.service.js';

const valid = {
  code: 123,
  name: 'Ana Pérez',
  birthdate: '1990-01-01',
  dateOfAdmission: '2024-01-01',
  areaId: 4,
  positionId: 5,
  genderId: 6,
  manufacturingPlantsIds: [1],
};

describeCrudContract({
  path: '/employees',
  user: buildAdmin({ id: 10 }),
  controller: EmployeesController,
  service: EmployeesService,
  create: {
    valid,
    expected: { code: 123, name: 'Ana Pérez', manufacturingPlantsIds: [1] },
    invalid: [
      ['sin plantas', { ...valid, manufacturingPlantsIds: [] }],
      ['con una fecha inválida', { ...valid, birthdate: 'ayer' }],
      ['con código de texto', { ...valid, code: 'abc' }],
    ],
  },
  list: {
    query: {
      manufacturingPlantId: '1',
      isActive: 'false',
      page: '1',
      limit: '25',
      view: 'options',
    },
    expected: {
      manufacturingPlantId: 1,
      isActive: 'false',
      page: 1,
      limit: 25,
      view: 'options',
    },
    invalid: [
      ['con isActive no booleano', { isActive: 'quizas' }],
      ['con una view desconocida', { view: 'todo' }],
    ],
  },
  findOne: true,
  update: { valid: { name: 'Ana María' } },
  remove: true,
});

describe('EmployeesController: catálogos', () => {
  it('GET catalogs y positions no se confunden con /:id', async () => {
    const http = await createHttpTestApp({
      controllers: [EmployeesController],
      providers: [mockProvider(EmployeesService)],
      user: buildAdmin(),
    });
    const service = http.get(EmployeesService);
    service.findCatalogs.mockResolvedValue({ areas: [] } as never);
    service.findPositions.mockResolvedValue([]);

    await http.http().get('/employees/catalogs').expect(200, { areas: [] });
    await http.http().get('/employees/positions').expect(200, []);
    expect(service.findOne).not.toHaveBeenCalled();
    await http.close();
  });

  it('POST create convierte las fechas a Date', async () => {
    const http = await createHttpTestApp({
      controllers: [EmployeesController],
      providers: [mockProvider(EmployeesService)],
      user: buildAdmin(),
    });
    const service = http.get(EmployeesService);

    await http.http().post('/employees').send(valid).expect(201);

    expect(service.create.mock.calls[0][0].birthdate).toBeInstanceOf(Date);
    await http.close();
  });
});

describe('EmployeesController: paginación', () => {
  let http: Awaited<ReturnType<typeof createHttpTestApp>>;

  beforeEach(async () => {
    http = await createHttpTestApp({
      controllers: [EmployeesController],
      providers: [mockProvider(EmployeesService)],
      user: buildAdmin(),
    });
  });

  // Sin cerrarla, el servidor HTTP de la prueba deja vivo el proceso de Jest
  // con --runInBand (CI) y el push no termina.
  afterEach(() => http.close());

  it('la tabla siempre pagina: sin page ni limit, la primera página', async () => {
    const service = http.get(EmployeesService);
    service.findAll.mockResolvedValue({ data: [], count: 0 } as never);

    await http.http().get('/employees').query({ name: 'ana' }).expect(200);

    expect(service.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ana', page: 1, limit: 10 }),
    );
  });

  it('un listado de más de 100 por página responde 400', async () => {
    await http
      .http()
      .get('/employees')
      .query({ page: 1, limit: 500 })
      .expect(400);
    expect(http.get(EmployeesService).findAll).not.toHaveBeenCalled();
  });
});

describe('EmployeesController: permisos de lectura', () => {
  it.each([
    ['General', buildUser()],
    ['Supervisor', buildSupervisor()],
  ])('rechaza los GET para %s sin llamar al servicio', async (_label, user) => {
    const http = await createHttpTestApp({
      controllers: [EmployeesController],
      providers: [mockProvider(EmployeesService)],
      user,
    });
    const service = http.get(EmployeesService);
    try {
      await http.http().get('/employees').expect(403);
      await http
        .http()
        .get('/employees')
        .query({ view: 'options' })
        .expect(403);
      await http.http().get('/employees/catalogs').expect(403);
      await http.http().get('/employees/positions').expect(403);
      await http.http().get('/employees/5').expect(403);

      expect(service.findAll).not.toHaveBeenCalled();
      expect(service.findCatalogs).not.toHaveBeenCalled();
      expect(service.findPositions).not.toHaveBeenCalled();
      expect(service.findOne).not.toHaveBeenCalled();
    } finally {
      await http.close();
    }
  });

  it('permite los GET al correo autorizado de EPP pero rechaza escrituras', async () => {
    const http = await createHttpTestApp({
      controllers: [EmployeesController],
      providers: [mockProvider(EmployeesService)],
      user: buildUser({ email: EPP_USER_EMAILS[0] }),
    });
    const service = http.get(EmployeesService);
    service.findAll.mockResolvedValue([] as never);
    service.findCatalogs.mockResolvedValue({ areas: [] } as never);
    service.findPositions.mockResolvedValue([]);
    service.findOne.mockResolvedValue({ id: 5 } as never);
    try {
      await http
        .http()
        .get('/employees')
        .query({ view: 'options' })
        .expect(200);
      await http.http().get('/employees/catalogs').expect(200);
      await http.http().get('/employees/positions').expect(200);
      await http.http().get('/employees/5').expect(200);
      await http.http().post('/employees').send(valid).expect(403);
      await http.http().patch('/employees/5').send({ name: 'Ana' }).expect(403);
      await http.http().delete('/employees/5').expect(403);

      expect(service.create).not.toHaveBeenCalled();
      expect(service.update).not.toHaveBeenCalled();
      expect(service.remove).not.toHaveBeenCalled();
    } finally {
      await http.close();
    }
  });
});
