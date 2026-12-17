import {z} from 'zod';
export const orderSchema=z.object({idempotencyKey:z.string().min(12).max(100),source:z.enum(['web','staff']),customer:z.object({name:z.string().min(1).max(120),email:z.union([z.string().email(),z.literal('')]).optional()}).optional(),notes:z.string().max(1000).optional(),items:z.array(z.object({menuItemId:z.string().min(1),quantity:z.number().int().min(1).max(20)})).min(1).max(40)});
export const printSchema=z.object({idempotencyKey:z.string().min(12).max(100),tableNumber:z.string().min(1).max(20),seatNumber:z.string().min(1).max(20)});
