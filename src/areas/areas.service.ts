import { catalogIncludesInactive } from '../shared/utils/catalog-visibility.js';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { RequestContextService } from '../shared/services/request-context.service.js';

import { type FindManyOptions, ILike, In, Repository } from 'typeorm';
import { buildFindOrder, findPaginated } from '../shared/utils/index.js';

import {
  AREA_DEFAULT_SORT,
  AREA_SORT_COLUMNS,
  CreateAreaDto,
  QueryAreaDto,
  UpdateAreaDto,
} from './dto/index.js';
import { Area } from './entities/area.entity.js';
import { User } from '../users/entities/user.entity.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';

@Injectable()
export class AreasService {
  private readonly relations = ['createdBy', 'updatedBy', 'manufacturingPlant'];

  /** Proyección explícita: nunca expone email/tokenVersion de createdBy/updatedBy. */
  private readonly select = {
    id: true,
    name: true,
    isActive: true,
    coordinateX: true,
    coordinateY: true,
    zoomLevel: true,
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
  } as const;

  constructor(
    @InjectRepository(Area)
    private readonly areaRepository: Repository<Area>,
    private readonly manufacturingPlantsService: ManufacturingPlantsService,
    private readonly requestContext: RequestContextService,
  ) {}

  private async validateUniqueActiveName(
    name: string,
    manufacturingPlantId: number,
    excludeId?: number,
  ) {
    const normalizedName = name.trim();

    const qb = this.areaRepository
      .createQueryBuilder('area')
      .where('LOWER(area.name) = LOWER(:name)', { name: normalizedName })
      .andWhere('area.manufacturingPlantId = :manufacturingPlantId', {
        manufacturingPlantId,
      })
      .andWhere('area.isActive = :isActive', { isActive: true });

    if (excludeId) {
      qb.andWhere('area.id <> :excludeId', { excludeId });
    }

    const existing = await qb.getOne();

    if (existing) {
      throw new BadRequestException(
        'Ya existe un área activa con ese nombre en la planta seleccionada',
      );
    }

    const inactiveQb = this.areaRepository
      .createQueryBuilder('area')
      .where('LOWER(area.name) = LOWER(:name)', { name: normalizedName })
      .andWhere('area.manufacturingPlantId = :manufacturingPlantId', {
        manufacturingPlantId,
      })
      .andWhere('area.isActive = :isActive', { isActive: false });

    if (excludeId) {
      inactiveQb.andWhere('area.id <> :excludeId', { excludeId });
    }

    const existingInactive = await inactiveQb.getOne();

    if (existingInactive) {
      throw new BadRequestException(
        'Ya existe un área inactiva con ese nombre en la planta seleccionada. Reactívela o use otro nombre',
      );
    }
  }

  async create(createAreaDto: CreateAreaDto): Promise<Area> {
    const createdBy = this.requestContext.userId;
    const { manufacturingPlantId, coordinateX, coordinateY, zoomLevel } =
      createAreaDto;
    const name = createAreaDto.name.trim();

    // Solo espacios pasaba la validación del DTO y se guardaba vacío.
    if (!name) {
      throw new BadRequestException('El nombre del área es obligatorio');
    }

    // Solo en una planta propia (los catálogos se administran por planta).
    this.requestContext.assertManufacturingPlant(manufacturingPlantId);
    await this.manufacturingPlantsService.findOne(manufacturingPlantId);

    await this.validateUniqueActiveName(name, manufacturingPlantId);

    const area = this.areaRepository.create({
      name,
      manufacturingPlant: { id: manufacturingPlantId },
      coordinateX,
      coordinateY,
      zoomLevel,
      createdBy: { id: createdBy } as User,
      createdAt: new Date(),
    });

    const areaSaved = await this.areaRepository.save(area);

    return this.findOne(areaSaved.id);
  }

