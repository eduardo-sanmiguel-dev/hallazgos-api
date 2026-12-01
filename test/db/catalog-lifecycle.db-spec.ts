import { createE2eApp, type E2eApp } from './e2e-app.js';
import { User } from '../../src/users/entities/user.entity.js';
import { ManufacturingPlant } from '../../src/manufacturing-plants/entities/manufacturing-plant.entity.js';
import { MainType } from '../../src/main-types/entities/main-type.entity.js';
import { SecondaryType } from '../../src/secondary-types/entities/secondary-type.entity.js';
import { Area } from '../../src/areas/entities/area.entity.js';
import { Zone } from '../../src/zones/entities/zone.entity.js';
import { Processes } from '../../src/processes/entities/processes.entity.js';
import { Employee } from '../../src/employees/entities/employee.entity.js';
import { Equipment } from '../../src/equipments/entities/equipment.entity.js';
import { EmergencyTeam } from '../../src/emergency-teams/entities/emergency-team.entity.js';
import { GembaWalkZone } from '../../src/gemba-walk-zones/entities/gemba-walk-zone.entity.js';
import { GembaWalkObserver } from '../../src/gemba-walk-observers/entities/gemba-walk-observer.entity.js';
import { GembaWalkCalendar } from '../../src/gemba-walk-calendar/entities/gemba-walk-calendar.entity.js';
import { GembaWalkEvaluation } from '../../src/gemba-walk-evaluations/entities/gemba-walk-evaluation.entity.js';
import type { ObjectLiteral } from 'typeorm';

const catalogs = {
  users: User,
  employees: Employee,
  'manufacturing-plants': ManufacturingPlant,
  areas: Area,
  zones: Zone,
  processes: Processes,
  'main-types': MainType,
  'secondary-types': SecondaryType,
  equipments: Equipment,
  'emergency-teams': EmergencyTeam,
  'gemba-walk-zones': GembaWalkZone,
  'gemba-walk-observers': GembaWalkObserver,
  'gemba-walk-calendar': GembaWalkCalendar,
  'gemba-walk-evaluations': GembaWalkEvaluation,
};
const route = (key: string) => '/' + key.replace('gemba-walk-', 'gemba-walk/');

