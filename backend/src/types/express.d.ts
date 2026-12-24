import type { Role } from '@prisma/client';

export interface AuthUser {
  id: string;
  sessionId: string;
  email: string;
  name: string;
  role: Role;
  tokenVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      validatedBody?: unknown;
      validatedQuery?: unknown;
      validatedParams?: unknown;
    }
  }
}

export {};
