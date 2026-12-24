import { z } from 'zod';

export const uuidParamSchema = z.object({
  id: z.uuid('Invalid UUID format'),
});

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Valid email address is required')),
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Valid email address is required')),
  password: z.string().min(1, 'Password is required').max(128),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
