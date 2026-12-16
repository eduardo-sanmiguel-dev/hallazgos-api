import { Injectable } from '@nestjs/common';
import {
  DataSource,
  type EntitySubscriberInterface,
  type InsertEvent,
  type QueryRunner,
  type RecoverEvent,
  type RemoveEvent,
  type SoftRemoveEvent,
  type TransactionCommitEvent,
  type TransactionRollbackEvent,
  type UpdateEvent,
} from 'typeorm';

import { Area } from '../../areas/entities/area.entity.js';
import { Ciael } from '../../ciaels/entities/ciael.entity.js';
import { Country } from '../../countries/entities/country.entity.js';
import { EmergencyTeam } from '../../emergency-teams/entities/emergency-team.entity.js';
import {
  Employee,
  EmployeeArea,
  EmployeePosition,
} from '../../employees/entities/index.js';
import { Epp, EppEquipment } from '../../epps/entities/index.js';
import {
  Equipment,
  EquipmentCostHistory,
} from '../../equipments/entities/index.js';
import { Comment } from '../../evidences/entities/comments.entity.js';
import { ExtinguisherInspectionEvaluation } from '../../extinguisher-inspections/entities/extinguisher-inspection-evaluation.entity.js';
import { ExtinguisherInspection } from '../../extinguisher-inspections/entities/extinguisher-inspection.entity.js';
import { GembaWalkCalendar } from '../../gemba-walk-calendar/entities/gemba-walk-calendar.entity.js';
import { GembaWalkEvaluation } from '../../gemba-walk-evaluations/entities/gemba-walk-evaluation.entity.js';
import { GembaWalkObserver } from '../../gemba-walk-observers/entities/gemba-walk-observer.entity.js';
import { GembaWalkZone } from '../../gemba-walk-zones/entities/gemba-walk-zone.entity.js';
import { GembaWalkResult } from '../../gemba-walks/entities/gemba-walk-result.entity.js';
import { GembaWalk } from '../../gemba-walks/entities/gemba-walk.entity.js';
import { Ics } from '../../ics/entities/ics.entity.js';
import { IdempotencyKey } from '../../idempotency/entities/idempotency-key.entity.js';
import { MainType } from '../../main-types/entities/main-type.entity.js';
import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { Processes } from '../../processes/entities/processes.entity.js';
import { SafetyDataFile } from '../../safety-data-files/entities/safety-data-file.entity.js';
import { SecondaryType } from '../../secondary-types/entities/secondary-type.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Zone } from '../../zones/entities/zone.entity.js';
import { CacheService, type CacheNamespace } from './cache.service.js';

/**
 * Entidades que aparecen en las respuestas de catálogos (las zonas traen
 * planta, área y quién las creó o editó).
 */
const CATALOG_ENTITIES = new Set<unknown>([
  MainType,
  SecondaryType,
  Zone,
  Area,
  Processes,
  ManufacturingPlant,
  Country,
  User,
]);

/**
 * Entidades operativas y técnicas que no alimentan ninguna gráfica cacheada
 * del dashboard (`*-by-filters` de hallazgos) ni los catálogos globales:
 * escribirlas no debe vaciar el caché.
 */
const NON_DASHBOARD_ENTITIES = new Set<unknown>([
  IdempotencyKey,
  SafetyDataFile,
  Comment,
  Epp,
  EppEquipment,
  Equipment,
  EquipmentCostHistory,
  Employee,
  EmployeeArea,
  EmployeePosition,
  GembaWalk,
  GembaWalkResult,
  GembaWalkCalendar,
  GembaWalkZone,
  GembaWalkObserver,
  GembaWalkEvaluation,
  ExtinguisherInspection,
  ExtinguisherInspectionEvaluation,
  EmergencyTeam,
  Ics,
  Ciael,
]);

const PENDING = 'cacheInvalidation';

interface PendingInvalidation {
  namespaces: Set<CacheNamespace>;
  keys: Set<string>;
}

