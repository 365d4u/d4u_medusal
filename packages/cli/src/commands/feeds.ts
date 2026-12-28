import { CATALOG_FEED_PLATFORMS, type CatalogFeedStatusResponse } from '../../../contracts/src/catalog-feeds'
import { trackingInteger, trackingOption } from '../../../contracts/src/tracking'
import { api, output } from '../runtime'

export const feedFlags = {
  'feeds status':[], 'feeds audit':['platform','include-custom','limit'],
  'feeds sample':['include-custom','limit'], 'feeds refresh':[],
}

export async function feedsCommand(action:string,args:string[],opts:Record<string,string|boolean|undefined>) {
  const sample = action==='sample'
  if (args.length!==(sample ? 1 : 0)) throw Error('Unexpected arguments. Run d4u --help')
  const path = 'tracking/feeds/'+action
  if (action==='status') {
    const result = await api().request<CatalogFeedStatusResponse>(path)
    return output(result,()=>{
      for (const p of result.platforms) {
        console.log(p.platform+'  '+p.feed_url+'  '+p.generated_at)
        console.log('  商品 '+p.product_count+'  条目 '+p.item_count+'  排除 '+p.excluded_count, p.exclusion_breakdown)
      }
    })
  }
  if (action==='refresh') return output(await api().request(path,{}))
  const platform = trackingOption(sample ? args[0] : opts.platform ?? 'google',CATALOG_FEED_PLATFORMS)
  const limit = trackingInteger(opts.limit ?? (sample ? 5 : 50),1,sample ? 100 : 1000)
  const query = new URLSearchParams({platform,include_custom:opts['include-custom'] ? '1' : '0',limit:String(limit)})
  return output(await api().request(path+'?'+query))
}
