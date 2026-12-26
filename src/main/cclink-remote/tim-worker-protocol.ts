import type { TransientImageAttachment } from '../../shared/image-attachment'

export type TimWorkerRequest =
  | {
      id: string
      type: 'login'
      entryPath: string
      sdkAppId: number
      userId: string
      userSig: string
    }
  | {
      id: string
      type: 'logout'
    }
  | {
      id: string
      type: 'sendCustomMessage'
      peerId: string
      payload: string
    }
  | {
      id: string
      type: 'uploadImage'
      uploadId: string
      peerId: string
      image: TransientImageAttachment
    }
  | {
      type: 'abortUpload'
      uploadId: string
    }

export type TimWorkerMessage =
  | {
      type: 'response'
      id: string
      ok: true
      result?: string
    }
  | {
      type: 'response'
      id: string
      ok: false
      error: string
    }
  | {
      type: 'customMessage'
      from: string
      payload: string
    }
  | {
      type: 'status'
      status: 'online' | 'offline'
    }
  | {
      type: 'uploadProgress'
      uploadId: string
      loaded: number
      total: number
    }
