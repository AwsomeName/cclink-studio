import { z } from 'zod'

export const gitHubRepositoryNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{1,100}$/)
  .refine((name) => name !== '.' && name !== '..')
