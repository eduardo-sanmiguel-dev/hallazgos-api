import { BadRequestException } from '@nestjs/common';
import { Raw, type FindOptionsWhere, type Repository } from 'typeorm';

import type { ManufacturingPlant } from '../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { parseDayBoundary, resolveTimeZone } from '../shared/utils/timezone.js';
import { resolveSort } from '../shared/utils/sort.js';
import {
  EVIDENCE_DEFAULT_SORT,
  type EvidenceSortColumn,
  type QueryEvidenceDto,
} from './dto/query.evidence.dto.js';
import type { Evidence } from './entities/evidence.entity.js';

/** Rango [from, toExclusive) en timestamptz constante para un grupo de plantas en la misma zona. */
export interface PlantCreatedAtRange {
  plantIds: number[];
  from?: Date;
  toExclusive?: Date;
}

/** Filtros normalizados que comparten el listado paginado y las descargas. */
export interface ParsedEvidenceFilters {
  evidenceIds: number[];
  manufacturingPlantsIds: number[];
  mainTypeIds: number[];
  secondaryTypeIds: number[];
  areaIds: number[];
  onlyWithoutArea: boolean;
  zoneIds: number[];
  processIds: number[];
  responsibleIds: number[];
  statuses: string[];
  createdAtRanges?: PlantCreatedAtRange[];
}

const PAGE_SORT_COLUMNS: Record<EvidenceSortColumn, string> = {
  id: 'evidence.id',
  manufacturingPlant: 'manufacturingPlant.name',
  mainType: 'mainType.name',
  secondaryType: 'secondaryType.name',
  area: 'area.name',
  zone: 'zone.name',
  process: 'process.name',
  user: 'user.name',
  status: 'evidence.status',
  priority: 'evidence.priorityDays',
  createdAt: 'evidence.createdAt',
  updatedAt: 'evidence.updatedAt',
  solutionDate: 'evidence.solutionDate',
};

/** Proyección exacta del contrato EvidenceRow (+ isActive) sin columnas de más ni PII de usuarios. */
const PAGE_SELECT_FIELDS = [
  'evidence.id',
  'evidence.status',
  'evidence.isActive',
  'evidence.priorityDays',
  'evidence.createdAt',
  'evidence.updatedAt',
  'evidence.solutionDate',
  'evidence.startProcessDate',
  'evidence.reassignedAt',
  'evidence.imgEvidence',
  'evidence.imgProcess',
  'evidence.imgSolution',
  'evidence.description',
  'evidence.descriptionSolution',
  'manufacturingPlant.id',
  'manufacturingPlant.name',
  'manufacturingPlant.timeZone',
  'mainType.id',
  'mainType.name',
  'mainType.requiresEvidence',
  'secondaryType.id',
  'secondaryType.name',
  'zone.id',
  'zone.name',
  'area.id',
  'area.name',
  'process.id',
  'process.name',
  'user.id',
  'user.name',
  'startedBy.id',
  'startedBy.name',
  'closedBy.id',
  'closedBy.name',
  'reassignedBy.id',
  'reassignedBy.name',
];

export const parseCsvPositiveInts = (value?: string): number[] => {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
};

export const parseCsvStrings = (value?: string): string[] => {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
};

/**
 * Resuelve en memoria los límites `timestamptz` de `startDate`/`endDate`
 * (DD/MM/YYYY) agrupando las plantas en alcance por su zona IANA. Así la
 * consulta usa constantes indexables por `IDX_evidence_manufacturingPlantId_createdAt`
 * en lugar de una subconsulta correlacionada por fila.
 */
