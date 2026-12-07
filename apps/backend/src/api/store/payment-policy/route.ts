import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {checkoutPaymentSettings} from '../../../lib/store-management'
export async function GET(_req:MedusaRequest,res:MedusaResponse){res.setHeader('Cache-Control','no-store');res.json(await checkoutPaymentSettings())}
