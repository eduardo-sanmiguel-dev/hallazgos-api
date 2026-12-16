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

import {
  CreateEmergencyTeamDto,
  QueryEmergencyTeamDto,
  UpdateEmergencyTeamDto,
} from './dto/index.js';
import { EmergencyTeamsService } from './emergency-teams.service.js';
import { withDefaultPage } from '../shared/dto/pagination.decorators.js';

@Controller('emergency-teams')
export class EmergencyTeamsController {
  constructor(private readonly emergencyTeamsService: EmergencyTeamsService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createEmergencyTeamDto: CreateEmergencyTeamDto) {
    return this.emergencyTeamsService.create(createEmergencyTeamDto);
  }

  @Get()
  findAll(@Query() queryEmergencyTeamDto: QueryEmergencyTeamDto) {
    // Siempre paginado por HTTP (sin page/limit, la primera página).
    return this.emergencyTeamsService.findAll(
      withDefaultPage(queryEmergencyTeamDto),
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.emergencyTeamsService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateEmergencyTeamDto: UpdateEmergencyTeamDto,
  ) {
    return this.emergencyTeamsService.update(id, updateEmergencyTeamDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.emergencyTeamsService.remove(id);
  }
}
