import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  ManyToMany,
  JoinTable,
  type Relation,
  Index,
} from 'typeorm';

import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Employee } from '../../employees/entities/index.js';
import {
  AreaOfBehavior,
  RulesOfLife,
  StandardOfBehavior,
} from '../../rules-of-life/entities/index.js';

@Entity({ name: 'ics' })
export class Ics {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    nullable: true,
  })
  description?: string;

  @Column({
    nullable: true,
  })
  @Index('IDX_ics_imgEvidence')
  imgEvidence?: string;

  @Column()
  totalPeople: number;

  @Column()
  totalCorrectPeople: number;

  @Column()
  totalIncorrectPeople: number;

  @Column({ type: 'float' })
  icsPercentage: number;

  @ManyToOne(() => User, (user) => user.ics)
  createdBy: Relation<User>;

  @Column({ default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(
    () => ManufacturingPlant,
    (manufacturingPlant) => manufacturingPlant.ics,
  )
  @Index('IDX_ics_manufacturingPlantId')
  manufacturingPlant: Relation<ManufacturingPlant>;

  @ManyToOne(() => RulesOfLife, (rulesOfLife) => rulesOfLife.ics)
  ruleOfLife: Relation<RulesOfLife>;

  @ManyToOne(
    () => StandardOfBehavior,
    (standardOfBehavior) => standardOfBehavior.ics,
  )
  standardOfBehavior: Relation<StandardOfBehavior>;

  @ManyToOne(() => AreaOfBehavior, (areaOfBehavior) => areaOfBehavior.ics)
  areaOfBehavior: Relation<AreaOfBehavior>;

  @ManyToMany(() => Employee, (employee) => employee.ics)
  @JoinTable({
    name: 'employees_ics',
  })
  employees: Relation<Employee[]>;
}
