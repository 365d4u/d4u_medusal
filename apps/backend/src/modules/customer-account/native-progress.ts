import type { Connection } from '../customization/store'

// The legacy progress tables require a real profile FK. Keep informational
// native notices and their immutable terms together under the existing unique
// content key, with only the bearer hash. Never create a placeholder profile.
export const nativePrefix='native-progress:'
export const nativeLinkInsert=`INSERT INTO public.d4u_content_record(id,key,payload)
  SELECT $1,'${nativePrefix}'||$2::text,jsonb_build_object(
    'id',$1::text,'customer_id',$3::text,'customer_email',$4::text,'customer_no',$5::text,'crm_id',$6::text,
    'currency_code',$7::text,'short_code',$8::text,'short_url',$9::text,
    'expires_at',now()+$10::int*interval '24 hours','created_by',$11::text,'created_at',now(),
    'items',$12::jsonb)
  RETURNING id,(payload->>'expires_at')::timestamptz expires_at`

const records=`public.d4u_content_record WHERE key LIKE '${nativePrefix}%' AND deleted_at IS NULL`
export const progressLinks=`(SELECT * FROM public.d4u_order_progress_link
  UNION ALL SELECT l.* FROM (SELECT payload FROM ${records}) r
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.d4u_order_progress_link,r.payload) l)`

export function progressItems(byId=false) {
  return `(SELECT * FROM public.d4u_order_progress_link_item
    UNION ALL SELECT i.* FROM (SELECT id,payload FROM ${records}${byId?' AND id=ANY($1::text[])':''}) r
    CROSS JOIN LATERAL jsonb_array_elements(r.payload->'items') item
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.d4u_order_progress_link_item,
      item||jsonb_build_object('link_id',r.id,'confirmed_at',r.payload->'confirmed'->(item->>'id'))) i)`
}

export async function confirmNativeNotice(db:Connection,id:string,items:{id:string,order_id:string}[]) {
  await db.query(`WITH confirmed AS (
    UPDATE public.d4u_content_record SET updated_at=now(),
      payload=jsonb_set(payload,'{confirmed}',coalesce(payload->'confirmed','{}')||
        (SELECT jsonb_object_agg(item,coalesce(payload->'confirmed'->item,to_jsonb(now()))) FROM unnest($2::text[]) item))
    WHERE id=$1 AND key LIKE '${nativePrefix}%' AND deleted_at IS NULL RETURNING id
  ) UPDATE public.d4u_order_progress_queue q SET status='confirmed',confirmed_at=now(),updated_at=now()
    FROM confirmed c WHERE q.latest_link_id=c.id AND q.status='notified' AND q.order_id=ANY($3)`,
    [id,items.map(i=>i.id),items.map(i=>i.order_id)])
}
