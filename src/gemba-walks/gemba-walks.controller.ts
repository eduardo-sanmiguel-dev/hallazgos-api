import { Controller, Get, Post, Body, Param, ParseIntPipe, Query } from '@nestjs/common';

import {
  CreateGembaWalkDto,
  QueryAvailableEventsDto,
  QueryGembaWalkDto,
  QueryWalkCalendarDto,
  StartGembaWalkDto,
} from './dto/index.js';
import { Idempotent } from '../idempotency/idempotency.interceptor.js';
import { GembaWalksService } from './gemba-walks.service.js';
import { withDefaultPage } from '../shared/dto/pagination.decorators.js';

// Registro de recorridos. Sin edición ni eliminación.
@Controller('gemba-walk/walks')
export class GembaWalksController {
  constructor(private readonly gembaWalksService: GembaWalksService) {}

  @Get('access')
  access() {
    return this.gembaWalksService.access();
  }

  // Solo lectura: no crea, edita ni elimina eventos.
  @Get('calendar')
  findCalendar(@Query() queryWalkCalendarDto: QueryWalkCalendarDto) {
    return this.gembaWalksService.findCalendar(queryWalkCalendarDto);
  }

  @Get('available-events')
  findAvailableEvents(
    @Query() queryAvailableEventsDto: QueryAvailableEventsDto,
  ) {
    return this.gembaWalksService.findAvailableEvents(queryAvailableEventsDto);
  }

  // Valida la tolerancia y devuelve el comprobante con la hora de inicio.
  @Post('start')
  start(@Body() startGembaWalkDto: StartGembaWalkDto) {
    return this.gembaWalksService.start(startGembaWalkDto);
  }

  // Un reintento con la misma clave (borrador reenviado, corte de señal)
  // devuelve el recorrido ya registrado en lugar de "ya tiene un recorrido".
  @Post()
  @Idempotent()
  create(@Body() createGembaWalkDto: CreateGembaWalkDto) {
    return this.gembaWalksService.create(createGembaWalkDto);
  }

  @Get()
  findAll(@Query() queryGembaWalkDto: QueryGembaWalkDto) {
    // Siempre paginado por HTTP (sin page/limit, la primera página).
    return this.gembaWalksService.findAll(withDefaultPage(queryGembaWalkDto));
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.gembaWalksService.findOne(id);
  }
}
