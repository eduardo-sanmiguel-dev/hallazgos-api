import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinTable,
  ManyToMany,
  OneToMany,
  type Relation,
  Index,
} from 'typeorm';

import { RulesOfLife } from './rules-of-life.entity.js';
import { AreaOfBehavior } from './areas-of-behavior.js';
import { Ics } from '../../ics/entities/ics.entity.js';

@Entity({ name: 'standards_of_behavior' })
export class StandardOfBehavior {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    unique: true,
  })
  name: string;

  @Column({ default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => RulesOfLife, (rulesOfLife) => rulesOfLife.standards)
  @Index('IDX_standards_of_behavior_rulesOfLifeId')
  rulesOfLife: Relation<RulesOfLife>;

  @ManyToMany(
    () => AreaOfBehavior,
    (areaOfBehavior) => areaOfBehavior.standards,
  )
  @JoinTable({
    name: 'standard_area_of_behavior',
  })
  areas: Relation<AreaOfBehavior[]>;

  @OneToMany(() => Ics, (ics) => ics.standardOfBehavior)
  ics: Relation<Ics[]>;
}
