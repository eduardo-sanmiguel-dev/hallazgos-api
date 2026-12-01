import { catalogIncludesInactive } from '../shared/utils/catalog-visibility.js';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { RequestContextService } from '../shared/services/request-context.service.js';

import {
  Repository,
  type FindOptionsWhere,
  In,
  ILike,
  type ObjectLiteral,
  Raw,
} from 'typeorm';

import { scopePlantIds } from '../shared/utils/index.js';

import { Employee, EmployeeArea, EmployeePosition } from './entities/index.js';
import { Genre } from '../genres/entities/genre.entity.js';
import type { ManufacturingPlant } from '../manufacturing-plants/entities/manufacturing-plant.entity.js';
import {
  CreateEmployeeDto,
  FiltersEmployeeDto,
  UpdateEmployeeDto,
} from './dto/index.js';
import { Zone } from '../zones/entities/zone.entity.js';
import { buildFindOrder, type SortQuery } from '../shared/utils/sort.js';
import {
  EMPLOYEE_DEFAULT_SORT,
  EMPLOYEE_SORT_COLUMNS,
} from './dto/filters-employee.dto.js';

@Injectable()
export class EmployeesService {
  private readonly relations = [
    'area',
    'position',
    'gender',
    'manufacturingPlants',
  ];

  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(Zone)
    private readonly zoneRepository: Repository<Zone>,
    @InjectRepository(EmployeeArea)
    private readonly employeeAreaRepository: Repository<EmployeeArea>,
    @InjectRepository(EmployeePosition)
    private readonly employeePositionRepository: Repository<EmployeePosition>,
    private readonly requestContext: RequestContextService,
    @InjectRepository(Genre)
    private readonly genreRepository: Repository<Genre>,
  ) {}

  get areas() {
    return this.employeeAreaRepository.find({
      where: { isActive: true },
      order: { name: 'ASC' },
    });
  }

  get positions() {
    return this.employeePositionRepository.find({
      where: { isActive: true },
      order: { name: 'ASC' },
    });
  }

  get genres() {
    return this.genreRepository.find({
      where: { isActive: true },
      order: { name: 'ASC' },
    });
  }

  get manufacturingPlants() {
    return [
      ...(this.requestContext.userOrNull?.manufacturingPlants ?? []),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Registro activo de un catálogo por id. Sin id no consulta (con
   * `id: undefined` TypeORM ignora la condición y devuelve cualquier registro);
   * un id inexistente o inactivo responde 404 en lugar de guardar null.
   */
  private async findCatalog<T extends ObjectLiteral>(
    repository: Repository<T>,
    id: number | undefined,
    label: string,
    // "Área" es femenino: "Área #N no encontrada".
    feminine = false,
  ): Promise<T | undefined> {
    if (!id) return undefined;

    const found = await repository.findOne({
      where: { id, isActive: true } as unknown as FindOptionsWhere<T>,
    });

    if (!found) {
      throw new NotFoundException(
        `${label} #${id} no encontrad${feminine ? 'a' : 'o'}`,
      );
    }

    return found;
  }

  async create(createEmployeeDto: CreateEmployeeDto) {
    const {
      code,
      name,
      birthdate,
      dateOfAdmission,
      areaId,
      positionId,
      genderId,
      manufacturingPlantsIds,
    } = createEmployeeDto;

    const manufacturingPlants = this.ownPlants(manufacturingPlantsIds);

    const area = await this.findCatalog(
      this.employeeAreaRepository,
      areaId,
      'Área',
      true,
    );
    const position = await this.findCatalog(
      this.employeePositionRepository,
      positionId,
      'Puesto',
    );
    const gender = await this.findCatalog(
      this.genreRepository,
      genderId,
      'Género',
    );

    const employee = this.employeeRepository.create({
      code,
      name,
      birthdate,
      dateOfAdmission,
      area,
      position,
      gender,
      manufacturingPlants,
    });
    try {
      await this.employeeRepository.save(employee);
    } catch (error) {
      this.handleDuplicateCode(error, code);
    }

    return employee;
  }

  /**
   * Plantas pedidas, todas del usuario en sesión. Una ajena responde 404
   * (antes se descartaba en silencio y, si todas lo eran, el colaborador
   * quedaba sin plantas e invisible para todos).
   */
  private ownPlants(ids: number[]): ManufacturingPlant[] {
    const own = this.requestContext.user.manufacturingPlants;
    const ownIds = own.map(({ id }) => id);
    if (ids.some((id) => !ownIds.includes(id))) {
      throw new NotFoundException('Planta no encontrada');
    }
    return own.filter(({ id }) => ids.includes(id));
  }

  /**
   * Plantas con las que queda el colaborador al editar: las que el usuario
   * no administra se conservan tal cual y las suyas se reemplazan por las
   * pedidas. Se leen aparte: el findOne de la edición solo trae las del
   * usuario (su filtro por planta reutiliza el join de la relación).
   */
  private async plantsAfterUpdate(
    id: number,
    requestedIds: number[],
  ): Promise<ManufacturingPlant[]> {
    const requested = this.ownPlants(requestedIds);
    const ownIds = this.requestContext.manufacturingPlantIds;
    const current = await this.employeeRepository.findOne({
      where: { id },
      relations: ['manufacturingPlants'],
      select: { id: true, manufacturingPlants: { id: true } },
    });
    // Existe: la edición ya lo encontró con findOne.
    const outside = current.manufacturingPlants.filter(
      ({ id: plantId }) => !ownIds.includes(plantId),
    );
    return [...outside, ...requested];
  }

  private handleDuplicateCode(error: any, code: number | string): never {
    if (error.code === '23505') {
      throw new ConflictException(
        `Ya existe un colaborador con el código ${code}. Si no aparece en la lista, puede estar inactivo.`,
      );
    }

    throw error;
  }

  async findCatalogs() {
    return {
      areas: await this.areas,
      positions: await this.positions,
      genres: await this.genres,
      manufacturingPlants: this.manufacturingPlants,
    };
  }

  findPositions() {
    return this.positions;
  }

  findAll(filtersEmployeeDto: FiltersEmployeeDto) {
    const includeInactive = catalogIncludesInactive(
      filtersEmployeeDto.includeInactive,
    );
    const { manufacturingPlants } = this.requestContext.user;

    const rawIsActive = filtersEmployeeDto.isActive as
      boolean | string | undefined;

    const parsedIsActive =
      rawIsActive === true || rawIsActive === 'true'
        ? true
        : rawIsActive === false || rawIsActive === 'false'
          ? false
          : undefined;

    const {
      manufacturingPlantId = 0,
      name = '',
      positionId = 0,
      areaId = 0,
      genreId = 0,
    } = filtersEmployeeDto;

    // Solo plantas del usuario: con una planta ajena no hay resultados
    // (antes el filtro reemplazaba las plantas del usuario).
    const plantIds = scopePlantIds(manufacturingPlants, manufacturingPlantId);
    const { page, limit } = filtersEmployeeDto;

    if (!plantIds.length) {
      return page === undefined || limit === undefined
        ? Promise.resolve([])
        : Promise.resolve({ data: [], count: 0 });
    }

    const where: FindOptionsWhere<Employee> = {
      ...((!includeInactive || parsedIsActive !== undefined) && {
        // Con includeInactive solo se llega aquí si isActive vino definido.
        isActive: includeInactive ? parsedIsActive : true,
      }),
      manufacturingPlants: { id: In(plantIds) },
    };

    if (positionId) {
      where.position = {
        id: positionId,
      };
    }

    if (areaId) {
      where.area = {
        id: areaId,
      };
    }

    if (genreId) {
      where.gender = { id: genreId };
    }

    // `name` searches by employee name or by employee code (partial match).
    const search = name.trim();

    const whereWithSearch: FindOptionsWhere<Employee>[] = search
      ? [
          { ...where, name: ILike(`%${search}%`) },
          {
            ...where,
            code: Raw((alias) => `CAST(${alias} AS TEXT) ILIKE :code`, {
              code: `%${search}%`,
            }),
          },
        ]
      : [where];

    if (filtersEmployeeDto.view === 'options') {
      return this.employeeRepository.find({
        where: whereWithSearch,
        select: { id: true, code: true, name: true },
        order: { name: 'ASC', id: 'ASC' },
      });
    }

    if (page === undefined || limit === undefined) {
      return this.employeeRepository.find({
        where: whereWithSearch,
        relations: this.relations,
        order: {
          name: 'ASC',
        },
      });
    }

    return this.findAllPaginated(
      whereWithSearch,
      Number(page),
      Number(limit),
      filtersEmployeeDto,
    );
  }

  private async findAllPaginated(
    where: FindOptionsWhere<Employee>[],
    page: number,
    limit: number,
    sort: SortQuery,
  ) {
    const isUnlimited = limit === -1;

    const [data, count] = await this.employeeRepository.findAndCount({
      where,
      relations: this.relations,
      order: buildFindOrder(EMPLOYEE_SORT_COLUMNS, sort, EMPLOYEE_DEFAULT_SORT),
      ...(!isUnlimited && { take: limit, skip: (page - 1) * limit }),
    });

    return { data, count };
  }

  async findOne(id: number) {
    const employee = await this.employeeRepository.findOne({
      where: {
        id,
        isActive: true,
        manufacturingPlants: {
          id: In(this.requestContext.manufacturingPlantIds),
        },
      },
      relations: this.relations,
    });

    if (!employee) {
      throw new NotFoundException(`Colaborador #${id} no encontrado`);
    }

    return employee;
  }

  async findPositionById(positionId: number) {
    const position = await this.employeePositionRepository.findOne({
      where: { id: positionId, isActive: true },
    });
    if (!position) {
      throw new NotFoundException(`Puesto #${positionId} no encontrado`);
    }
    return position;
  }

  async update(id: number, updateEmployeeDto: UpdateEmployeeDto) {
    const employee = await this.findOne(id);

    const {
      code,
      name,
      birthdate,
      dateOfAdmission,
      areaId,
      positionId,
      genderId,
      manufacturingPlantsIds,
    } = updateEmployeeDto;

    // findOne trae solo las plantas del usuario: guardar ese arreglo borraría
    // las demás del colaborador. Sin plantas en la petición la relación no
    // se toca; con plantas, se conservan las que el usuario no administra.
    const { manufacturingPlants: visiblePlants, ...fields } = employee;
    const manufacturingPlants = manufacturingPlantsIds
      ? await this.plantsAfterUpdate(id, manufacturingPlantsIds)
      : undefined;

    // Lo que no se envía conserva su valor actual (antes, sin areaId se
    // asignaba cualquier área y sin plantas respondía 500).
    const area =
      (await this.findCatalog(
        this.employeeAreaRepository,
        areaId,
        'Área',
        true,
      )) ?? employee.area;
    const position =
      (await this.findCatalog(
        this.employeePositionRepository,
        positionId,
        'Puesto',
      )) ?? employee.position;
    const gender =
      (await this.findCatalog(this.genreRepository, genderId, 'Género')) ??
      employee.gender;

    Object.assign(fields, {
      ...(code !== undefined && { code }),
      ...(name !== undefined && { name }),
      ...(birthdate !== undefined && { birthdate }),
      ...(dateOfAdmission !== undefined && { dateOfAdmission }),
      area,
      position,
      gender,
    });

    try {
      const saved = await this.employeeRepository.save({
        ...fields,
        ...(manufacturingPlants && { manufacturingPlants }),
      });
      // La respuesta muestra solo las plantas del usuario, como antes.
      const ownIds = this.requestContext.manufacturingPlantIds;
      return {
        ...saved,
        manufacturingPlants: manufacturingPlants
          ? manufacturingPlants.filter(({ id: plantId }) =>
              ownIds.includes(plantId),
            )
          : visiblePlants,
      };
    } catch (error) {
      this.handleDuplicateCode(error, code);
    }
  }

  async remove(id: number) {
    await this.findOne(id);

    return await this.employeeRepository.save({
      id,
      isActive: false,
    });
  }

  async seed() {
    this.zoneRepository;

    return { message: 'Carga inicial de colaboradores completada.' };
  }
}
