import {defineRouteConfig} from '@medusajs/admin-sdk'
import {ReviewManager} from '../reviews/page'
export default function ProductReviews(){return <ReviewManager productReviews/>}
export const config=defineRouteConfig({label:'Product comments'})
