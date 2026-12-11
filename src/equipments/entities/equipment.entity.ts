import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  ManyToOne,
  type Relation,
  Index,
} from 'typeorm';

import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { EquipmentCostHistory } from './equipment-cost-history.entity.js';
import { EppEquipment } from '../../epps/entities/index.js';
import { User } from '../../users/entities/user.entity.js';

@Entity()
export class Equipment {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  name: string;

  @Column({ name: 'delivery_frequency', type: 'int', nullable: true })
  deliveryFrequency: number;

  @Column({ default: true, name: 'is_active' })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @ManyToOne(() => User, (user) => user.equipmentCreated)
  createdBy: Relation<User>;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => User, (user) => user.equipmentUpdated)
  updatedBy: Relation<User>;

  @OneToMany(() => EquipmentCostHistory, (costHistory) => costHistory.equipment)
  costHistory: Relation<EquipmentCostHistory[]>;

  @OneToMany(() => EppEquipment, (eppEquipment) => eppEquipment.equipment)
  eppEquipments: Relation<EppEquipment[]>;

  @ManyToOne(
    () => ManufacturingPlant,
    (manufacturingPlant) => manufacturingPlant.equipments,
  )
  @Index('IDX_equipment_manufacturingPlantId')
  manufacturingPlant: Relation<ManufacturingPlant>;
}
