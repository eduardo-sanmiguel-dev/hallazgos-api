import { ForbiddenException } from '@nestjs/common';

import {
  buildAdmin,
  buildManufacturingPlant,
  buildUser,
  createHttpTestApp,
  describeCrudContract,
  mockProvider,
} from '../../test/utils/index.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { OUTSIDE_PLANTS_MESSAGE } from './user-plant-scope.js';

const valid = {
  name: 'Ana',
  email: 'ana@hallazgos.test',
  password: 'Clave-Segura-1',
  rule: 'General',
  manufacturingPlantNames: ['Tepotzotlán'],
};

describeCrudContract({
  path: '/users',
  user: buildAdmin(),
  controller: UsersController,
  service: UsersService,
  create: {
    valid,
    invalid: [
      ['sin contraseña', { ...valid, password: '' }],
      ['sin plantas', { ...valid, manufacturingPlantNames: [] }],
    ],
  },
  list: {
    method: 'findAllForRequest',
    query: { orderBy: 'name|asc' },
    invalid: [['ordenando por contraseña', { orderBy: 'password|asc' }]],
  },
  findOne: { method: 'findOneForRequest' },
  update: {
    valid: { manufacturingPlantNames: ['Tepotzotlán'] },
    invalid: [['sin plantas', { name: 'Ana' }]],
  },
  remove: true,
});

describe('UsersController: modificar o dar de baja exige todas las plantas del usuario', () => {
  let http: Awaited<ReturnType<typeof createHttpTestApp>>;
  let service: jest.Mocked<UsersService>;

  beforeAll(async () => {
    http = await createHttpTestApp({
      controllers: [UsersController],
      providers: [mockProvider(UsersService)],
      user: buildAdmin(),
    });
    service = http.get(UsersService);
  });

  afterAll(() => http.close());
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['PATCH', 'update', () => http.http().patch('/users/7').send(valid)],
    ['DELETE', 'remove', () => http.http().delete('/users/7')],
  ] as const)(
    '%s revisa el alcance y no modifica si responde 403',
    async (_verb, method, call) => {
      service.findOneForWrite.mockRejectedValue(
        new ForbiddenException(OUTSIDE_PLANTS_MESSAGE),
      );

      const res = await call().expect(403);

      expect(res.body.message).toBe(OUTSIDE_PLANTS_MESSAGE);
      expect(service.findOneForWrite).toHaveBeenCalledWith(7);
      expect(service[method]).not.toHaveBeenCalled();
    },
  );
});

describe('UsersController: rutas fijas', () => {
  it('get-information-current-user y supervisors no se confunden con /:id', async () => {
    const http = await createHttpTestApp({
      controllers: [UsersController],
      providers: [mockProvider(UsersService)],
      user: buildUser({
        manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
      }),
    });
    const service = http.get(UsersService);

    await http.http().get('/users/get-information-current-user').expect(200);
    await http
      .http()
      .get('/users/supervisors')
      .query({ manufacturingPlantId: 1, zoneId: 10 })
      .expect(200);

    expect(service.getInformationCurrentUser).toHaveBeenCalled();
    expect(service.getZoneSupervisors).toHaveBeenCalledWith(1, 10);
    expect(service.findOne).not.toHaveBeenCalled();
    await http.close();
  });
});

describe('UsersController: GET /users/supervisors', () => {
  let http: Awaited<ReturnType<typeof createHttpTestApp>>;
  let service: jest.Mocked<UsersService>;

  beforeAll(async () => {
    http = await createHttpTestApp({
      controllers: [UsersController],
      providers: [mockProvider(UsersService)],
      user: buildUser({
        manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
      }),
    });
    service = http.get(UsersService);
  });

  afterAll(() => http.close());
  beforeEach(() => jest.clearAllMocks());

  it('con planta y zona pide solo los supervisores de esa zona', async () => {
    service.getZoneSupervisors.mockResolvedValue([
      { id: 5, name: 'Ana' },
    ] as never);

    await http
      .http()
      .get('/users/supervisors')
      .query({ manufacturingPlantId: 1, zoneId: 10 })
      .expect(200, [{ id: 5, name: 'Ana' }]);

    expect(service.getZoneSupervisors).toHaveBeenCalledWith(1, 10);
  });

  it('responde 404 con una planta ajena sin llamar al servicio', async () => {
    await http
      .http()
      .get('/users/supervisors')
      .query({ manufacturingPlantId: 2, zoneId: 10 })
      .expect(404);

    expect(service.getZoneSupervisors).not.toHaveBeenCalled();
  });

  it.each([
    ['sin filtros', {}],
    ['zona sin planta', { zoneId: 10 }],
    ['planta sin zona', { manufacturingPlantId: 1 }],
    ['ids no numéricos', { manufacturingPlantId: 'x', zoneId: 10 }],
    ['ids decimales', { manufacturingPlantId: 1.5, zoneId: 10 }],
  ])('responde 400 con %s', async (_c, query) => {
    await http.http().get('/users/supervisors').query(query).expect(400);

    expect(service.getZoneSupervisors).not.toHaveBeenCalled();
  });
});

describe('UsersController: permisos de escritura', () => {
  it.each(['General', 'Supervisor'])(
    'rechaza GET /:id, POST, PATCH y DELETE para %s sin invocar al servicio (GET / sigue abierto)',
    async (role) => {
      const http = await createHttpTestApp({
        controllers: [UsersController],
        providers: [mockProvider(UsersService)],
        user: buildAdmin({ role }),
      });
      const service = http.get(UsersService);
      try {
        await http.http().get('/users').expect(200);
        expect(service.findAllForRequest).toHaveBeenCalled();
        await http.http().get('/users/7').expect(403);
        await http.http().post('/users').send(valid).expect(403);
        await http.http().patch('/users/7').send(valid).expect(403);
        await http.http().delete('/users/7').expect(403);
        expect(service.findOneForRequest).not.toHaveBeenCalled();
        expect(service.create).not.toHaveBeenCalled();
        expect(service.update).not.toHaveBeenCalled();
        expect(service.remove).not.toHaveBeenCalled();
      } finally {
        await http.close();
      }
    },
  );
});

describe('UsersController: paginación', () => {
  it('más de 100 por página o "todos" (-1) responde 400', async () => {
    const http = await createHttpTestApp({
      controllers: [UsersController],
      providers: [mockProvider(UsersService)],
    });

    await http.http().get('/users').query({ page: 1, limit: -1 }).expect(400);
    await http.http().get('/users').query({ page: 1, limit: 101 }).expect(400);
    expect(http.get(UsersService).findAllForRequest).not.toHaveBeenCalled();
    await http.close();
  });
});