  async findAll(queryAreaDto: QueryAreaDto) {
    const includeInactive = catalogIncludesInactive(
      queryAreaDto.includeInactive,
    );
    const { name, manufacturingPlantId, page, limit } = queryAreaDto;
    const allowedPlantIds = this.requestContext.scopedPlantIds;

    let plantFilter: Record<string, unknown> = {
      ...(!includeInactive && { isActive: true }),
      ...(manufacturingPlantId && { id: manufacturingPlantId }),
    };

    if (allowedPlantIds !== null) {
      const effectivePlantIds = manufacturingPlantId
        ? allowedPlantIds.includes(Number(manufacturingPlantId))
          ? [Number(manufacturingPlantId)]
          : []
        : allowedPlantIds;

      if (!effectivePlantIds.length) {
        return page && limit ? { data: [], count: 0 } : [];
      }

      plantFilter = {
        ...(!includeInactive && { isActive: true }),
        id: In(effectivePlantIds),
      };
    }

    const options: FindManyOptions<Area> = {
      where: {
        ...(!includeInactive && { isActive: true }),
        ...(name && { name: ILike(`%${name}%`) }),
        manufacturingPlant: plantFilter,
      },
      relations: this.relations,
      select: this.select,
      order: buildFindOrder(AREA_SORT_COLUMNS, queryAreaDto, AREA_DEFAULT_SORT),
    };

    return page && limit
      ? findPaginated(this.areaRepository, options, page, limit)
      : this.areaRepository.find(options);
  }

  async findOne(id: number, isActive = true): Promise<Area> {
    const allowedPlantIds = this.requestContext.scopedPlantIds;
    if (allowedPlantIds !== null && !allowedPlantIds.length) {
      throw new NotFoundException(`Área #${id} no encontrada`);
    }

    const area = await this.areaRepository.findOne({
      where: {
        id,
        ...(allowedPlantIds !== null && {
          manufacturingPlant: { id: In(allowedPlantIds) },
        }),
      },
      relations: this.relations,
      select: this.select,
    });

    if (!area) {
      throw new NotFoundException(`Área #${id} no encontrada`);
    }

    if (allowedPlantIds !== null) {
      this.requestContext.assertOwnPlantRecord(
        area.manufacturingPlant.id,
        `Área #${id} no encontrada`,
      );
    }

    if (isActive && !area.isActive) {
      throw new BadRequestException(`El área #${id} está inactiva`);
    }

    return area;
  }

  async update(id: number, updateAreaDto: UpdateAreaDto): Promise<Area> {
    const updatedBy = this.requestContext.userId;
    const areaCurrent = await this.findOne(id);
    if (updateAreaDto.manufacturingPlantId) {
      this.requestContext.assertManufacturingPlant(
        updateAreaDto.manufacturingPlantId,
      );
    }

    const manufacturingPlantId =
      updateAreaDto.manufacturingPlantId || areaCurrent.manufacturingPlant.id;

    await this.manufacturingPlantsService.findOne(manufacturingPlantId);

    if (updateAreaDto.name) {
      await this.validateUniqueActiveName(
        updateAreaDto.name.trim(),
        manufacturingPlantId,
        id,
      );
    }

    const area = await this.areaRepository.preload({
      id,
      ...(updateAreaDto.name && { name: updateAreaDto.name.trim() }),
      ...(updateAreaDto.coordinateX !== undefined && {
        coordinateX: updateAreaDto.coordinateX,
      }),
      ...(updateAreaDto.coordinateY !== undefined && {
        coordinateY: updateAreaDto.coordinateY,
      }),
      ...(updateAreaDto.zoomLevel !== undefined && {
        zoomLevel: updateAreaDto.zoomLevel,
      }),
      manufacturingPlant: { id: manufacturingPlantId },
      updatedBy: { id: updatedBy } as User,
      updatedAt: new Date(),
    });

    const areaSaved = await this.areaRepository.save(area);

    return this.findOne(areaSaved.id);
  }

  async remove(id: number): Promise<Area> {
    const updatedBy = this.requestContext.userId;
    const area = await this.findOne(id);

    area.isActive = false;
    area.updatedBy = { id: updatedBy } as User;
    area.updatedAt = new Date();

    return this.areaRepository.save(area);
  }
}
