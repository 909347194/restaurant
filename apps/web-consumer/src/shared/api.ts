import { createConsumerApi } from '@restaurant/consumer-core'
import { httpAdapter } from '@/shared/adapters/http'

export const consumerApi = createConsumerApi(httpAdapter)
export { httpAdapter }
