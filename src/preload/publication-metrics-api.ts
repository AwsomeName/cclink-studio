import {
  publicationMetricsIpc,
  type PublicationMetricsApiContract,
} from '../shared/ipc/publication-metrics'
import { invokeIpcContract } from './ipc-contract-client'

export const publicationMetricsApi: PublicationMetricsApiContract = {
  readFromPage: (input) => invokeIpcContract(publicationMetricsIpc.readFromPage, input),
}
