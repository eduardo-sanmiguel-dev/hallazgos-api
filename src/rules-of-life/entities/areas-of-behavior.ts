import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToMany,
  OneToMany,
  type Relation,
} from 'typeorm';

import { StandardOfBehavior } from './standard-of-behavior.js';
import { Ics } from '../../ics/entities/ics.entity.js';

@Entity({ name: 'areas_of_behavior' })
export class AreaOfBehavior {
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

  @ManyToMany(
    () => StandardOfBehavior,
    (standardOfBehavior) => standardOfBehavior.areas,
  )
  standards: Relation<StandardOfBehavior[]>;

  @OneToMany(() => Ics, (ics) => ics.areaOfBehavior)
  ics: Relation<Ics[]>;
}
