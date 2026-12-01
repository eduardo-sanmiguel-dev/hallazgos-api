import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../shared/guards/admin.guard.js';

import { OptionalUserPlantPipe, UserPlantPipe } from '../shared/pipes/index.js';
import {
  CreateEquipmentDto,
  EQUIPMENT_SORT_COLUMNS,
  UpdateEquipmentDto,
} from './dto/index.js';
import {
  sortColumnPipe,
  sortOrderPipe,
} from '../shared/dto/sort-query.decorators.js';
import { sortKeys } from '../shared/utils/sort.js';
import { EquipmentsService } from './equipments.service.js';
import { PageLimitPipe } from '../shared/dto/pagination.decorators.js';

@Controller('equipments')
export class EquipmentsController {
  constructor(private readonly equipmentsService: EquipmentsService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(
    @Body() createEquipmentDto: CreateEquipmentDto,
    @Body('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.equipmentsService.create({
      ...createEquipmentDto,
      manufacturingPlantId,
    });
  }

  @Post('seed')
  @UseGuards(AdminGuard)
  seed() {
    return this.equipmentsService.seed();
  }

  @Get()
  findAll(
    // Sin planta: las del usuario. Con planta ajena: 404.
    @Query('manufacturingPlantId', OptionalUserPlantPipe)
    manufacturingPlantId: number | undefined,
    @Query('name') name: string = '',
    // Con page y limit responde paginado ({ data, count }), de 1 a 100 por
    // página. Sin ellos, la lista para el selector de la entrega de EPP.
    @Query('page') page?: string,
    @Query('limit', new PageLimitPipe()) limit?: number,
    @Query('includeInactive') includeInactive?: string,
    @Query('orderBy', sortColumnPipe(sortKeys(EQUIPMENT_SORT_COLUMNS)))
    orderBy?: string,
    @Query('order', sortOrderPipe()) order?: string,
  ) {
    return page && limit
      ? this.equipmentsService.findAllPaginated(
          manufacturingPlantId,
          name,
          page,
          limit,
          includeInactive,
          { orderBy, order },
        )
      : this.equipmentsService.findAll(
          manufacturingPlantId,
          name,
          ...(includeInactive === undefined ? [] : [includeInactive]),
        );
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.equipmentsService.findOne(+id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id') id: string,
    @Body() updateEquipmentDto: UpdateEquipmentDto,
    @Body('manufacturingPlantId', OptionalUserPlantPipe)
    manufacturingPlantId: number | undefined,
  ) {
    return this.equipmentsService.update(+id, {
      ...updateEquipmentDto,
      ...(manufacturingPlantId && { manufacturingPlantId }),
    });
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id') id: string) {
    return this.equipmentsService.remove(+id);
  }
}