describe('Tablas administrativas y reactivación con PostgreSQL real', () => {
  let app: E2eApp;
  const ids: Record<string, number> = {};
  beforeAll(async () => {
    app = await createE2eApp();
    const plant = app.base.plants.tepotzotlan;
    const common = {
      isActive: false,
      manufacturingPlant: plant,
      createdBy: app.base.users.admin,
    };
    const db = app.dataSource;
    const gembaZone = await db.getRepository(GembaWalkZone).save({
      nameZone: 'Padre activo',
      nameLocation: 'Lugar',
      manufacturingPlant: plant,
    });
    const rows: Record<string, ObjectLiteral> = {
      users: {
        name: 'Usuario inactivo',
        email: 'inactive@hallazgos.test',
        password: 'Password1',
        role: 'General',
        manufacturingPlants: [plant],
      },
      employees: {
        name: 'Empleado inactivo',
        code: 9933,
        manufacturingPlants: [plant],
      },
      'manufacturing-plants': {
        name: 'Planta inactiva',
        link: 'https://test.com',
        lat: 1,
        lng: 1,
      },
      areas: { name: 'Zona inactiva' },
      zones: { name: 'Lugar inactivo', area: app.base.area },
      processes: { name: 'Proceso inactivo' },
      'main-types': { name: 'Criterio inactivo' },
      'secondary-types': {
        name: 'Tipo inactivo',
        mainType: app.base.mainType,
        typeResponsible: 'Seguridad',
      },
      equipments: { name: 'Equipo inactivo' },
      'emergency-teams': {
        location: 'Almacén',
        extinguisherNumber: 'E-9933',
        typeOfExtinguisher: 'PQS',
        capacity: 5,
      },
      'gemba-walk-zones': {
        nameZone: 'Zona inactiva',
        nameLocation: 'Lugar inactivo',
      },
      'gemba-walk-observers': {
        gembaWalkZone: gembaZone,
        user: app.base.users.general,
      },
      'gemba-walk-calendar': {
        gembaWalkZone: gembaZone,
        scheduledAt: new Date(Date.now() + 86400000),
      },
      'gemba-walk-evaluations': {
        area: 'EPP',
        category: 'SHE',
        description: 'Concepto inactivo',
      },
    };
    for (const [key, entity] of Object.entries(catalogs)) {
      const row = await db
        .getRepository<ObjectLiteral>(entity)
        .save({ ...common, ...rows[key] });
      ids[key] = row.id;
    }
    // Una planta solo la reactiva quien está asignado a ella.
    await db
      .createQueryBuilder()
      .relation(User, 'manufacturingPlants')
      .of(app.base.users.admin)
      .add(ids['manufacturing-plants']);
  });
  afterAll(async () => {
    await app?.close();
  });
  it.each(Object.keys(catalogs))(
    '%s: tabla incluye inactivos, captura los excluye y reactivar los recupera',
    async (key) => {
      const path = route(key);
      const get = (extra = '') =>
        app
          .call('get', path + '?page=1&limit=100' + extra, app.tokens.admin)
          .expect(200);
      expect((await get()).body.data.map((r) => r.id)).not.toContain(ids[key]);
      const inactive = (await get('&includeInactive=true')).body.data.find(
        (r) => r.id === ids[key],
      );
      expect(inactive?.isActive).toBe(false);
      const deleted = await app.call(
        'delete',
        `${path}/${ids[key]}`,
        app.tokens.admin,
      );
      expect([400, 404]).toContain(deleted.status);
      await app
        .call('get', path + '?includeInactive=true', app.tokens.general)
        .expect(403);
      await app
        .call(
          'patch',
          `/catalogs/${key}/${ids[key]}/activate`,
          app.tokens.general,
        )
        .expect(403);
      await app
        .call(
          'patch',
          `/catalogs/${key}/${ids[key]}/activate`,
          app.tokens.admin,
        )
        .expect(200);
      expect((await get()).body.data.map((r) => r.id)).toContain(ids[key]);
      // A second activation is idempotent.
      await app
        .call(
          'patch',
          `/catalogs/${key}/${ids[key]}/activate`,
          app.tokens.admin,
        )
        .expect(200);
    },
  );
  it('un administrador de una planta no escribe catálogos de otra', async () => {
    const { tepotzotlan, manizales } = app.base.plants;
    const token = await app.sessionsFor.adminTepotzotlan();
    const db = app.dataSource;
    const zone = await db
      .getRepository(Zone)
      .save({ name: 'Zona CO', manufacturingPlant: manizales });
    const area = await db
      .getRepository(Area)
      .save({ name: 'Área CO', manufacturingPlant: manizales });
    const process = await db
      .getRepository(Processes)
      .save({ name: 'Proceso CO', manufacturingPlant: manizales });

    for (const [path, id, body] of [
      ['/zones', zone.id, { name: 'Invasión' }],
      ['/areas', area.id, { name: 'Invasión' }],
      ['/processes', process.id, { name: 'Invasión' }],
      ['/manufacturing-plants', manizales.id, { name: 'Invasión' }],
    ] as const) {
      await app.call('patch', `${path}/${id}`, token).send(body).expect(404);
      await app.call('delete', `${path}/${id}`, token).expect(404);
    }
    for (const path of ['/zones', '/areas', '/processes']) {
      await app
        .call('post', path, token)
        .send({ name: 'Nueva CO', manufacturingPlantId: manizales.id })
        .expect(404, /Planta no encontrada/);
    }
    // Tampoco mueve una zona propia a la otra planta ni le pone un área ajena.
    const own = await db
      .getRepository(Zone)
      .save({ name: 'Zona MX', manufacturingPlant: tepotzotlan });
    await app
      .call('patch', `/zones/${own.id}`, token)
      .send({ manufacturingPlantId: manizales.id })
      .expect(404);
    await app
      .call('patch', `/zones/${own.id}`, token)
      .send({ areaId: area.id })
      .expect(400, /no pertenece a la planta/);

    // Nada cambió en Manizales.
    expect(
      await db.getRepository(Zone).findOneByOrFail({ id: zone.id }),
    ).toMatchObject({ name: 'Zona CO', isActive: true });
    expect(
      await db
        .getRepository(ManufacturingPlant)
        .findOneByOrFail({ id: manizales.id }),
    ).toMatchObject({ name: 'Manizales', isActive: true });

    // Sí administra los de su planta.
    await app
      .call('patch', `/zones/${own.id}`, token)
      .send({ name: 'Zona MX 2' })
      .expect(200);
  });
  it('quien crea una planta queda asignado a ella y puede administrarla', async () => {
    const token = await app.sessionsFor.adminTepotzotlan();
    const created = await app
      .call('post', '/manufacturing-plants', token)
      .send({
        name: 'Planta nueva',
        link: 'https://nueva.test',
        lat: 2,
        lng: 2,
      })
      .expect(201);
    const admin = await app.dataSource.getRepository(User).findOneOrFail({
      where: { email: 'admin.tepo@hallazgos.test' },
      relations: ['manufacturingPlants'],
    });
    expect(admin.manufacturingPlants.map(({ id }) => id)).toContain(
      created.body.id,
    );
    await app
      .call('patch', `/manufacturing-plants/${created.body.id}`, token)
      .send({ name: 'Planta renombrada' })
      .expect(200);
  });
  it('no reactiva una planta a la que el administrador no está asignado', async () => {
    const orphan = await app.dataSource.getRepository(ManufacturingPlant).save({
      name: 'Planta sin asignar',
      link: 'https://sin-asignar.test',
      lat: 3,
      lng: 3,
      isActive: false,
    });
    await app
      .call(
        'patch',
        `/catalogs/manufacturing-plants/${orphan.id}/activate`,
        app.tokens.admin,
      )
      .expect(404);
    expect(
      await app.dataSource
        .getRepository(ManufacturingPlant)
        .existsBy({ id: orphan.id, isActive: false }),
    ).toBe(true);
  });
  it('no reactiva un tipo con criterio padre inactivo', async () => {
    const db = app.dataSource;
    await db
      .getRepository(MainType)
      .update(app.base.mainType.id, { isActive: false });
    await db
      .getRepository(SecondaryType)
      .update(ids['secondary-types'], { isActive: false });
    await app
      .call(
        'patch',
        `/catalogs/secondary-types/${ids['secondary-types']}/activate`,
        app.tokens.admin,
      )
      .expect(400);
    await db
      .getRepository(MainType)
      .update(app.base.mainType.id, { isActive: true });
  });
  it('rechaza eventos pasados y duplicados activos', async () => {
    await app.dataSource
      .getRepository(GembaWalkCalendar)
      .update(ids['gemba-walk-calendar'], {
        isActive: false,
        scheduledAt: new Date(0),
      });
    await app
      .call(
        'patch',
        `/catalogs/gemba-walk-calendar/${ids['gemba-walk-calendar']}/activate`,
        app.tokens.admin,
      )
      .expect(400);
    const row = await app.dataSource
      .getRepository(Area)
      .findOneByOrFail({ id: ids.areas });
    await app.dataSource
      .getRepository(Area)
      .update(row.id, { isActive: false });
    await app.dataSource.getRepository(Area).save({
      name: row.name.toUpperCase(),
      manufacturingPlant: app.base.plants.tepotzotlan,
    });
    await app
      .call('patch', `/catalogs/areas/${row.id}/activate`, app.tokens.admin)
      .expect(409);
  });
  it('no permite usar la ruta para una entidad arbitraria', async () => {
    await app
      .call('patch', '/catalogs/evidences/1/activate', app.tokens.admin)
      .expect(404);
  });
});
