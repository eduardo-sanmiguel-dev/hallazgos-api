import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseIntPipe,
  Delete,
  Query,
  UseGuards,
} from '@nestjs/common';

import { AdminGuard } from '../shared/guards/admin.guard.js';
import { RequestContextService } from '../shared/services/request-context.service.js';
import { ProcessesService } from './processes.service.js';
import {
  CreateProcessesDto,
  QueryProcessesDto,
  UpdateProcessesDto,
} from './dto/index.js';
import { CacheService } from '../shared/cache/cache.service.js';
import { cachedCatalog } from '../shared/cache/cached-catalog.js';

@Controller('Processes')
export class ProcessesController {
  constructor(
    private readonly processesService: ProcessesService,
    private readonly cache: CacheService,
    private readonly requestContext: RequestContextService,
  ) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createProcessesDto: CreateProcessesDto) {
    return this.processesService.create(createProcessesDto);
  }

  @Get()
  findAll(@Query() queryProcessesDto: QueryProcessesDto) {
    // Aislado por las plantas del usuario: la llave de caché incluye su alcance.
    return cachedCatalog(
      this.cache,
      'processes',
      queryProcessesDto,
      () => this.processesService.findAll(queryProcessesDto),
      this.requestContext.sortedManufacturingPlantIds,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.processesService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateProcessesDto: UpdateProcessesDto,
  ) {
    return this.processesService.update(id, updateProcessesDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.processesService.remove(id);
  }
}
