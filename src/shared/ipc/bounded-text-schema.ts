import { z } from 'zod'

export const boundedIdentifierSchema = (maxLength = 512) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => !/[\0\r\n]/.test(value), '包含非法控制字符')

export const boundedTextSchema = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .refine((value) => !value.includes('\0'), '包含非法控制字符')
