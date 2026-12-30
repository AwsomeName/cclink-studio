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

export const httpUrlSchema = (maxLength = 32_768) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .url()
    .superRefine((value, context) => {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol)) {
        context.addIssue({ code: 'custom', message: '仅允许 HTTP(S) URL' })
      }
      if (url.username || url.password) {
        context.addIssue({ code: 'custom', message: 'URL 不得包含明文凭证' })
      }
    })
