import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {listAdminOrders,adminOrderDetail} from '../../../lib/admin-order-report'
export async function GET(req:MedusaRequest,res:MedusaResponse){res.setHeader('Cache-Control','private, no-store');return res.json(req.query.id?await adminOrderDetail(req.scope,String(req.query.id)):await listAdminOrders(req.query))}