export const buildCreatedAtRanges = (
  startDate: string | undefined,
  endDate: string | undefined,
  scopedPlants: ManufacturingPlant[],
): PlantCreatedAtRange[] | undefined => {
  if (!startDate && !endDate) return undefined;

  const startUtc = startDate
    ? parseDayBoundary(startDate, 'La fecha de inicio', 'UTC')
    : undefined;
  const endUtc = endDate
    ? parseDayBoundary(endDate, 'La fecha de fin', 'UTC')
    : undefined;

  if (startUtc && endUtc && startUtc > endUtc) {
    throw new BadRequestException(
      'La fecha de inicio no puede ser mayor a la fecha de fin',
    );
  }

  const byTimeZone = new Map<string, number[]>();
  for (const plant of scopedPlants) {
    const tz = resolveTimeZone(plant.timeZone);
    const list = byTimeZone.get(tz) ?? [];
    list.push(Number(plant.id));
    byTimeZone.set(tz, list);
  }

  return [...byTimeZone.entries()].map(([tz, plantIds]) => ({
    plantIds,
    from: startDate
      ? parseDayBoundary(startDate, 'La fecha de inicio', tz)
      : undefined,
    toExclusive: endDate
      ? new Date(
          parseDayBoundary(endDate, 'La fecha de fin', tz, true).getTime() + 1,
        )
      : undefined,
  }));
};

/**
 * Construye el operador TypeORM `Raw` equivalente a `ranges`, sin subconsultas
 * correlacionadas: constante directa si todas las plantas comparten zona, o
 * disyunción indexable por zona cuando el usuario consulta varias zonas.
 */
