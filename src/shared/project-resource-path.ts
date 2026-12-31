import { z } from 'zod'
/** Project-relative POSIX path that cannot leave the project. */
export const projectResourcePath = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !/^[a-zA-Z]:/.test(path) &&
      !path.includes('\\') &&
      !path.split('/').some((part) => part === '..' || part === '.') &&
      !/[\u0000-\u001f]/.test(path),
    { message: '资源路径必须是项目内的相对路径，不能含 .. 或反斜杠' },
  )
