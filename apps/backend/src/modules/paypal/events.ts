import { database } from '../payment-shared/security'
import { recordExternalNotice } from '../payment-shared/external-notices'

export { paypalEventCapture, paypalException } from '../payment-shared/external-notices'

export async function recordPaypalException(event: any, url: string, session?: string) {
  await recordExternalNotice(database(url),'paypal',event,session)
}
