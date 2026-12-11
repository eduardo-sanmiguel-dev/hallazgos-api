import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  type Relation,
} from 'typeorm';

import { StandardOfBehavior } from './standard-of-behavior.js';
import { Ics } from '../../ics/entities/ics.entity.js';

@Entity({ name: 'rules_of_life' })
export class RulesOfLife {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    unique: true,
  })
  name: string;

  @Column()
  order: number;

  @Column({ default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(
    () => StandardOfBehavior,
    (standardOfBehavior) => standardOfBehavior.rulesOfLife,
  )
  standards: Relation<StandardOfBehavior[]>;

  @OneToMany(() => Ics, (ics) => ics.ruleOfLife)
  ics: Relation<Ics[]>;
}
