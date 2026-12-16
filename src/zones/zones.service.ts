import { catalogIncludesInactive } from '../shared/utils/catalog-visibility.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { findActiveByPlantQualifiedNames } from '../shared/utils/plant-qualified-names.js';
import { RequestContextService } from '../shared/services/request-context.service.js';

import { type FindManyOptions, ILike, In, Repository } from 'typeorm';
import { findPaginated } from '../shared/utils/index.js';

import { Zone } from './entities/zone.entity.js';
import { CreateZoneDto, QueryZoneDto, UpdateZoneDto } from './dto/index.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';
import { AreasService } from '../areas/areas.service.js';
import { User } from '../users/entities/user.entity.js';
import { buildFindOrder } from '../shared/utils/sort.js';
import { ZONE_DEFAULT_SORT, ZONE_SORT_COLUMNS } from './dto/query-zone.dto.js';

@Injectable()
export class ZonesService {
  private readonly relations = [
    'createdBy',
    'updatedBy',
    'manufacturingPlant',
    'area',
  ];

  /** Proyección explícita: nunca expone email/tokenVersion de createdBy/updatedBy. */
  private readonly select = {
    id: true,
    name: true,
    isActive: true,
    createdAt: true,
    updatedAt: true,
    createdBy: { id: true, name: true },
    updatedBy: { id: true, name: true },
    manufacturingPlant: {
      id: true,
      name: true,
      link: true,
      lat: true,
      lng: true,
      timeZone: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
    area: {
      id: true,
      name: true,
      isActive: true,
      coordinateX: true,
      coordinateY: true,
      zoomLevel: true,
      createdAt: true,
      updatedAt: true,
    },
  } as const;

  constructor(
    @InjectRepository(Zone)
    private readonly zoneRepository: Repository<Zone>,
    private readonly manufacturingPlantsService: ManufacturingPlantsService,
    private readonly areasService: AreasService,
    private readonly requestContext: RequestContextService,
  ) {}

  async create(createZoneDto: CreateZoneDto): Promise<Zone> {
    const createdBy = this.requestContext.userId;

    // Solo en una planta propia (los catálogos se administran por planta).
    this.requestContext.assertManufacturingPlant(
      createZoneDto.manufacturingPlantId,
    );
    const manufacturingPlant = await this.manufacturingPlantsService.findOne(
      createZoneDto.manufacturingPlantId,
    );

    const area = createZoneDto.areaId
      ? await this.areaOfPlant(createZoneDto.areaId, manufacturingPlant.id)
      : null;

    const zone = await this.zoneRepository.create({
      ...createZoneDto,
      manufacturingPlant,
      area,
      createdBy: { id: createdBy } as User,
      createdAt: new Date(),
    });

    try {
      const zoneSaved = await this.zoneRepository.save(zone);
      return this.findOne(zoneSaved.id);
    } catch (error) {
      if (error.code === '23505') {
        throw new ConflictException(
          'Ya existe una zona con ese nombre en la planta seleccionada',
        );
      }

      throw error;
    }
  }

  async findAll(queryZoneDto: QueryZoneDto) {
    const includeInactive = catalogIncludesInactive(
      queryZoneDto.includeInactive,
    );
    const {
      name,
      manufacturingPlantId,
      manufacturingPlantNames,
      withArea,
      areaId,
      page,
      limit,
      view,
    } = queryZoneDto;

    const requestedPlantIds: number[] = [];

    if (manufacturingPlantId) {
      requestedPlantIds.push(manufacturingPlantId);
    } else if (manufacturingPlantNames?.length) {
      // Una consulta para todos los nombres (antes una por nombre).
      requestedPlantIds.push(
        ...(await this.manufacturingPlantsService.findIdsByNamesOrFail(
          manufacturingPlantNames,
        )),
      );
    }

    const allowedPlantIds = this.requestContext.scopedPlantIds;
    const manufacturingPlantIds =
      allowedPlantIds === null
        ? requestedPlantIds
        : requestedPlantIds.length
          ? requestedPlantIds.filter((id) =>
              allowedPlantIds.includes(Number(id)),
            )
          : allowedPlantIds;

    if (allowedPlantIds !== null && !manufacturingPlantIds.length) {
      return view !== 'options' && page && limit ? { data: [], count: 0 } : [];
    }

    const options: FindManyOptions<Zone> = {
      where: {
        ...(!includeInactive && { isActive: true }),
        ...((withArea || areaId) && {
          area: {
            ...(!includeInactive && { isActive: true }),
            ...(areaId && { id: areaId }),
          },
        }),
        ...(name && { name: ILike(`%${name}%`) }),
        ...(manufacturingPlantIds.length
          ? {
              manufacturingPlant: {
                id: In(manufacturingPlantIds),
                ...(!includeInactive && { isActive: true }),
              },
            }
          : {
              manufacturingPlant: {
                ...(!includeInactive && { isActive: true }),
              },
            }),
      },
      relations: this.relations,
      select: this.select,
      order: buildFindOrder(ZONE_SORT_COLUMNS, queryZoneDto, ZONE_DEFAULT_SORT),
    };

    if (view === 'options') {
      return this.zoneRepository.find({
        ...options,
        relations: ['manufacturingPlant', 'area'],
        select: {
          id: true,
          name: true,
          manufacturingPlant: { id: true, name: true },
          area: { id: true, name: true },
        },
      });
    }

    return page && limit
      ? findPaginated(this.zoneRepository, options, page, limit)
      : this.zoneRepository.find(options);
  }

  async findOne(id: number, isActive = true): Promise<Zone> {
    const allowedPlantIds = this.requestContext.scopedPlantIds;
    if (allowedPlantIds !== null && !allowedPlantIds.length) {
      throw new NotFoundException(`Zona #${id} no encontrada`);
    }

    const zone = await this.zoneRepository.findOne({
      where: {
        id,
        ...(isActive && { isActive }),
        manufacturingPlant: {
          isActive: true,
          ...(allowedPlantIds !== null && { id: In(allowedPlantIds) }),
        },
      },
      relations: this.relations,
      select: this.select,
    });

    if (!zone) {
      throw new NotFoundException(`Zona #${id} no encontrada`);
    }

    if (allowedPlantIds !== null) {
      this.requestContext.assertOwnPlantRecord(
        zone.manufacturingPlant.id,
        `Zona #${id} no encontrada`,
      );
    }

    return zone;
  }

  /** El área de una zona debe ser de la misma planta. */
  private async areaOfPlant(areaId: number, plantId: number) {
    const area = await this.areasService.findOne(areaId);
    if (area.manufacturingPlant.id !== plantId) {
      throw new BadRequestException(
        'El área no pertenece a la planta de la zona.',
      );
    }
    return area;
  }

  /** Zonas activas por "Planta - Zona", en una sola consulta. */
  findAllByManufacturingPlantNames(names: string[]): Promise<Zone[]> {
    return findActiveByPlantQualifiedNames(this.zoneRepository, names);
  }

  async update(id: number, updateZoneDto: UpdateZoneDto): Promise<Zone> {
    const updatedBy = this.requestContext.userId;

    const current = await this.findOne(id);
    if (updateZoneDto.manufacturingPlantId) {
      this.requestContext.assertManufacturingPlant(
        updateZoneDto.manufacturingPlantId,
      );
    }

    // Sin planta se conserva la actual (antes findOne(undefined) devolvía
    // cualquier planta). areaId: null quita el área; si no llega, se conserva.
    const manufacturingPlant = updateZoneDto.manufacturingPlantId
      ? await this.manufacturingPlantsService.findOne(
          updateZoneDto.manufacturingPlantId,
        )
      : current.manufacturingPlant;

    const area =
      updateZoneDto.areaId === undefined
        ? current.area
        : updateZoneDto.areaId
          ? await this.areaOfPlant(updateZoneDto.areaId, manufacturingPlant.id)
          : null;

    const zone = await this.zoneRepository.preload({
      id,
      ...updateZoneDto,
      manufacturingPlant,
      area,
      updatedBy: { id: updatedBy } as User,
      updatedAt: new Date(),
    });

    try {
      const zoneSaved = await this.zoneRepository.save(zone);
      return this.findOne(zoneSaved.id);
    } catch (error) {
      if (error.code === '23505') {
        throw new ConflictException(
          'Ya existe una zona con ese nombre en la planta seleccionada',
        );
      }

      throw error;
    }
  }

  async remove(id: number): Promise<Zone> {
    const updatedBy = this.requestContext.userId;
    const zone = await this.findOne(id);

    zone.isActive = false;
    zone.updatedBy = { id: updatedBy } as User;
    zone.updatedAt = new Date();

    return this.zoneRepository.save(zone);
  }
}
