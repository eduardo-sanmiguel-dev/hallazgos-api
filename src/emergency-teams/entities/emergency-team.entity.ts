import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Check,
  ManyToOne,
  Index,
  type Relation,
} from 'typeorm';

import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { User } from '../../users/entities/user.entity.js';

export enum ExtinguisherType {
  PQS = 'PQS',
  CO2 = 'CO2',
  AFFF = 'AFFF',
  EXTINTOR_TIPO_D = 'Extintor tipo D',
  EXTINTOR_DE_SOLKAFLAN = 'Extintor de Solkaflan',
}

@Entity({ name: 'emergency_teams' })
@Index(
  [
    'location',
    'extinguisherNumber',
    'typeOfExtinguisher',
    'capacity',
    'manufacturingPlant',
  ],
  { unique: true },
)
@Check(`char_length("location") >= 3`)
export class EmergencyTeam {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    length: 150,
  })
  location: string;

  @Column({ length: 50 })
  extinguisherNumber: string;

  @Column({
    type: 'enum',
    enum: ExtinguisherType,
  })
  typeOfExtinguisher: ExtinguisherType;

  @Column({
    type: 'decimal',
    precision: 10,
    scale: 2,
  })
  capacity: number;

  @Column({ default: true })
  isActive: boolean;

  @ManyToOne(() => User)
  createdBy: Relation<User>;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @ManyToOne(() => User)
  updatedBy?: Relation<User>;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(
    () => ManufacturingPlant,
    (manufacturingPlant) => manufacturingPlant.emergencyTeams,
  )
  @Index('IDX_emergency_teams_manufacturingPlantId')
  manufacturingPlant: Relation<ManufacturingPlant>;
}
