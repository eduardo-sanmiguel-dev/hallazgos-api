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
import { ZonesService } from './zones.service.js';
import { CreateZoneDto, QueryZoneDto, UpdateZoneDto } from './dto/index.js';
import { CacheService } from '../shared/cache/cache.service.js';
import { cachedCatalog } from '../shared/cache/cached-catalog.js';

@Controller('zones')
export class ZonesController {
  constructor(
    private readonly zonesService: ZonesService,
    private readonly cache: CacheService,
    private readonly requestContext: RequestContextService,
  ) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createZoneDto: CreateZoneDto) {
    return this.zonesService.create(createZoneDto);
  }

  @Get()
  findAll(@Query() queryZoneDto: QueryZoneDto) {
    // Aislado por las plantas del usuario: la llave de caché incluye su alcance.
    return cachedCatalog(
      this.cache,
      'zones',
      queryZoneDto,
      () => this.zonesService.findAll(queryZoneDto),
      this.requestContext.sortedManufacturingPlantIds,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.zonesService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateZoneDto: UpdateZoneDto,
  ) {
    return this.zonesService.update(id, updateZoneDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.zonesService.remove(id);
  }
}
