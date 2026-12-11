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

import { ManufacturingPlant } from '../../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { Ciael } from '../../ciaels/entities/ciael.entity.js';

@Entity({ name: 'associated_tasks' })
export class AssociatedTask {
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
    () => ManufacturingPlant,
    (manufacturingPlant) => manufacturingPlant.associatedTasks,
  )
  manufacturingPlants: Relation<ManufacturingPlant[]>;

  @OneToMany(() => Ciael, (ciael) => ciael.associatedTask)
  ciaels: Relation<Ciael[]>;
}
