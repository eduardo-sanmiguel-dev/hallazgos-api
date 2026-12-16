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
import { CreateAreaDto, QueryAreaDto, UpdateAreaDto } from './dto/index.js';
import { AreasService } from './areas.service.js';
import { CacheService } from '../shared/cache/cache.service.js';
import { cachedCatalog } from '../shared/cache/cached-catalog.js';

@Controller('areas')
export class AreasController {
  constructor(
    private readonly areasService: AreasService,
    private readonly cache: CacheService,
    private readonly requestContext: RequestContextService,
  ) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createAreaDto: CreateAreaDto) {
    return this.areasService.create(createAreaDto);
  }

  @Get()
  findAll(@Query() queryAreaDto: QueryAreaDto) {
    // Aislado por las plantas del usuario: la llave de caché incluye su alcance.
    return cachedCatalog(
      this.cache,
      'areas',
      queryAreaDto,
      () => this.areasService.findAll(queryAreaDto),
      this.requestContext.sortedManufacturingPlantIds,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.areasService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateAreaDto: UpdateAreaDto,
  ) {
    return this.areasService.update(id, updateAreaDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.areasService.remove(id);
  }
}
