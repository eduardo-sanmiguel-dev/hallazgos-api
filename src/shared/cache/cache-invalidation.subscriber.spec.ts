import type { DataSource, QueryRunner } from 'typeorm';

import { Employee } from '../../employees/entities/index.js';
import { Epp } from '../../epps/entities/index.js';
import { Equipment } from '../../equipments/entities/index.js';
import { Comment } from '../../evidences/entities/comments.entity.js';
import { Evidence } from '../../evidences/entities/evidence.entity.js';
import { IdempotencyKey } from '../../idempotency/entities/idempotency-key.entity.js';
import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { SafetyDataFile } from '../../safety-data-files/entities/safety-data-file.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Zone } from '../../zones/entities/zone.entity.js';
import { CacheInvalidationSubscriber } from './cache-invalidation.subscriber.js';
import type { CacheService } from './cache.service.js';

describe('CacheInvalidationSubscriber', () => {
  let subscriber: CacheInvalidationSubscriber;
  let invalidate: jest.Mock;
  let invalidateKeys: jest.Mock;
  let dataSource: { subscribers: unknown[] };

  const runner = (isTransactionActive: boolean) =>
    ({ isTransactionActive, data: {} }) as unknown as QueryRunner;
  const event = (
    target: unknown,
    queryRunner: QueryRunner,
    tableName?: string,
    extra: {
      entity?: Record<string, unknown>;
      databaseEntity?: Record<string, unknown>;
      entityId?: unknown;
    } = {},
  ) => ({ metadata: { target, tableName }, queryRunner, ...extra }) as never;
  const invalidated = () =>
    invalidate.mock.calls.map(([namespaces]) => [...namespaces].sort());
  const invalidatedKeys = () =>
    invalidateKeys.mock.calls.map(([keys]) => [...keys].sort());

  beforeEach(() => {
    invalidate = jest.fn(async () => undefined);
    invalidateKeys = jest.fn(async () => undefined);
    dataSource = { subscribers: [] };
    subscriber = new CacheInvalidationSubscriber(
      dataSource as unknown as DataSource,
      { invalidate, invalidateKeys } as unknown as CacheService,
    );
  });

  it('se registra en el DataSource', () => {
    expect(dataSource.subscribers).toEqual([subscriber]);
  });

  it('fuera de transacción invalida al momento: catálogo → catálogos y dashboard', async () => {
    await subscriber.afterUpdate(event(Zone, runner(false)));

    expect(invalidated()).toEqual([['catalogs', 'dashboard']]);
    expect(invalidatedKeys()).toEqual([[]]);
  });

  it('cambiar una planta invalida sesiones globalmente', async () => {
    await subscriber.afterUpdate(event(ManufacturingPlant, runner(false)));

    expect(invalidated()).toEqual([['catalogs', 'dashboard', 'sessions']]);
    expect(invalidatedKeys()).toEqual([[]]);
  });

  it('cambiar un usuario concreto invalida solo su llave directa de sesión (sin afectar a otros)', async () => {
    await subscriber.afterUpdate(
      event(User, runner(false), undefined, { entity: { id: 12 } }),
    );
    await subscriber.afterUpdate(
      event(User, runner(false), undefined, { databaseEntity: { id: 15 } }),
    );
    await subscriber.afterRemove(
      event(User, runner(false), undefined, { entityId: 18 }),
    );

    expect(invalidated()).toEqual([
      ['catalogs', 'dashboard'],
      ['catalogs', 'dashboard'],
      ['catalogs', 'dashboard'],
    ]);
    expect(invalidatedKeys()).toEqual([
      ['cache:sessions:user:12'],
      ['cache:sessions:user:15'],
      ['cache:sessions:user:18'],
    ]);
  });

  it('un cambio de User sin id identificable cae a invalidación global de sessions', async () => {
    await subscriber.afterUpdate(event(User, runner(false)));

    expect(invalidated()).toEqual([['catalogs', 'dashboard', 'sessions']]);
    expect(invalidatedKeys()).toEqual([[]]);
  });

  it('asignar o quitar plantas a un usuario invalida solo su llave si trae userId (o global si no)', async () => {
    await subscriber.afterInsert(
      event('', runner(false), 'user_manufacturing_plants', {
        entity: { userId: 7 },
      }),
    );
    await subscriber.afterRemove(
      event('', runner(false), 'user_manufacturing_plants', {
        databaseEntity: { userId: 8 },
      }),
    );
    await subscriber.afterInsert(
      event('', runner(false), 'user_manufacturing_plants'),
    );
    await subscriber.afterRemove(event('', runner(false), 'user_zones'));

    expect(invalidated()).toEqual([
      ['dashboard'],
      ['dashboard'],
      ['dashboard', 'sessions'],
      ['dashboard'],
    ]);
    expect(invalidatedKeys()).toEqual([
      ['cache:sessions:user:7'],
      ['cache:sessions:user:8'],
      [],
      [],
    ]);
  });

  it('cualquier otra entidad solo invalida el dashboard', async () => {
    await subscriber.afterInsert(event(Evidence, runner(false)));
    await subscriber.afterRemove(event(Evidence, runner(false)));
    await subscriber.afterSoftRemove(event(Evidence, runner(false)));
    await subscriber.afterRecover(
      event('evidence_responsibles_user', runner(false)),
    );

    expect(invalidated()).toEqual([
      ['dashboard'],
      ['dashboard'],
      ['dashboard'],
      ['dashboard'],
    ]);
  });

  it('entidades fuera del dashboard (comentarios, EPP, equipos, colaboradores, idempotencia, HDS) no invalidan ningún caché', async () => {
    for (const entity of [
      IdempotencyKey,
      SafetyDataFile,
      Comment,
      Epp,
      Equipment,
      Employee,
    ]) {
      await subscriber.afterInsert(event(entity, runner(false)));
    }

    expect(invalidate).not.toHaveBeenCalled();
    expect(invalidateKeys).not.toHaveBeenCalled();
  });

  it('dentro de una transacción espera al COMMIT y junta espacios y llaves', async () => {
    const queryRunner = runner(true);
    await subscriber.afterInsert(event(Evidence, queryRunner));
    await subscriber.afterUpdate(
      event(User, queryRunner, undefined, { entity: { id: 9 } }),
    );
    expect(invalidate).not.toHaveBeenCalled();
    expect(invalidateKeys).not.toHaveBeenCalled();

    // Liberar un savepoint: la transacción sigue abierta.
    await subscriber.afterTransactionCommit({ queryRunner } as never);
    expect(invalidate).not.toHaveBeenCalled();

    Object.assign(queryRunner, { isTransactionActive: false });
    await subscriber.afterTransactionCommit({ queryRunner } as never);
    expect(invalidated()).toEqual([['catalogs', 'dashboard']]);
    expect(invalidatedKeys()).toEqual([['cache:sessions:user:9']]);

    // Lo pendiente se consumió: otro commit no vuelve a invalidar.
    await subscriber.afterTransactionCommit({ queryRunner } as never);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('un ROLLBACK descarta lo pendiente (un savepoint revertido no)', async () => {
    const queryRunner = runner(true);
    await subscriber.afterInsert(event(Evidence, queryRunner));

    subscriber.afterTransactionRollback({ queryRunner } as never);
    expect(queryRunner.data).toHaveProperty('cacheInvalidation');

    Object.assign(queryRunner, { isTransactionActive: false });
    subscriber.afterTransactionRollback({ queryRunner } as never);
    await subscriber.afterTransactionCommit({ queryRunner } as never);

    expect(queryRunner.data).not.toHaveProperty('cacheInvalidation');
    expect(invalidate).not.toHaveBeenCalled();
  });
});