type Event = {
  metadata: { target: unknown; tableName?: string };
  queryRunner: QueryRunner;
  entity?: Record<string, unknown>;
  databaseEntity?: Record<string, unknown>;
  entityId?: unknown;
};

/** Llave directa del usuario en sesión (ver UsersService.findSessionUser). */
const sessionUserCacheKey = (userId: number) => `cache:sessions:user:${userId}`;

/** Extrae el userId si el cambio afecta a un único usuario (para invalidar con DEL). */
const extractSessionUserId = ({
  metadata,
  entity,
  databaseEntity,
  entityId,
}: Event): number | null => {
  const raw =
    metadata.target === User
      ? (entity?.id ?? databaseEntity?.id ?? entityId)
      : (entity?.userId ?? databaseEntity?.userId);
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/**
 * Invalida el caché en cada escritura de TypeORM (save, update, delete,
 * relaciones ManyToMany).
 * - Los cambios de un usuario específico invalidan solo su llave directa
 *   `cache:sessions:user:<id>` con `DEL` (sin expulsar a los demás usuarios).
 * - Los cambios de `ManufacturingPlant` (o de `User` sin id individual)
 *   invalidan la generación global de `sessions`.
 * - Dentro de una transacción espera al COMMIT; un ROLLBACK descarta lo pendiente.
 */
@Injectable()
export class CacheInvalidationSubscriber implements EntitySubscriberInterface {
  constructor(
    dataSource: DataSource,
    private readonly cache: CacheService,
  ) {
    dataSource.subscribers.push(this);
  }

  afterInsert(event: InsertEvent<unknown>) {
    return this.changed(event as unknown as Event);
  }

  afterUpdate(event: UpdateEvent<unknown>) {
    return this.changed(event as unknown as Event);
  }

  afterRemove(event: RemoveEvent<unknown>) {
    return this.changed(event as unknown as Event);
  }

  afterSoftRemove(event: SoftRemoveEvent<unknown>) {
    return this.changed(event as unknown as Event);
  }

  afterRecover(event: RecoverEvent<unknown>) {
    return this.changed(event as unknown as Event);
  }

  afterTransactionCommit({ queryRunner }: TransactionCommitEvent) {
    // Al liberar un savepoint la transacción sigue abierta.
    if (queryRunner.isTransactionActive) return;
    const pending = this.take(queryRunner);
    return pending && this.flush(pending.namespaces, pending.keys);
  }

  afterTransactionRollback({ queryRunner }: TransactionRollbackEvent) {
    if (!queryRunner.isTransactionActive) this.take(queryRunner);
  }

  private changed(event: Event) {
    const { metadata, queryRunner } = event;
    if (NON_DASHBOARD_ENTITIES.has(metadata.target)) return;

    const namespaces: CacheNamespace[] = CATALOG_ENTITIES.has(metadata.target)
      ? ['catalogs', 'dashboard']
      : ['dashboard'];
    const keys: string[] = [];

    if (metadata.target === ManufacturingPlant) {
      namespaces.push('sessions');
    } else if (
      metadata.target === User ||
      metadata.tableName === 'user_manufacturing_plants'
    ) {
      const userId = extractSessionUserId(event);
      if (userId !== null) keys.push(sessionUserCacheKey(userId));
      else namespaces.push('sessions');
    }

    if (!queryRunner.isTransactionActive) return this.flush(namespaces, keys);
    const pending: PendingInvalidation = (queryRunner.data[PENDING] ??= {
      namespaces: new Set(),
      keys: new Set(),
    });
    for (const namespace of namespaces) pending.namespaces.add(namespace);
    for (const key of keys) pending.keys.add(key);
  }

  private async flush(
    namespaces: Iterable<CacheNamespace>,
    keys: Iterable<string>,
  ) {
    await Promise.all([
      this.cache.invalidate(namespaces),
      this.cache.invalidateKeys(keys),
    ]);
  }

  private take(queryRunner: QueryRunner): PendingInvalidation | undefined {
    const pending = queryRunner.data[PENDING];
    delete queryRunner.data[PENDING];
    return pending;
  }
}
