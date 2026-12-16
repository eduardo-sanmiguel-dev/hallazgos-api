import { UseGuards } from '@nestjs/common';
import { AdminGuard } from '../shared/guards/admin.guard.js';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseIntPipe,
  Delete,
} from '@nestjs/common';

import { CreateRulesOfLifeDto, UpdateRulesOfLifeDto } from './dto/index.js';
import { RulesOfLifeService } from './rules-of-life.service.js';

@Controller('rules-of-life')
export class RulesOfLifeController {
  constructor(private readonly rulesOfLifeService: RulesOfLifeService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createRulesOfLifeDto: CreateRulesOfLifeDto) {
    return this.rulesOfLifeService.create(createRulesOfLifeDto);
  }

  @Post('seed')
  @UseGuards(AdminGuard)
  seed() {
    return this.rulesOfLifeService.seed();
  }

  @Get()
  findAll() {
    return this.rulesOfLifeService.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.rulesOfLifeService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateRulesOfLifeDto: UpdateRulesOfLifeDto,
  ) {
    return this.rulesOfLifeService.update(id, updateRulesOfLifeDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.rulesOfLifeService.remove(id);
  }
}
