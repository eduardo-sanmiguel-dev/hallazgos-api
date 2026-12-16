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

import { UsersService } from './users.service.js';
import {
  CreateUserDto,
  QuerySupervisorsDto,
  QueryUserDto,
  UpdateUserDto,
} from './dto/index.js';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createUserDto: CreateUserDto) {
    this.usersService.assertPlantsForRequest(
      createUserDto.manufacturingPlantNames,
    );
    return this.usersService.create(createUserDto);
  }

  @Get()
  findAll(@Query() queryUserDto: QueryUserDto) {
    return this.usersService.findAllForRequest(queryUserDto);
  }

  @Get('/get-information-current-user')
  getInformationCurrentUser() {
    return this.usersService.getInformationCurrentUser();
  }

  @Get('/supervisors')
  getSupervisors(
    @Query() { manufacturingPlantId, zoneId }: QuerySupervisorsDto,
  ) {
    // Sin filtros, la lista completa como antes (compatibilidad al desplegar).
    return zoneId
      ? this.usersService.getZoneSupervisors(manufacturingPlantId, zoneId)
      : this.usersService.getSupervisors();
  }

  @Get(':id')
  @UseGuards(AdminGuard)
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.usersService.findOneForRequest(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateUserDto: UpdateUserDto,
  ) {
    await this.usersService.findOneForWrite(id);
    this.usersService.assertPlantsForRequest(
      updateUserDto.manufacturingPlantNames,
    );
    return this.usersService.update(id, updateUserDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.usersService.findOneForWrite(id);
    return this.usersService.remove(id);
  }
}