export const buildCreatedAtRawFilter = (ranges?: PlantCreatedAtRange[]) => {
  if (!ranges?.length) return undefined;

  if (ranges.length === 1) {
    const [{ from, toExclusive }] = ranges;
    return Raw(
      (column) =>
        [
          from && `${column} >= :createdFrom`,
          toExclusive && `${column} < :createdTo`,
        ]
          .filter(Boolean)
          .join(' AND '),
      { createdFrom: from, createdTo: toExclusive },
    );
  }

  const params: Record<string, unknown> = {};
  ranges.forEach(({ plantIds, from, toExclusive }, index) => {
    params[`tzPlants${index}`] = plantIds;
    if (from) params[`createdFrom${index}`] = from;
    if (toExclusive) params[`createdTo${index}`] = toExclusive;
  });

  return Raw((column) => {
    const alias = column.slice(0, column.lastIndexOf('.')).replace(/"/g, '');
    const branches = ranges.map(({ from, toExclusive }, index) => {
      const parts = [
        `"${alias}"."manufacturingPlantId" IN (:...tzPlants${index})`,
        from && `${column} >= :createdFrom${index}`,
        toExclusive && `${column} < :createdTo${index}`,
      ].filter(Boolean);
      return `(${parts.join(' AND ')})`;
    });
    return `(${branches.join(' OR ')})`;
  }, params);
};

interface PersonRow {
  evidenceId: number | string;
  id: number | string;
  name: string;
}

interface CommentRow {
  evidenceId: number | string;
  id: number | string;
  comment: string;
  createdAt: Date;
  userName: string;
}

const groupByEvidence = <Row extends { evidenceId: number | string }, Mapped>(
  rows: Row[],
  map: (row: Row) => Mapped,
): Map<number, Mapped[]> => {
  const grouped = new Map<number, Mapped[]>();
  for (const row of rows) {
    const key = Number(row.evidenceId);
    const list = grouped.get(key) ?? [];
    list.push(map(row));
    grouped.set(key, list);
  }
  return grouped;
};

/**
 * Carga una página del listado de hallazgos en consultas livianas:
 * 1. `count` solo con `where` (sin colecciones).
 * 2. Paginación de `id` con `QueryBuilder` (`.limit/.offset`), uniendo solo
 *    las tablas necesarias para filtrar/ordenar.
 * 3. Hidratación con `select` explícito (`EvidenceRow`) en paralelo con
 *    `supervisors`, `responsibles` y `comments` (sin releer `evidence` 3 veces
 *    ni exponer `email`/`password`/`tokenVersion`).
 */
export async function loadEvidencePage(
  repository: Repository<Evidence>,
  filters: ParsedEvidenceFilters,
  query: QueryEvidenceDto,
  countWhere: FindOptionsWhere<Evidence> | FindOptionsWhere<Evidence>[],
  page: number | string,
  limit: number | string,
): Promise<{ data: Evidence[]; count: number }> {
  const count = await repository.count({ where: countWhere });
  if (!count) return { data: [], count: 0 };

  const sort = resolveSort(PAGE_SORT_COLUMNS, query, EVIDENCE_DEFAULT_SORT);
  const pageNumber = Math.max(1, Number(page) || 1);
  const limitNumber = Number(limit);

  const idQuery = repository
    .createQueryBuilder('evidence')
    .select('evidence.id', 'id')
    .innerJoin(
      'evidence.manufacturingPlant',
      'manufacturingPlant',
      'manufacturingPlant.isActive = true',
    )
    .where('evidence."manufacturingPlantId" IN (:...plantIds)', {
      plantIds: filters.manufacturingPlantsIds,
    });

  if (filters.evidenceIds.length) {
    idQuery.andWhere('evidence.id IN (:...evidenceIds)', {
      evidenceIds: filters.evidenceIds,
    });
  }
  if (filters.mainTypeIds.length) {
    idQuery.andWhere('evidence."mainTypeId" IN (:...mainTypeIds)', {
      mainTypeIds: filters.mainTypeIds,
    });
  }
  if (filters.secondaryTypeIds.length) {
    idQuery.andWhere('evidence."secondaryTypeId" IN (:...secondaryTypeIds)', {
      secondaryTypeIds: filters.secondaryTypeIds,
    });
  }
  if (filters.zoneIds.length) {
    idQuery.andWhere('evidence."zoneId" IN (:...zoneIds)', {
      zoneIds: filters.zoneIds,
    });
  }

  let zoneJoined = false;
  if (filters.areaIds.length || filters.onlyWithoutArea) {
    idQuery.innerJoin('evidence.zone', 'zone');
    zoneJoined = true;
    if (filters.areaIds.length) {
      idQuery.andWhere('zone."areaId" IN (:...areaIds)', {
        areaIds: filters.areaIds,
      });
    } else {
      idQuery.andWhere('zone."areaId" IS NULL');
    }
  }

  if (filters.processIds.length) {
    idQuery.andWhere('evidence."processId" IN (:...processIds)', {
      processIds: filters.processIds,
    });
  }
  if (filters.statuses.length) {
    idQuery.andWhere('evidence.status IN (:...statuses)', {
      statuses: filters.statuses,
    });
  }
  if (filters.createdAtRanges?.length) {
    if (filters.createdAtRanges.length === 1) {
      const [{ from, toExclusive }] = filters.createdAtRanges;
      if (from) {
        idQuery.andWhere('evidence."createdAt" >= :createdFrom', {
          createdFrom: from,
        });
      }
      if (toExclusive) {
        idQuery.andWhere('evidence."createdAt" < :createdTo', {
          createdTo: toExclusive,
        });
      }
    } else {
      const params: Record<string, unknown> = {};
      const branches = filters.createdAtRanges.map(
        ({ plantIds, from, toExclusive }, index) => {
          params[`tzPlants${index}`] = plantIds;
          const parts = [
            `evidence."manufacturingPlantId" IN (:...tzPlants${index})`,
          ];
          if (from) {
            params[`createdFrom${index}`] = from;
            parts.push(`evidence."createdAt" >= :createdFrom${index}`);
          }
          if (toExclusive) {
            params[`createdTo${index}`] = toExclusive;
            parts.push(`evidence."createdAt" < :createdTo${index}`);
          }
          return `(${parts.join(' AND ')})`;
        },
      );
      idQuery.andWhere(`(${branches.join(' OR ')})`, params);
    }
  }
  if (filters.responsibleIds.length) {
    idQuery.andWhere(
      `(EXISTS (SELECT 1 FROM evidence_responsibles_user er
                 WHERE er."evidenceId" = evidence.id
                   AND er."userId" IN (:...responsibleIds))
        OR (NOT EXISTS (SELECT 1 FROM evidence_responsibles_user er
                         WHERE er."evidenceId" = evidence.id)
            AND EXISTS (SELECT 1 FROM evidence_supervisors_user es
                         WHERE es."evidenceId" = evidence.id
                           AND es."userId" IN (:...responsibleIds))))`,
      { responsibleIds: filters.responsibleIds },
    );
  }

  // Solo unir la relación por la que se ordena (si aplica y no estaba unida).
  if (sort.orderBy === 'mainType') {
    idQuery.leftJoin('evidence.mainType', 'mainType');
  } else if (sort.orderBy === 'secondaryType') {
    idQuery.leftJoin('evidence.secondaryType', 'secondaryType');
  } else if (sort.orderBy === 'zone' && !zoneJoined) {
    idQuery.leftJoin('evidence.zone', 'zone');
  } else if (sort.orderBy === 'area') {
    if (!zoneJoined) idQuery.leftJoin('evidence.zone', 'zone');
    idQuery.leftJoin('zone.area', 'area');
  } else if (sort.orderBy === 'process') {
    idQuery.leftJoin('evidence.process', 'process');
  } else if (sort.orderBy === 'user') {
    idQuery.leftJoin('evidence.user', 'user');
  }

  if (sort.path === 'evidence.id') {
    idQuery.orderBy('evidence.id', sort.direction);
  } else {
    idQuery
      .orderBy(sort.path, sort.direction, 'NULLS LAST')
      .addOrderBy('evidence.id', sort.direction);
  }

  if (limitNumber > 0) {
    idQuery.offset((pageNumber - 1) * limitNumber).limit(limitNumber);
  }

  const rawIds = await idQuery.getRawMany<{ id: number | string }>();
  const ids = rawIds.map(({ id }) => Number(id));
  if (!ids.length) return { data: [], count };

  const responsibleFilter = filters.responsibleIds.length
    ? filters.responsibleIds
    : null;

  const [rows, supervisorRows, responsibleRows, commentRows] =
    await Promise.all([
      repository
        .createQueryBuilder('evidence')
        .leftJoin('evidence.manufacturingPlant', 'manufacturingPlant')
        .leftJoin('evidence.mainType', 'mainType')
        .leftJoin('evidence.secondaryType', 'secondaryType')
        .leftJoin('evidence.zone', 'zone')
        .leftJoin('zone.area', 'area')
        .leftJoin('evidence.process', 'process')
        .leftJoin('evidence.user', 'user')
        .leftJoin('evidence.startedBy', 'startedBy')
        .leftJoin('evidence.closedBy', 'closedBy')
        .leftJoin('evidence.reassignedBy', 'reassignedBy')
        .select(PAGE_SELECT_FIELDS)
        .where('evidence.id IN (:...ids)', { ids })
        .getMany(),
      repository.query(
        `SELECT es."evidenceId" AS "evidenceId", u.id, u.name
           FROM evidence_supervisors_user es
           JOIN "user" u ON u.id = es."userId"
          WHERE es."evidenceId" = ANY($1::int[])
          ORDER BY es."evidenceId", u.id ASC`,
        [ids],
      ) as Promise<PersonRow[]>,
      repository.query(
        `SELECT er."evidenceId" AS "evidenceId", u.id, u.name
           FROM evidence_responsibles_user er
           JOIN "user" u ON u.id = er."userId"
          WHERE er."evidenceId" = ANY($1::int[])
            AND ($2::int[] IS NULL OR u.id = ANY($2::int[]))
          ORDER BY er."evidenceId", u.id ASC`,
        [ids, responsibleFilter],
      ) as Promise<PersonRow[]>,
      repository.query(
        `SELECT c.id, c."evidenceId" AS "evidenceId", c.comment, c."createdAt", u.name AS "userName"
           FROM comments c
           JOIN "user" u ON u.id = c."userId"
          WHERE c."evidenceId" = ANY($1::int[])
          ORDER BY c."evidenceId", c.id ASC`,
        [ids],
      ) as Promise<CommentRow[]>,
    ]);

  const supervisorsById = groupByEvidence(supervisorRows, ({ id, name }) => ({
    id: Number(id),
    name,
  }));
  const responsiblesById = groupByEvidence(responsibleRows, ({ id, name }) => ({
    id: Number(id),
    name,
  }));
  const commentsById = groupByEvidence(
    commentRows,
    ({ id, comment, createdAt, userName }) => ({
      id: Number(id),
      comment,
      createdAt,
      user: { name: userName },
    }),
  );

  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  const data = ids
    .map((id) => byId.get(id))
    .filter((row): row is Evidence => Boolean(row))
    .map((evidence) =>
      Object.assign(evidence, {
        supervisors: supervisorsById.get(Number(evidence.id)) ?? [],
        responsibles: responsiblesById.get(Number(evidence.id)) ?? [],
        comments: commentsById.get(Number(evidence.id)) ?? [],
      }),
    );

  return { data, count };
}
