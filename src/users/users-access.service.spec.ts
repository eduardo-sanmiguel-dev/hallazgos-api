import { ConfigService } from '@nestjs/config';
import { CacheService } from '../shared/cache/cache.service.js';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import {
  buildAdmin,
  buildUser,
  buildManufacturingPlant,
  createServiceTestingModule,
  mockProvider,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { GembaWalkObserver } from '../gemba-walk-observers/entities/gemba-walk-observer.entity.js';
import { UsersService } from './users.service.js';
import { User } from './entities/user.entity.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';
import { ZonesService } from '../zones/zones.service.js';
import { ProcessesService } from '../processes/processes.service.js';
import { OUTSIDE_PLANTS_MESSAGE } from './user-plant-scope.js';

describe('UsersService: aislamiento por planta en HTTP', () => {
  const plant = buildManufacturingPlant({ id: 1, name: 'México' });
  const other = buildManufacturingPlant({ id: 2, name: 'Colombia' });
  const admin = buildAdmin({ manufacturingPlants: [plant] });
  let service: UsersService;
  let users: RepositoryMock<User>;
  beforeEach(async () => {
    const testing = await createServiceTestingModule(UsersService, {
      repositories: [User, GembaWalkObserver],
      providers: [
        mockProvider(ManufacturingPlantsService),
        mockProvider(ZonesService),
        mockProvider(ProcessesService),
        {
          provide: CacheService,
          useValue: new CacheService({
            get: () => undefined,
          } as unknown as ConfigService),
        },
      ],
    });
    service = testing.service;
    users = testing.repository(User);
  });
  it('permite el detalle en una planta compartida', async () => {
    const target = buildUser({ manufacturingPlants: [plant, other] });
    users.findOne.mockResolvedValue(target);
    await expect(
      runAsUser(admin, async () => service.findOneForRequest(target.id)),
    ).resolves.toBe(target);
  });
  it('oculta el detalle de una planta ajena incluso al administrador', async () => {
    users.findOne.mockResolvedValue(
      buildUser({ manufacturingPlants: [other] }),
    );
    await expect(
      runAsUser(admin, async () => service.findOneForRequest(7)),
    ).rejects.toThrow(NotFoundException);
  });
  describe('modificar o dar de baja (findOneForWrite)', () => {
    it('permite a un usuario con todas sus plantas dentro de las del administrador', async () => {
      const target = buildUser({ manufacturingPlants: [plant] });
      users.findOne.mockResolvedValue(target);

      await expect(
        runAsUser(admin, async () => service.findOneForWrite(target.id)),
      ).resolves.toBe(target);
    });

    it('rechaza con 403 a un usuario que también pertenece a otra planta, aunque comparta una', async () => {
      users.findOne.mockResolvedValue(
        buildAdmin({ manufacturingPlants: [plant, other] }),
      );

      await expect(
        runAsUser(admin, async () => service.findOneForWrite(7)),
      ).rejects.toThrow(new ForbiddenException(OUTSIDE_PLANTS_MESSAGE));
    });

    it('un usuario de una planta ajena sigue respondiendo 404', async () => {
      users.findOne.mockResolvedValue(
        buildUser({ manufacturingPlants: [other] }),
      );

      await expect(
        runAsUser(admin, async () => service.findOneForWrite(7)),
      ).rejects.toThrow(NotFoundException);
    });

    it('el administrador de ambas plantas sí puede', async () => {
      const target = buildUser({ manufacturingPlants: [plant, other] });
      users.findOne.mockResolvedValue(target);
      const fullAdmin = buildAdmin({ manufacturingPlants: [plant, other] });

      await expect(
        runAsUser(fullAdmin, async () => service.findOneForWrite(target.id)),
      ).resolves.toBe(target);
    });
  });

  it('no permite asignar plantas ajenas', async () => {
    await expect(
      runAsUser(admin, async () =>
        service.assertPlantsForRequest(['Colombia']),
      ),
    ).rejects.toThrow(NotFoundException);
    await runAsUser(admin, async () =>
      service.assertPlantsForRequest(['México']),
    );
    // Sin plantas no hay nada que revisar.
    await runAsUser(admin, async () => service.assertPlantsForRequest());
  });
  it.each([undefined, 1, 2])(
    'la lista respeta las plantas del usuario con filtro %s',
    async (manufacturingPlantId) => {
      users.findAndCount.mockResolvedValue([[], 0]);
      await runAsUser(admin, async () =>
        service.findAllForRequest({ manufacturingPlantId } as never),
      );
      const [{ where }] = users.findAndCount.mock.calls[0] as [
        { where: { manufacturingPlants: { id: FindOperator<number> } }[] },
      ];
      expect(where[0].manufacturingPlants.id.value).toEqual(
        manufacturingPlantId === 2 ? [] : [1],
      );
    },
  );
});
