import { Children, Fragment, isValidElement, ReactNode, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { AdminStyles, Tabs, TabPanel } from './management-ui'
import ProductGeneralEditor from './product-general-editor'

const groups = [
  {id: 'general', label: 'General', entries: ['ProductGeneralSection', 'ProductOrganizationSection']},
  {id: 'media', label: 'Media', entries: ['ProductMediaSection']},
  {id: 'pricing', label: 'Options & variants', entries: ['ProductOptionSection', 'ProductVariantSection']},
  {id: 'shipping', label: 'Shipping & channels', entries: ['ProductShippingProfileSection', 'ProductSalesChannelSection', 'ProductAttributeSection']},
  {id: 'content', label: '365D content', entries: [] as string[]},
  {id: 'advanced', label: 'Advanced', entries: [] as string[]},
]

function entries(node: ReactNode): {id: string; node: ReactNode}[] {
  return Children.toArray(node).flatMap(child => {
    if (!isValidElement<{ id?: string; children?: ReactNode }>(child)) return []
    if (child.type === Fragment) return entries(child.props.children)
    return [{id: child.props.id || String(child.key), node: child}]
  })
}

export function DescriptionPreview({value}: {value?: string | null}) {
  const [expanded, setExpanded] = useState(false)
  const long = !!value && (value.length > 450 || value.split('\n').length > 7)
  return <div className="d4u-description"><p style={{whiteSpace:'pre-line',maxHeight:long&&!expanded?144:undefined,overflow:'hidden'}}>{value || '—'}</p>{long&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'Show less':'Read full description'}</button>}</div>
}

export default function ProductWorkspace({data, sections, widgets = {}, updateProduct}: any) {
  const location = useLocation(), navigate = useNavigate()
  const selected = new URLSearchParams(location.search).get('section') || 'general'
  const tab = groups.some(g => g.id === selected) ? selected : 'general'
  const [visited, setVisited] = useState<string[]>([])
  const all = Object.values(sections).flatMap(section => entries(section as ReactNode))
  const known = groups.flatMap(g => g.entries)
  const injected = Object.values(widgets).flat() as any[]
  function change(id: string) {
    setVisited(previous => [...new Set([...previous, tab, id])])
    const query = new URLSearchParams(location.search)
    query.set('section', id)
    navigate({pathname: location.pathname, search: query.toString()}, {replace: true})
  }
  return <div className="d4u-product-workspace">
    <AdminStyles/>
    <header className="d4u-workspace-heading"><div><p>PRODUCT</p><h1>{data.title}</h1></div><span className="d4u-status">{data.status}</span></header>
    <Tabs label="Product sections" items={groups} value={tab} onChange={change}/>
    {groups.map(group => <TabPanel key={group.id} id={group.id} active={tab}>
      {(tab === group.id || visited.includes(group.id)) && <div className={'d4u-product-panels d4u-product-' + group.id}>
        {group.id==='general' ? <ProductGeneralEditor key={data.id} product={data} updateProduct={updateProduct}/> : all.filter(entry => group.id === 'advanced' ? !known.includes(entry.id) : group.entries.includes(entry.id)).map(entry => <Fragment key={entry.id}>{entry.node}</Fragment>)}
        {group.id === 'content' && injected.map(widget => <widget.Component key={widget.widgetId} data={data}/>)}
        {group.id === 'content' && !injected.length && <p>No additional product content is configured.</p>}
      </div>}
    </TabPanel>)}
    <Outlet/>
  </div>
}
